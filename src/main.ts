// The shared stylesheet comes first so that each tab's own stylesheet, loaded with its view, can refine it.
import './phone/style.css';
import { DeviceConnectType, ImuReportPace, waitForEvenAppBridge, type EvenAppBridge, type EvenHubEvent } from '@evenrealities/even_hub_sdk';
import {
  showNote,
  activeProtocols, applyAct, initialState, liveTimers, needsRefresh, normalize, reduceGesture, runningCount, tick, withBuiltins, type TimerRef,
} from './core/app';
import { mergeLate } from './core/merge';
import type { AppState, Gesture } from './core/types';
import { builtinProtocols } from './data/builtins';
import { GlassesDisplay } from './glasses/display';
import { createGestureGate } from './glasses/gate';
import {
  acts, clockDuty, createAlertLog, createBeat, createBeatWatch, createOwnership, createPacer, createShownGuard, createTapUndo, createWakeHold, FROZEN_MS, OVERDUE_MS, redrawOnWake, wokeUp,
} from './glasses/guard';
import { HeadGestureDetector, toHeadSample, validateCalibration, type HeadSample } from './glasses/headGestures';
import { interpret } from './glasses/input';
import { buildPage, type Page } from './glasses/layout';
import { bridgeCall, linkIsBack } from './glasses/queue';
import { alertUser, unlockAudio } from './phone/alert';
import { Preview } from './phone/preview';
import { PhoneUi, type GlassesStatus } from './phone/ui';
import type { ImuService } from './phone/views/context';
import { restoreSnapshot, takeSnapshot } from './snapshot';
import { createStorage, STORAGE_KEYS, type NewerReason } from './storage';
import { createStore } from './store';

declare const __APP_VERSION__: string;

type Host = { flutter_inappwebview?: { callHandler?: unknown } };
const hasHost = (): boolean => typeof (window as Host).flutter_inappwebview?.callHandler === 'function';
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Returns the bridge only when the page really runs inside the Even app (or its simulator).
 * The SDK's own bridge object also initializes in a plain browser, where every call would
 * fail, so the host's native handler is what decides.
 */
async function connectBridge(): Promise<EvenAppBridge | undefined> {
  for (let waited = 0; !hasHost() && waited < 1500; waited += 100) await sleep(100);
  if (!hasHost()) {
    // A slow host can inject its handler late. Start over in connected mode if it turns up.
    const watch = setInterval(() => {
      if (hasHost()) window.location.reload();
    }, 2000);
    setTimeout(() => clearInterval(watch), 60_000);
    return undefined;
  }
  try {
    return await Promise.race([waitForEvenAppBridge(), sleep(10_000).then(() => undefined)]);
  } catch {
    return undefined;
  }
}

/** How long ending timers and alerting wait for a look in storage (another copy may have handled them). */
const LOOK_WAIT_MS = 1500;
/** After the glasses lost the app: when the page is sent again, and when the phone is told that it did not come back. */
const LOST_RETRY_MS = 2000;
const LOST_TELL_MS = 10_000;
/** How often the tick tries a refused sensor start again (5 s apart). */
const IMU_RETRIES = 6;

const HINTS: Record<AppState['screen']['kind'], string> = {
  home: 'Swipe to choose, tap to open. Double-tap to leave the app.',
  library: 'Swipe to choose, tap to open. Double-tap for home.',
  menu: 'Swipe to choose, tap to select. Double-tap to go back.',
  scale: 'Tap a batch size. Double-tap to go back.',
  step: 'Tap: confirm, start the timer, count, or check off. Swipe: next / previous step. Double-tap: menu.',
  sections: 'Tap a section to see its steps. Double-tap to go back.',
  steps: 'Tap a step to jump to it. Double-tap to go back.',
  materials: 'Swipe to page. Tap to go back.',
  confirmRestart: 'Tap to choose. Double-tap to go back.',
  confirmStart: 'Tap to choose. Double-tap to go back.',
  flag: 'Tap a reason to put it in the run log. Double-tap to go back.',
  finished: 'Tap for home. Double-tap for the protocol menu.',
  timers: 'Tap to start a new timer. Double-tap for home.',
  timerNew: 'Tap a length to start it. Double-tap to go back.',
  today: 'Tap an entry. Double-tap for home.',
  event: 'Tap to choose. Double-tap to go back.',
  note: 'Tap to close.',
  confirmExit: 'Double-tap again to leave. Tap to stay.',
};

