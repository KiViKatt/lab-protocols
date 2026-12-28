import type { AppState } from '../../core/types';
import type { HeadSample } from '../../glasses/headGestures';
import type { Store } from '../../store';

/** Live samples from the glasses' motion sensor, for calibrating and testing head gestures. */
export interface ImuService {
  /** False in a plain browser and in the simulator, which has no motion sensor. */
  readonly available: boolean;
  /** Starts the stream (if it is not already running) and calls `onSample` for every reading. Resolves false if the glasses refuse. */
  subscribe(onSample: (sample: HeadSample) => void): Promise<boolean>;
  unsubscribe(onSample: (sample: HeadSample) => void): void;
}

/** What every phone view is given. Views read and change the app only through the store. */
export interface ViewContext {
  store: Store<AppState>;
  /** Shows a short message at the bottom of the phone page. */
  toast(message: string): void;
  /** Current time in ms; injected so views can be tested. */
  now(): number;
  /** Whether real glasses are connected (false in preview mode). */
  glassesConnected(): boolean;
  /**
   * What "the glasses" are right now: none (a plain browser, or the link is down), connected,
   * or closed (the wearer left the app on the glasses, which then show nothing of it).
   */
  glassesState(): GlassesState;
  /**
   * Brings the app back on the glasses when it was closed there. A view calls this before it
   * puts something on the glasses, so "Show on glasses" shows it there and not only in the preview.
   */
  showOnGlasses(): void;
  imu: ImuService;
  /**
   * Pauses head-gesture control of the glasses without touching the saved setting (while the
   * Setup tab calibrates or tests). Not saved: a page that is closed mid-test comes back unpaused.
   */
  pauseHandsFree?(paused: boolean): void;
}

export type GlassesState = 'none' | 'connected' | 'closed';

/** The part of the context the page's wiring supplies; the shell (ui.ts) adds the two glasses members from its own status. */
export type BaseViewContext = Omit<ViewContext, 'glassesState' | 'showOnGlasses'>;

/** The message after a view has opened something on the glasses, worded for where it can really be seen. */
export function openedText(glasses: GlassesState, title: string): string {
  if (glasses === 'connected') return `On the glasses: ${title}`;
  if (glasses === 'closed') return `The app is closed on the glasses. Opened in the preview: ${title}`;
  return `Opened in the preview: ${title}`;
}

/** The shell's glasses status as the views see it: "closed" wins, because closed glasses show nothing even while linked. */
export function glassesStateOf(mode: 'preview' | 'connected' | 'disconnected' | 'closed', connected: boolean): GlassesState {
  if (mode === 'closed') return 'closed';
  return connected ? 'connected' : 'none';
}

/**
 * One tab of the phone page. `element` is created once and stays in the DOM while the tab
 * is shown; `update` is called after every store change and about once a second (for
 * countdowns), and must not rebuild a field the user is typing in.
 */
export interface PhoneView {
  element: HTMLElement;
  update(state: AppState): void;
  /** Called when the tab is left: stop streams and timers here. */
  hide?(): void;
}
