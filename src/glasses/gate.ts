import type { Gesture } from '../core/types';

/**
 * Real glasses report one physical touch more than once: the firmware has been seen to
 * send each tap and double-tap twice, 50-100 ms apart, and a tap can be trailed by a stray
 * swipe. The simulator never does this. In a lab protocol a repeat that slips through is
 * not cosmetic: it would start a timer and skip ahead, count a rinse twice, or confirm a
 * stop point with a single touch.
 *
 * So each kind of gesture has a quiet period in which the same gesture is treated as an
 * echo. The periods are longer than the echoes that have been measured and shorter than a
 * person can deliberately repeat the gesture: nobody taps a temple twice in a fifth of a
 * second without the glasses reporting a double-tap instead.
 */
export const QUIET_MS = { tap: 200, select: 200, double: 600, swipe: 300, menu: 400, swipeAfterTap: 150 };

export interface GestureGate {
  /** True if the gesture should be acted on, false if it is an echo of the one before. */
  accept(gesture: Gesture, now: number): boolean;
}

function kindOf(gesture: Gesture): string {
  switch (gesture.type) {
    case 'select':
      return `select:${gesture.index}`;
    case 'menu':
      return `menu:${gesture.id}`;
    default:
      return gesture.type;
  }
}

function quietFor(gesture: Gesture): number {
  switch (gesture.type) {
    case 'tap':
      return QUIET_MS.tap;
    case 'select':
      return QUIET_MS.select;
    case 'double':
      return QUIET_MS.double;
    case 'menu':
      return QUIET_MS.menu;
    default:
      return QUIET_MS.swipe;
  }
}

export function createGestureGate(): GestureGate {
  const lastAccepted = new Map<string, number>();
  let lastTapAt = -Infinity;
  return {
    accept(gesture, now) {
      const kind = kindOf(gesture);
      const previous = lastAccepted.get(kind);
      // Only accepted gestures restart the quiet period, so a steady stream is thinned, never silenced.
      if (previous !== undefined && now >= previous && now - previous < quietFor(gesture)) return false;
      const isSwipe = gesture.type === 'up' || gesture.type === 'down';
      if (isSwipe && now >= lastTapAt && now - lastTapAt < QUIET_MS.swipeAfterTap) return false;
      // A double-tap also arrives after its own first tap on some firmware. The double is real and
      // passes; the tap has been acted on by then, and main.ts takes it back (guard.ts, createTapUndo).
      lastAccepted.set(kind, now);
      if (gesture.type === 'tap' || gesture.type === 'select') lastTapAt = now;
      return true;
    },
  };
}