/** The motion-sensor stream of the glasses, shared by the head-gesture control and the setup screen. */
function createImu(bridge: EvenAppBridge | undefined): ImuService & { readonly running: boolean; feed(sample: HeadSample): void; rearm(): void; stop(): void } {
  const listeners = new Set<(sample: HeadSample) => void>();
  let available = !!bridge;
  let running = false;
  let starting: Promise<boolean> | undefined;
  let refusals = 0;
  const start = (): Promise<boolean> => {
    if (!bridge || !available) return Promise.resolve(false);
    // One start at a time: a second subscriber waits for the first one's answer.
    starting ??= (async () => {
      try {
        // The simulator has no motion sensor and rejects the call; real glasses need the first page to exist.
        running = await bridgeCall(() => bridge.imuControl(true, ImuReportPace.P100));
        refusals = 0;
      } catch {
        running = false;
        // One refusal can be a slow link. Give up only after several, so "Try again" on the phone still works.
        if (++refusals >= 3) available = false;
      } finally {
        starting = undefined;
      }
      // Everyone may have unsubscribed while the glasses were answering: do not leave the sensor on.
      if (running && !listeners.size) stop();
      return running;
    })();
    return starting;
  };
  const stop = (): void => {
    if (!bridge || !running) return;
    running = false;
    void bridgeCall(() => bridge.imuControl(false)).catch(() => undefined);
  };
  return {
    get available() {
      return available;
    },
    get running() {
      return running;
    },
    async subscribe(onSample) {
      listeners.add(onSample);
      return running || (await start());
    },
    unsubscribe(onSample) {
      listeners.delete(onSample);
      if (!listeners.size) stop();
    },
    feed(sample) {
      listeners.forEach((listener) => listener(sample));
    },
    rearm() {
      if (listeners.size) void start();
    },
    stop,
  };
}

