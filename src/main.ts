import { DeviceConnectType, waitForEvenAppBridge, type EvenAppBridge } from '@evenrealities/even_hub_sdk';
import { initialState, needsRefresh, normalize, reduceGesture, stepLabel, tick, withBuiltins } from './core/app';
import type { AppState, Gesture } from './core/types';
import { builtinProtocols } from './data/builtins';
import { GlassesDisplay } from './glasses/display';
import { interpret, makeDebouncer } from './glasses/input';
import { buildPage, type Page } from './glasses/layout';
import { alertUser, unlockAudio } from './phone/alert';
import { Preview } from './phone/preview';
import { PhoneUi, type GlassesStatus } from './phone/ui';
import './phone/style.css';
import { createStorage } from './storage';
import { createStore } from './store';

const hasHost = (): boolean =>
  typeof (window as { flutter_inappwebview?: { callHandler?: unknown } }).flutter_inappwebview?.callHandler === 'function';

/**
 * Returns the bridge only when the page really runs inside the Even app (or its simulator).
 * The SDK's own bridge object also initializes in a plain browser, where every call would
 * fail, so the host's native handler is what decides.
 */
async function connectBridge(): Promise<EvenAppBridge | undefined> {
  for (let waited = 0; !hasHost() && waited < 1500; waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!hasHost()) return undefined;
  const timeout = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 10000));
  try {
    return await Promise.race([waitForEvenAppBridge(), timeout]);
  } catch {
    return undefined;
  }
}

const HINTS: Record<AppState['screen']['kind'], string> = {
  library: 'Swipe to choose, tap to open. Double-tap to leave the app.',
  menu: 'Swipe to choose, tap to select. Double-tap for the library.',
  step: 'Tap: start the timer, count, or check off and continue. Swipe: next / previous step. Double-tap: menu.',
  sections: 'Tap a section to see its steps. Double-tap to go back.',
  steps: 'Tap a step to jump to it. Double-tap to go back.',
  materials: 'Swipe to page. Tap to go back.',
  confirmRestart: 'Tap to choose. Double-tap to go back.',
  finished: 'Tap for the library. Double-tap for the protocol menu.',
};

async function main(): Promise<void> {
  const bridge = await connectBridge();
  const storage = createStorage(bridge);
  const loaded = await storage.load();
  const now = Date.now();
  const builtins = builtinProtocols(now);
  // A saved library keeps its own contents and is only given built-ins it has never seen.
  const store = createStore<AppState>(
    loaded ? withBuiltins(normalize(loaded), builtins) : normalize(initialState(builtins)),
  );

  const display = bridge ? new GlassesDisplay(bridge, (message) => console.warn(`[glasses] ${message}`)) : undefined;
  let glassesOpen = true;
  let page: Page = buildPage(store.get(), now);

  const onGesture = (gesture: Gesture): void => {
    const state = store.get();
    if (gesture.type === 'double' && state.screen.kind === 'library') {
      // Top level: hand over to the glasses' own "exit?" prompt.
      void display?.exitPrompt();
      return;
    }
    // Bring timers up to this moment first: with the phone locked the half-second tick may not
    // have run, and a tap must act on a timer that has really ended, not on a stale "running".
    const at = Date.now();
    const caughtUp = tick(state, at);
    if (caughtUp.finished.length) alertUser();
    store.set(reduceGesture(caughtUp.state, gesture, at));
  };

  const preview = new Preview(onGesture);
  document.getElementById('glasses')!.append(preview.element);
  const hint = document.getElementById('hint')!;

  const status: GlassesStatus = { mode: bridge ? 'connected' : 'preview' };
  const ui = new PhoneUi(
    document.getElementById('app')!,
    document.getElementById('status')!,
    document.getElementById('toast')!,
    store,
    () => {
      glassesOpen = true;
      ui.setStatus({ ...status, mode: 'connected' });
      refresh();
    },
  );
  ui.setStatus(status);

  function refresh(): void {
    const state = store.get();
    page = buildPage(state, Date.now());
    preview.show(page);
    if (glassesOpen) display?.show(page);
    hint.textContent = HINTS[state.screen.kind];
  }

  store.subscribe((state) => {
    storage.save(state);
    refresh();
  });
  refresh();

  // Timers are stored as wall-clock end times, so a throttled or reloaded WebView never loses time.
  setInterval(() => {
    const result = tick(store.get(), Date.now());
    if (result.finished.length) {
      store.set(result.state);
      const first = result.finished[0];
      alertUser();
      const what = first.timer.over ? 'Past time limit' : 'Timer done';
      ui.toast(`${what}: ${first.protocol.title}, ${stepLabel(first.step, first.stepIndex)}`);
    } else if (needsRefresh(store.get())) {
      refresh();
    }
  }, 500);

  window.addEventListener('pointerdown', unlockAudio, { once: true });

  if (bridge && display) {
    const fresh = makeDebouncer();
    bridge.onEvenHubEvent((event) => {
      const input = interpret(event, page.boxes.some((box) => box.type === 'list'));
      if (!input) return;
      if (input.kind === 'gesture') {
        if (fresh(input.gesture, Date.now())) onGesture(input.gesture);
      } else if (input.kind === 'foreground') {
        // Also fires when the glasses' own menu overlay opens, so no forced redraw here.
        if (!glassesOpen) {
          glassesOpen = true;
          ui.setStatus({ ...status, mode: 'connected' });
        }
        refresh();
      } else if (input.kind === 'background') {
        storage.flush();
      } else {
        storage.flush();
        glassesOpen = false;
        display.markClosed();
        ui.setStatus({ ...status, mode: 'closed' });
      }
    });

    bridge.onDeviceStatusChanged((device) => {
      status.battery = device.batteryLevel;
      status.mode = device.connectType === DeviceConnectType.Connected ? 'connected' : 'disconnected';
      ui.setStatus(glassesOpen ? status : { ...status, mode: 'closed' });
      if (status.mode === 'connected' && glassesOpen) {
        display.invalidate();
        refresh();
      }
    });
  }
}

void main();
