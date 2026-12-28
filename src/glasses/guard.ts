import type { Gesture } from '../core/types';

/**
 * Small decisions of the wiring in main.ts, kept free of the DOM and the bridge so they
 * can be tested: may a touch act, is a tap taken back, does this copy of the page own the
 * glasses, has a timer end been announced already.
 */

/* ---------- does the glasses' screen match the state a touch would act on? ---------- */

export interface ShownGuard<P extends object, S> {
  /** Remembers which state a page was built from. */
  built(page: P, from: S): void;
  /**
   * True when the page the glasses last confirmed was built from exactly `state`. A tap
   * acts on the state, but the wearer made it on what the glasses showed: while an update
   * is on its way, queued or failed, those are two different things, and the tap would
   * check off a step that was never shown. Countdown redraws are built from the same state
   * object, so they do not get in the way.
   */
  current(confirmed: P | undefined, state: S): boolean;
}

export function createShownGuard<P extends object, S>(): ShownGuard<P, S> {
  // Weak: pages are replaced twice a second, and nothing else should keep them alive.
  const from = new WeakMap<P, S>();
  return {
    built: (page, state) => void from.set(page, state),
    current: (confirmed, state) => confirmed !== undefined && from.get(confirmed) === state,
  };
}

/** Gestures that do something to the run. Swipes and double-tap only move around and stay allowed on a stale screen. */
export const acts = (gesture: Gesture): boolean => gesture.type === 'tap' || gesture.type === 'select';

/* ---------- a tap that was only the first half of another gesture ---------- */

/**
 * How long after a tap a following event still makes it "the first half": a double-tap that
 * the firmware reports after its own first tap, and the long press of "tap then long press"
 * (the glasses' own menu), which by its nature comes later.
 */
export const TAKE_BACK_MS = { double: 500, menu: 1200 };

export interface TapUndo<S> {
  /** Records what a tap or row tap did (`before` -> `after`); any other gesture, or a tap that changed nothing, clears the record. */
  note(gesture: Gesture, before: S, after: S, at: number): void;
  /**
   * The state to return to when `follow` arrives and shows the recorded tap was not meant
   * as one. Undefined when there is nothing to take back: no tap, too long ago, or the
   * state has moved on since (taking it back would then undo something else too).
   * A long press always ends the record; a double-tap is followed by its own note().
   */
  takeBack(follow: 'double' | 'menu', state: S, now: number): S | undefined;
}

export function createTapUndo<S>(): TapUndo<S> {
  let last: { before: S; after: S; at: number } | undefined;
  return {
    note(gesture, before, after, at) {
      last = acts(gesture) && after !== before ? { before, after, at } : undefined;
    },
    takeBack(follow, state, now) {
      const tap = last;
      last = undefined;
      if (!tap || state !== tap.after) return undefined;
      const age = now - tap.at;
      return age >= 0 && age < TAKE_BACK_MS[follow] ? tap.before : undefined;
    },
  };
}

/* ---------- which copy of the page owns the glasses ---------- */

/** How often a copy that is not being touched looks in storage for another copy's changes. */
export const POLL_MS = 3000;
/** Polls in a row that find nothing newer before a passive copy concludes the other one is gone (about 12 s). */
export const QUIET_POLLS = 4;
/** How long a copy that is not sure it is alone lets a timer end lie, so the owning copy can handle and save it first. */
export const DEFER_MS = 2000;

/**
 * How often the copy that drives the glasses leaves its heartbeat in the Even app's storage,
 * and how long another copy takes one for a sign of life. During a timed incubation nothing
 * is saved for many minutes, so saves alone cannot tell a waiting copy from one that is gone.
 */
export const BEAT_MS = 10_000;
export const BEAT_FRESH_MS = 30_000;
/** A heartbeat stamped this far "ahead" still counts (a slow call, a clock read a moment apart); further ahead, the clock was set back. */
const BEAT_AHEAD_MS = 5000;

/**
 * A fresh heartbeat only says that the other copy's page is running. If a timer came due
 * this long ago and the state that copy saves still shows it counting, it is not doing its
 * job (it was frozen a moment before the end, say), and the wait for its heartbeat to go
 * stale would make the alert up to half a minute late. A passive copy then takes the clock
 * up at once, as an unsure one: it still looks in storage before it ends the timer.
 */
export const OVERDUE_MS = 6000;

/** Whether another copy's heartbeat of this age (ms; undefined: none, or not readable) says that copy is alive. */
export const heartbeatFresh = (age: number | undefined): boolean => age !== undefined && age > -BEAT_AHEAD_MS && age < BEAT_FRESH_MS;