async function main(): Promise<void> {
  const bridge = await connectBridge();
  // Storage can report trouble at any time (a read that failed at start, writes that keep failing):
  // show it on the phone as soon as there is a place to show it.
  const problems: string[] = [];
  let report = (message: string): void => void problems.push(message);
  let adopt = (_state: AppState, _why: NewerReason): void => undefined;
  const storage = createStorage(bridge, (message) => report(message), (state, why) => adopt(state, why));
  const display = bridge ? new GlassesDisplay(bridge, (message) => console.warn(`[glasses] ${message}`)) : undefined;
  const builtins = builtinProtocols(Date.now());

  // A slow read of the saved state must not leave the glasses blank on launch. The page goes
  // out before the read is asked for: calls share one link, and behind a read that hangs it
  // would wait as long as the read does.
  display?.show({ boxes: [{ type: 'text', name: 'body', x: 0, y: 0, w: 576, h: 288, content: 'Lab Protocols\nLoading…', color: 4, capture: true }] });
  const loaded = await storage.load();
  if (loaded.problem) problems.push(loaded.problem);

  // A saved library keeps its own contents; it is given new built-ins and corrected texts of ones it never edited.
  // Saved data that cannot be made sense of must never keep the page from starting.
  const usable = (state: AppState): AppState | undefined => {
    try {
      return withBuiltins(normalize(state), builtins);
    } catch (error) {
      console.error('[state] saved state could not be used', error);
      return undefined;
    }
  };
  let first = loaded.state ? usable(loaded.state) : undefined;
  if (loaded.state && !first) {
    // Keep the protocol texts if they alone are readable; only the progress is given up.
    first = usable({ ...initialState(builtins), protocols: loaded.state.protocols, builtins: loaded.state.builtins });
    problems.push(first ? 'Saved progress could not be read. Your protocols are kept; runs start fresh.' : 'Saved data could not be read. Starting with the built-in protocols.');
  }
  const store = createStore<AppState>(first ?? normalize(initialState(builtins)));

  const imu = createImu(bridge);
  const gate = createGestureGate();
  let glassesOpen = true;
  let connected = !!bridge;
  let exitPending = 0;
  let page: Page = buildPage(store.get(), Date.now());
  /** Which state each page was built from: a touch only acts when the glasses show the state it would act on. */
  const guard = createShownGuard<Page, AppState>();
  /**
   * The glasses show the text and the status line of the state the app is in: what a tap is
   * made on. They are sent first, so this holds one or two calls before the whole page is up.
   */
  const showsCurrent = (): boolean => !!display && guard.current(display.acting, store.get());
  /** Every box of the page on the glasses belongs to the state the app is in. */
  const showsAll = (): boolean => !!display && guard.current(display.confirmed, store.get());
  /** The last tap, kept briefly so it can be taken back if it was the first half of a double-tap or opened the glasses' menu. */
  const undo = createTapUndo<AppState>();
  /** Whether this copy of the page, or another one, drives the glasses. */
  const ownership = createOwnership();
  ownership.polled(Date.now()); // storage has just been read
  /** When this copy, as the one driving the glasses, says so in storage (for another copy that may be running). */
  const beat = createBeat();
  /** What this copy, while it is not the owner, has seen of the other copy's heartbeat. */
  const beatWatch = createBeatWatch();
  const alerts = createAlertLog();
  /** When the glasses reported that they lost the app (0: not lost), and whether the phone has been told. */
  let lostAt = 0;
  let lostTold = false;

  const status: GlassesStatus = { mode: bridge ? 'connected' : 'preview' };
  // "Closed" also stands for an app the glasses lost and did not take back, but only while they are linked: without a link, that is what to say.
  const showStatus = (): void => ui.setStatus(glassesOpen && !(lostTold && connected) ? status : { ...status, mode: 'closed' });
  /** The link or the app on the glasses is back: the page gets a new chance before the phone is told otherwise. */
  const lostAgainFromNow = (): void => {
    if (!lostAt) return;
    lostAt = Date.now();
    lostTold = false;
    showStatus();
  };

  const announce = (finished: TimerRef[]): void => {
    // Once per timer end: after state is taken over from storage the same end can come up again.
    const fresh = alerts.fresh(finished);
    if (!fresh.length) return;
    alertUser();
    const first = fresh[0];
    ui.toast(`${first.timer.over ? 'Past time limit' : 'Timer done'}: ${first.label}`);
  };

  /** Brings timers up to `at`. With the phone locked the half-second tick may not have run. */
  const catchUp = (at: number): AppState => {
    const caughtUp = tick(store.get(), at);
    if (caughtUp.state !== store.get()) {
      store.set(caughtUp.state);
      announce(caughtUp.finished);
    }
    return store.get();
  };

  const askToLeave = (): void => {
    if (!display) return;
    // The prompt is the glasses' own; its answer arrives as lifecycle events. Until then nothing is drawn.
    exitPending = Date.now();
    void display.exitPrompt().then((asked) => {
      if (asked || !exitPending) return;
      // Not taken: the app is still up on the glasses and has to go on drawing and listening.
      exitPending = 0;
      display.invalidate();
      refresh();
    });
  };

  /** Applies one gesture. `shown` is the page the gesture was made on, which decides what a list row means. */
  const onGesture = (gesture: Gesture, shown: Page | undefined): void => {
    const at = Date.now();
    // Bring timers up to this moment first: a tap must act on a timer that has really ended,
    // not on a stale "running".
    const state = catchUp(at);

    if (gesture.type === 'double' && state.screen.kind === 'home') {
      // Leaving ends all alerts: say so first if something is still counting.
      if (runningCount(state) > 0) store.set({ ...state, screen: { kind: 'confirmExit' } });
      else askToLeave();
      return;
    }
    if (gesture.type === 'double' && state.screen.kind === 'confirmExit') {
      // Asked for before the screen changes: the home page must not be sent after, and over, the prompt.
      askToLeave();
      store.set({ ...state, screen: { kind: 'home' } });
      return;
    }

    let next: AppState;
    const act = gesture.type === 'select' ? shown?.actions?.[gesture.index] : undefined;
    if (gesture.type === 'select' && shown?.actions) {
      // A row number only means something on the list that was showing when it was tapped.
      next = act ? applyAct(state, act, at) : state;
    } else {
      next = reduceGesture(state, gesture, at);
    }
    undo.note(gesture, state, next, at);
    store.set(next);
  };

  // With real glasses on, the on-page buttons are a second remote: keep them folded away so a thumb cannot advance the run.
  const preview = new Preview((gesture) => onGesture(gesture, page), !bridge);
  document.getElementById('glasses')!.append(preview.element);
  const hint = document.getElementById('hint')!;

  const ui = new PhoneUi({
    root: document.getElementById('app')!,
    tabs: document.getElementById('tabs')!,
    statusEl: document.getElementById('status')!,
    toastEl: document.getElementById('toast')!,
    store,
    version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '',
    views: { store, toast: (message) => ui.toast(message), now: () => Date.now(), glassesConnected: () => connected && glassesOpen, imu,
      pauseHandsFree: (paused) => {
        handsFreePaused = paused;
        syncHandsFree(store.get());
      },
    },
    reopenGlasses: () => {
      glassesOpen = true;
      lostAt = 0;
      lostTold = false;
      // Asked for on this page: this copy is the one to draw.
      ownership.claim(Date.now());
      beat.now();
      display?.invalidate();
      ui.setStatus({ ...status, mode: connected ? 'connected' : 'disconnected' });
      refresh();
    },
  });
  ui.setStatus(status);
  report = (message) => ui.toast(message);
  problems.splice(0).forEach(report);

  /** Set while the store is given another copy's state: that is the other copy's to save, not this one's. */
  let following = false;
  /** Calls this copy had sent to the glasses when it last looked in storage for another copy. */
  let sentAtLook = 0;
  /** Another copy of the page is ahead: follow its state and leave the glasses to it. */
  const takeOver = (next: AppState): void => {
    // Between the other copy's change and this copy noticing it (a few seconds at most), this
    // copy may have drawn a line of its older state onto the other's page, where it would stay.
    const drewOver = !!display && ownership.active && display.calls !== sentAtLook;
    ownership.superseded();
    // The other copy has drawn on the glasses since this one last did.
    display?.invalidate();
    following = true;
    try {
      store.set(next);
    } finally {
      following = false;
    }
    // So before going quiet it puts the state it has just taken over on the glasses, once.
    if (drewOver && glassesOpen && !exitPending) display?.show(page);
  };
  adopt = (state, why) => {
    const saved = usable(state);
    if (!saved) return;
    if (why === 'other') {
      takeOver(saved);
      return;
    }
    // Saved data that could only be read after start: the wearer may be in the middle of
    // something by now, so it is joined with what happened here instead of replacing it.
    const merged = mergeLate(store.get(), saved, Date.now());
    const next = usable(merged.state);
    if (!next) return;
    // When the saved run takes the place of the one started here the glasses jump to another
    // step: say why there too, not only on the phone. The note closes back onto the step.
    store.set(merged.resumed.length
      ? showNote(next, 'Saved run restored', ['An earlier run of this protocol', 'was found and is further along.', 'It continues here. The run you', 'just started is in its run log.'])
      : next);
    ui.toast(merged.message);
  };

  /** After the page was frozen: ending timers and alerting wait for a look in storage, but not for long. */
  const wakeHold = createWakeHold(LOOK_WAIT_MS);
  /** A look started by a wake is still out. */
  let wakeLookOut = false;
  /** This copy may draw on the glasses now. */
  const drawing = (): boolean => glassesOpen && !exitPending && ownership.active;

  function refresh(): void {
    const state = store.get();
    page = buildPage(state, Date.now());
    guard.built(page, state);
    preview.show(page);
    if (drawing()) display?.show(page);
    hint.textContent = HINTS[state.screen.kind];
  }

  /** Glasses input arrived here (or the page was brought to the front): this copy drives the glasses. */
  const claim = (now: number): void => {
    if (!ownership.claim(now)) return;
    // The other copy should know at once: it reads this copy's heartbeat.
    beat.now();
    // Another copy drew on them meanwhile: what they show is not known.
    display?.invalidate();
    refresh();
  };

  /* ----- hands-free: head gestures drive the step screen ----- */
  let detector: HeadGestureDetector | undefined;
  let detectorKey = '';
  const onHeadSample = (sample: HeadSample): void => {
    const gesture = detector?.push(sample);
    if (!gesture || store.get().screen.kind !== 'step') return;
    // Tilt right = next, tilt left = previous, look up = the tap action. Same guards as touch apply.
    const mapped: Gesture = gesture === 'right' ? { type: 'down' } : gesture === 'left' ? { type: 'up' } : { type: 'tap' };
    if (exitPending) return; // the exit prompt is up
    const now = Date.now();
    claim(now);
    if (!gate.accept(mapped, now)) return;
    if (acts(mapped)) {
      // Like a touch tap: only on a step the glasses are known to show.
      catchUp(now);
      if (display?.failed || !showsCurrent()) return;
    }
    onGesture(mapped, display?.acting ?? display?.confirmed ?? page);
  };
  // Set from the phone's Setup tab while it calibrates or tests: the glasses then ignore the head.
  let handsFreePaused = false;
  const syncHandsFree = (state: AppState): void => {
    const { handsFree, headCalibration, headSensitivity } = state.settings;
    const wanted = handsFree && !handsFreePaused && !!headCalibration && validateCalibration(headCalibration).ok && state.screen.kind === 'step' && glassesOpen && !!bridge;
    const key = wanted ? `${headCalibration!.createdAt}:${headSensitivity}` : '';
    if (key === detectorKey) return;
    detectorKey = key;
    if (!wanted) {
      detector = undefined;
      imu.unsubscribe(onHeadSample);
      return;
    }
    detector = new HeadGestureDetector(headCalibration!, { sensitivity: headSensitivity });
    void imu.subscribe(onHeadSample);
  };

  let previous = store.get();
  store.subscribe((state) => {
    // A change made on this page while it left the glasses to another copy (the clock changes
    // nothing on a passive copy, so someone is using this page): this copy drives them now.
    // Its save turns the other copy passive, and both must not end up waiting for each other.
    if (!following && !ownership.active) claim(Date.now());
    // The screen first: all calls share one link, and the save must not hold up what the wearer sees.
    refresh();
    if (!following) {
      storage.save(state);
      // Progress in a run is saved at once: the page can be closed right after the glasses exit.
      if (state.runs !== previous.runs || state.screen !== previous.screen || state.quickTimers !== previous.quickTimers) storage.flush();
      // A copy that this save makes passive looks for this copy's heartbeat next.
      beat.soon(Date.now());
    }
    previous = state;
    syncHandsFree(state);
  });
  // The page before the motion sensor: the glasses refuse the sensor while no page exists.
  refresh();
  syncHandsFree(store.get());

  /* ----- another copy of this page may be running (the Even app keeps one going while the phone is locked) ----- */
  let looking: Promise<void> | undefined;
  /** When storage was last looked at for another copy's changes. */
  let lookedAt = 0;
  /** Looks in storage for state another copy has saved, and follows it. One look at a time. */
  const lookForNewer = (quick: boolean): Promise<void> => {
    looking ??= (async () => {
      const newer = await storage.reload(quick).catch(() => undefined);
      lookedAt = Date.now();
      const next = newer && usable(newer);
      if (next) {
        takeOver(next);
      } else if (ownership.state !== 'owner') {
        // The other copy has saved nothing new. During a timed wait that is normal: its
        // heartbeat tells "waiting" from "gone" (one more small read when the last one seen
        // is about to go stale, only for a copy that was superseded; a copy on its own never
        // gets here).
        if (!beatWatch.alive(Date.now())) beatWatch.saw(Date.now(), await storage.otherBeat().catch(() => undefined));
        if (ownership.quiet(beatWatch.alive(Date.now()))) {
          // No save for a while and no fresh heartbeat: it may be gone, and the glasses need someone.
          display?.invalidate();
          refresh();
        }
      }
      sentAtLook = display?.calls ?? 0;
    })().finally(() => {
      looking = undefined;
    });
    return looking;
  };

  let lastTick = Date.now();
  let lastGap = 500;
  /** Since when a timer end has been waiting for a look in storage (a copy that is not sure it is alone). */
  let dueSince = 0;
  /** A timer came due OVERDUE_MS ago and the state this copy follows still shows it counting. */
  const overdue = (now: number): boolean => tick(store.get(), now - OVERDUE_MS).state !== store.get();
  /** The look in storage that a passive copy makes before it takes such a timer end on itself is out. */
  let overdueLook = false;
  const imuRetry = createPacer(5000);
  /** Sensor starts tried by the tick since the sensor last ran. Not without end: glasses that answer "no" every time are left alone. */
  let imuRetries = 0;
  /** Nothing is on its way to the glasses, and what they show is not the state the app is in. */
  const behind = (): boolean =>
    !!display && drawing() && display.settled && !showsAll() && (!lostAt || Date.now() - lostAt >= LOST_RETRY_MS);

  /** What the clock asks for: end timers that are due, alert, redraw countdowns, and send a page the glasses are missing. */
  const clockDuties = (): void => {
    const now = Date.now();
    // A passive copy leaves ending timers and alerting to the copy that is ahead.
    const result = ownership.active && !wakeHold.holding(now) ? tick(store.get(), ownership.clockFor(now)) : undefined;
    if (result && result.state !== store.get()) {
      if (clockDuty({ state: ownership.state, now, lookedAt, dueSince }) === 'look') {
        dueSince ||= now;
        void lookForNewer(true);
      } else {
        dueSince = 0;
        // A copy that was not sure it is alone has waited and looked, and ends the timer
        // itself: it is the one doing the work, and says so to any other copy from now on.
        if (ownership.state === 'unsure') {
          ownership.claim(now);
          beat.now();
        }
        store.set(result.state);
        announce(result.finished);
      }
    } else if (needsRefresh(store.get()) || display?.failed || behind()) {
      refresh();
    }
  };

  // Timers are stored as wall-clock end times, so a throttled or reloaded page never loses time.
  setInterval(() => {
    const now = Date.now();
    if (exitPending && now - exitPending > 20_000) exitPending = 0; // the prompt never answered
    const woke = wokeUp(lastTick, now);
    const gap = now - lastTick;
    const previousGap = lastGap;
    lastGap = gap;
    lastTick = now;
    if (bridge && woke) {
      // The page was frozen, and another copy may have run meanwhile: take over what it saved
      // before ending a timer (again) or alerting. Not for long: storage may not answer.
      // The page the glasses confirmed stays, and so do taps on it: a page that is merely
      // throttled "wakes" at every tick, and must not redraw and refuse taps each time. If
      // another copy did run, the look finds its state and the page is redrawn then (takeOver).
      // Only after a real freeze (10 s), or on a copy that was not the owner anyway, is what
      // the glasses show not trusted: the page is drawn afresh, by clockDuties below.
      // A look from the tick before can still be out (storage hangs): nothing is held again then,
      // unless this is a real freeze.
      if (wakeHold.wake(now, wakeLookOut && gap < FROZEN_MS)) {
        wakeLookOut = true;
        if (redrawOnWake(ownership.state, gap, previousGap)) display?.invalidate();
        ownership.polled(now);
        // After a real freeze the look reads the library too; a throttled tick reads the session alone.
        // Timers that came due are ended as soon as the look is back, not at the next tick.
        void lookForNewer(gap < FROZEN_MS).then(() => {
          wakeLookOut = false;
          wakeHold.done();
          clockDuties();
        });
      }
    } else if (bridge && ownership.pollDue(now)) {
      ownership.polled(now);
      void lookForNewer(true);
    }
    // A passive copy leaves timers to the copy that drives the glasses. When that copy has
    // let one lie for 6 s, its heartbeat no longer counts. A fresh look in storage first
    // (it may have saved the end a moment ago); if that shows nothing, this copy takes the
    // clock up, draws, and ends the timer.
    if (bridge && ownership.state === 'passive' && !overdueLook && overdue(now)) {
      overdueLook = true;
      void (looking ?? Promise.resolve()).then(() => lookForNewer(true)).then(() => {
        overdueLook = false;
        const at = Date.now();
        if (ownership.state !== 'passive' || !overdue(at) || !ownership.overdue()) return;
        beatWatch.distrust(at);
        display?.invalidate();
        refresh();
        clockDuties();
      });
    }
    clockDuties();
    // The copy that drives the glasses leaves its heartbeat for another copy that may be
    // running: one small write every 10 s, only while a run is in progress or a timer is up.
    if (bridge && beat.due(now, ownership.state === 'owner', liveTimers(store.get()).length > 0 || activeProtocols(store.get()).length > 0)) storage.beat();
    if (lostAt) {
      if (showsAll()) {
        // The page is back on the glasses.
        lostAt = 0;
        lostTold = false;
        showStatus();
      } else if (!lostTold && now - lostAt >= LOST_TELL_MS) {
        // It did not come back by itself: say so on the phone, where "Reopen" is offered.
        lostTold = true;
        showStatus();
      }
    }
    // Hands-free is on but the sensor is not: its start was refused (no page yet, a slow link). Paced, because it gives up after a few refusals.
    if (imu.running) imuRetries = 0;
    else if (detector && display?.confirmed && imuRetries < IMU_RETRIES && imuRetry.due(now)) {
      imuRetries++;
      imu.rearm();
    }
    ui.tick();
  }, 500);

  window.addEventListener('pointerdown', unlockAudio);

  // Where the copies share one WebView profile, another copy's change shows at once: this event
  // is only raised for writes made by another page. Stop drawing now, and follow what it saves.
  window.addEventListener('storage', (event) => {
    if (!bridge || event.key !== STORAGE_KEYS.session || !storage.writtenByOther(event.newValue)) return;
    ownership.superseded();
    void lookForNewer(true);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') {
      storage.flush();
      return;
    }
    // Brought to the front: take over what another copy saved while this one was away, then drive the glasses again.
    void lookForNewer(false).then(() => claim(Date.now()));
  });
  // The host can also hand state from one copy of the page to the next directly.
  let adoptedAt = 0;
  const hooks = window as unknown as { __getStateSnapshot?: () => string; __restoreState?: (raw: string) => void };
  hooks.__getStateSnapshot = () => JSON.stringify({ labProtocols: takeSnapshot(store.get(), Date.now()) });
  hooks.__restoreState = (raw) => {
    try {
      const restored = restoreSnapshot((JSON.parse(raw) as { labProtocols?: unknown }).labProtocols);
      if (!restored || restored.savedAt <= adoptedAt) return;
      adoptedAt = restored.savedAt;
      const next = usable(restored.state);
      if (next) store.set(next);
    } catch {
      /* not ours, or not JSON */
    }
  };

  if (bridge && display) {
    const eventTypeOf = (event: EvenHubEvent): number | undefined =>
      event.sysEvent?.eventType ?? event.textEvent?.eventType ?? event.listEvent?.eventType;

    bridge.onEvenHubEvent((event) => {
      // Motion samples share the event channel; without this check each one would read as a tap.
      if (event.sysEvent?.imuData) {
        const sample = toHeadSample(event.sysEvent.imuData, Date.now());
        if (sample) imu.feed(sample);
        return;
      }
      if (event.audioEvent) return;

      // "Tap then long press" opens the glasses' own menu, and its first tap may already have
      // been delivered as an ordinary tap or row tap. Take that back: opening a menu must not check a step off.
      if (eventTypeOf(event) === 9) {
        const before = undo.takeBack('menu', store.get(), Date.now());
        if (before) store.set(before);
        return;
      }

      // The page whose text or list the glasses show: what a touch is made on.
      const shown = display.acting ?? display.confirmed ?? page;
      const list = shown.boxes.find((box) => box.type === 'list');
      let input = interpret(event, !!list);
      // A tap on the first row arrives without a row number; if the row's text came along, trust the text.
      const named = event.listEvent?.currentSelectItemName;
      if (input?.kind === 'gesture' && input.gesture.type === 'select' && event.listEvent?.currentSelectItemIndex === undefined && named && list?.type === 'list') {
        const at = list.items.indexOf(named);
        if (at >= 0) input = { kind: 'gesture', gesture: { type: 'select', index: at } };
      }
      if (!input) {
        // A touch that means nothing on this page still shows where the glasses' input arrives.
        const touch = !!event.listEvent || !!event.textEvent || event.sysEvent?.eventType === undefined;
        if (touch && !exitPending) claim(Date.now());
        return;
      }
      if (input.kind === 'gesture') {
        if (exitPending) return; // the exit prompt owns the touchpad
        const now = Date.now();
        const gesture = input.gesture;
        claim(now);
        // The echo filter sees every touch, also one that is dropped below: its echo must not pass as a new one.
        if (!gate.accept(gesture, now)) return;
        if (acts(gesture)) {
          // A tap acts on the state the app is in; the wearer made it on what the glasses showed.
          // While a screen update is on its way, waiting or failed, those differ, and the tap would
          // check off a step that was never shown. So it is dropped; swipes and back stay.
          catchUp(now);
          if (display.failed || !showsCurrent()) return;
        }
        if (gesture.type === 'double') {
          // Some firmware reports a double-tap after its own first tap. That tap was not meant
          // as one: opening the menu must not check the step off.
          const before = undo.takeBack('double', store.get(), now);
          if (before) store.set(before);
        }
        onGesture(gesture, shown);
      } else if (input.kind === 'foreground') {
        if (exitPending) return; // around the exit prompt this only says the prompt is showing
        if (!glassesOpen) {
          glassesOpen = true;
          showStatus();
        }
        // The link works: nothing needs to be held back or to wait out a pause.
        linkIsBack();
        display.retryNow();
        lostAgainFromNow();
        imu.rearm();
        detector?.reset();
        claim(Date.now());
        refresh();
        // Another copy may have run while this one was in the background: follow what it saved, then drive the glasses again.
        void lookForNewer(false).then(() => claim(Date.now()));
      } else if (input.kind === 'background') {
        storage.flush();
        if (exitPending) {
          // The wearer answered "no": the page underneath may have been cleared, so draw it again.
          exitPending = 0;
          display.invalidate();
          refresh();
        }
      } else {
        // The app was closed on the glasses, or the glasses lost it (the link dropped).
        storage.flush();
        imu.stop();
        exitPending = 0;
        display.markClosed();
        if (input.reason === 'exit') {
          glassesOpen = false;
          lostAt = 0;
          lostTold = false;
          showStatus();
        } else if (!lostAt) {
          // The glasses lost the app without the wearer leaving it. The tick sends the page
          // again shortly, and tells the phone if it does not come back.
          lostAt = Date.now();
        }
      }
    });

    let wasConnected = true;
    bridge.onDeviceStatusChanged((device) => {
      // The first status can be an empty default, and battery or wearing updates arrive often:
      // only a real change to "connected" is a reason to draw the page again.
      const isConnected = device.connectType === DeviceConnectType.Connected;
      if (device.batteryLevel) status.battery = device.batteryLevel;
      if (device.connectType === DeviceConnectType.None || device.connectType === undefined) return;
      connected = isConnected;
      status.mode = isConnected ? 'connected' : 'disconnected';
      showStatus();
      if (isConnected && !wasConnected && glassesOpen) {
        linkIsBack();
        display.retryNow();
        lostAgainFromNow();
        display.invalidate();
        imu.rearm();
        refresh();
      }
      wasConnected = isConnected;
    });

    window.addEventListener('pagehide', () => {
      storage.flush();
      imu.stop();
    });
  }
}

void main();