/**
 * The Even app can run a second copy of the page (in the background while the phone is
 * locked). Both would draw on the same glasses and save over each other. Who may act is
 * decided by what each copy can observe, never by whether the page is visible: a single
 * copy that keeps running with the phone locked is hidden too, and has to go on drawing
 * the countdown, ending timers and alerting.
 *
 * - 'owner': nothing says otherwise (the start), or the glasses' input arrives here.
 * - 'passive': storage held newer state written by another copy. This copy draws nothing,
 *   changes nothing by the clock and raises no alert; it only follows what the other saves.
 *   It stays so for as long as the other copy's heartbeat is fresh.
 * - 'unsure': the other copy has saved nothing for a while and left no fresh heartbeat. It
 *   may be gone, so this copy takes up the clock duties again, but lets the other go first
 *   where both would act. A fresh heartbeat of the other makes it passive again.
 */
export type OwnerState = 'owner' | 'passive' | 'unsure';

export interface Ownership {
  readonly state: OwnerState;
  /** May draw on the glasses, end timers and alert. */
  readonly active: boolean;
  /** Storage held newer state written by another copy. */
  superseded(): void;
  /** Glasses input arrived here, or the page was brought to the front. True when this copy was not the owner before: the glasses then have to be drawn afresh. */
  claim(now: number): boolean;
  /**
   * A poll found nothing newer. `alive`: the other copy's heartbeat is fresh, so it is only
   * waiting (for a timer, for the wearer). True when this ended a passive spell.
   */
  quiet(alive?: boolean): boolean;
  /** A timer end has been left unhandled by the other copy for OVERDUE_MS. True when this ended a passive spell. */
  overdue(): boolean;
  /** Time to look in storage for another copy's changes. An owner that is being touched does not need to. */
  pollDue(now: number): boolean;
  polled(now: number): void;
  /** The moment up to which timers may be ended at `now`: an unsure copy holds back, see DEFER_MS. */
  clockFor(now: number): number;
}

export function createOwnership(): Ownership {
  let state: OwnerState = 'owner';
  let quietPolls = 0;
  let lastPoll = 0;
  let lastInput = -Infinity;
  return {
    get state() {
      return state;
    },
    get active() {
      return state !== 'passive';
    },
    superseded() {
      state = 'passive';
      quietPolls = 0;
    },
    claim(now) {
      lastInput = now;
      const taken = state !== 'owner';
      state = 'owner';
      return taken;
    },
    quiet(alive = false) {
      if (state === 'unsure' && alive) {
        // The copy that was taken for gone is there after all. The quiet polls stay counted:
        // when its heartbeat stops again, the next poll is enough.
        state = 'passive';
        return false;
      }
      if (state !== 'passive') return false;
      quietPolls++;
      if (alive || quietPolls < QUIET_POLLS) return false;
      state = 'unsure';
      return true;
    },
    overdue() {
      if (state !== 'passive') return false;
      state = 'unsure';
      return true;
    },
    pollDue(now) {
      if (now - lastPoll < POLL_MS) return false;
      return state !== 'owner' || now - lastInput >= POLL_MS;
    },
    polled(now) {
      lastPoll = now;
    },
    clockFor: (now) => (state === 'unsure' ? now - DEFER_MS : now),
  };
}

/**
 * When the driving copy leaves its heartbeat: every BEAT_MS, only while it is the owner and
 * there is something another copy could get wrong (a run in progress, a timer counting or
 * waiting to be seen). `now()` makes the next one due at once (this copy has just taken the glasses).
 * A copy that another one's save has just made passive counts four looks (about 12 s) before
 * it takes the other for gone; `soon()` sees to it that the heartbeat is there well before that.
 */
export function createBeat(): {
  due(now: number, owner: boolean, busy: boolean): boolean;
  now(): void;
  /** This copy has just changed and saved something: the next heartbeat follows at once unless one went out in the last BEAT_MS / 2. */
  soon(now: number): void;
} {
  let last = -Infinity;
  return {
    due(now, owner, busy) {
      if (!owner || !busy || now - last < BEAT_MS) return false;
      last = now;
      return true;
    },
    now() {
      last = -Infinity;
    },
    soon(now) {
      if (now - last >= BEAT_MS / 2) last = -Infinity;
    },
  };
}

/**
 * What a copy that is not the owner knows of the other copy's heartbeat. A heartbeat of
 * age `a` shows the other alive until it would be BEAT_FRESH_MS old, so it is read again
 * only then (about every 20 to 30 s), not at every look in storage.
 */
export function createBeatWatch(): {
  alive(now: number): boolean;
  saw(now: number, age: number | undefined): void;
  /** The other copy left a timer end unhandled: no heartbeat written up to `now` counts as a sign of life any more. */
  distrust(now: number): void;
} {
  let until = 0;
  let after = -Infinity;
  return {
    alive: (now) => now < until,
    saw(now, age) {
      until = heartbeatFresh(age) && now - age! > after ? now + BEAT_FRESH_MS - Math.max(age!, 0) : 0;
    },
    distrust(now) {
      until = 0;
      after = now;
    },
  };
}

/** A look in storage this recent counts as "just looked". */
export const FRESH_LOOK_MS = 1000;
/** How long a timer end waits for that look at most. Storage may not answer, and the timer must not lie for it. */
export const LOOK_LIMIT_MS = 3000;

/**
 * What a copy does when the clock says a timer has ended (already DEFER_MS ago, for an
 * unsure copy): act, or first look in storage whether the other copy has handled it.
 * `lookedAt` is when storage was last read, `dueSince` since when this end has been
 * waiting for that (0: not yet).
 */
export function clockDuty(at: { state: OwnerState; now: number; lookedAt: number; dueSince: number }): 'act' | 'look' {
  if (at.state !== 'unsure') return 'act';
  if (at.now - at.lookedAt <= FRESH_LOOK_MS) return 'act';
  if (at.dueSince && at.now - at.dueSince >= LOOK_LIMIT_MS) return 'act';
  return 'look';
}

/* ---------- one alert per timer end ---------- */

/** What identifies one timer event (an end, a round end, a limit passed), whichever copy of the state it is read from. */
export interface AlertSource {
  label: string;
  timer: { status: string; round: number; endedAt?: number; over?: boolean };
}

export const alertKey = (ref: AlertSource): string =>
  `${ref.label}|${ref.timer.round}|${ref.timer.status}|${ref.timer.over ? 'over' : ''}|${ref.timer.endedAt ?? ''}`;

/**
 * Remembers which timer events have been announced. After state is taken over from
 * storage a timer can "end" a second time on this page (the saved copy still had it
 * running); the wearer has heard that one.
 */
export function createAlertLog(limit = 200): { fresh<T extends AlertSource>(finished: T[]): T[] } {
  const known = new Set<string>();
  const remember = (key: string): void => {
    known.add(key);
    // Oldest out first; a Set keeps insertion order.
    if (known.size > limit) known.delete(known.values().next().value as string);
  };
  return {
    fresh(finished) {
      return finished.filter((ref) => {
        const key = alertKey(ref);
        if (known.has(key)) return false;
        remember(key);
        return true;
      });
    },
  };
}

/* ---------- pacing ---------- */

/** Lets something happen at most once per `everyMs` (a refused sensor start must not be hammered: it gives up after a few refusals). */
export function createPacer(everyMs: number): { due(now: number): boolean } {
  let last = -Infinity;
  return {
    due(now) {
      if (now - last < everyMs) return false;
      last = now;
      return true;
    },
  };
}

/** True when the half-second tick has not run for this long: the page was frozen or heavily throttled, and another copy may have run meanwhile. */
export const WAKE_GAP_MS = 2000;
export const wokeUp = (lastTick: number, now: number): boolean => now - lastTick > WAKE_GAP_MS;

/**
 * What a wake holds back while storage is looked at: ending timers and alerting (another copy
 * may have done both meanwhile), for at most `waitMs`, because storage may not answer.
 * A page whose tick is throttled to more than WAKE_GAP_MS "wakes" at every tick. Its look
 * can still be out at the next one (storage hangs): then nothing is held again and no
 * second look is asked for, or timers would be held at every tick and end late for good.
 */
export function createWakeHold(waitMs: number): {
  /** A wake at `now`; `lookOut`: a look from an earlier tick is still out. True when a look is to be started (and timer ends are held for it). */
  wake(now: number, lookOut: boolean): boolean;
  holding(now: number): boolean;
  /** The look is back. */
  done(): void;
} {
  let until = 0;
  return {
    wake(now, lookOut) {
      if (lookOut) return false;
      until = now + waitMs;
      return true;
    },
    holding: (now) => now < until,
    done() {
      until = 0;
    },
  };
}

/** A gap between ticks this long is taken for a real freeze of the page, not for throttling. */
export const FROZEN_MS = 10_000;

/**
 * Whether a wake makes the page the glasses confirmed doubtful, given the gap since the last
 * tick. Not for the owner after a short gap: a page whose tick is throttled to a few seconds
 * "wakes" at every tick, nothing it knows of has drawn on the glasses, and a full redraw
 * each time would flicker and refuse taps on a step that is shown. If another copy did draw
 * meanwhile, the look finds its state and the page is redrawn then.
 * After a real freeze the page is drawn afresh once, as before: another copy may have run
 * and drawn without its saves ever reaching storage, and a tap must not act on a step the
 * glasses do not show. (A page throttled that hard redraws once per tick, 10 s or more apart.)
 */
export const redrawOnWake = (state: OwnerState, gapMs: number, previousGapMs = Infinity): boolean =>
  // A long gap straight after normal half-second ticks is a freeze, however short: only long
  // gaps in a row are throttling, where the page is kept.
  state !== 'owner' || gapMs >= FROZEN_MS || previousGapMs <= WAKE_GAP_MS;
