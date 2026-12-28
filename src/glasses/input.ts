import { OsEventTypeList, type EvenHubEvent } from '@evenrealities/even_hub_sdk';
import type { Gesture } from '../core/types';

export type GlassesInput =
  | { kind: 'gesture'; gesture: Gesture }
  | { kind: 'foreground' }
  | { kind: 'background' }
  /** 'exit': the wearer left the app. 'lost': the link dropped; the app may come back. */
  | { kind: 'closed'; reason: 'exit' | 'lost' };

/**
 * Translates a raw Even Hub event into app input.
 *
 * Quirks handled here:
 * - A click is event type 0, which the transport drops, so it arrives with no eventType at all.
 * - On a text page a click arrives as a bare sysEvent; swipes arrive as textEvent scroll-boundary events.
 * - On a list page the firmware moves the highlight itself and only reports the clicked row
 *   (row 0 likewise arrives without an index).
 */
export function interpret(event: EvenHubEvent, pageHasList: boolean): GlassesInput | undefined {
  if (event.menuItemClickEvent?.itemID !== undefined) {
    return { kind: 'gesture', gesture: { type: 'menu', id: event.menuItemClickEvent.itemID } };
  }

  if (event.listEvent) {
    const type = event.listEvent.eventType ?? OsEventTypeList.CLICK_EVENT;
    if (type === OsEventTypeList.CLICK_EVENT) {
      return { kind: 'gesture', gesture: { type: 'select', index: event.listEvent.currentSelectItemIndex ?? 0 } };
    }
    if (type === OsEventTypeList.DOUBLE_CLICK_EVENT) return { kind: 'gesture', gesture: { type: 'double' } };
    return undefined;
  }

  const source = event.textEvent ?? event.sysEvent;
  if (!source) return undefined;
  const type = source.eventType ?? OsEventTypeList.CLICK_EVENT;
  switch (type) {
    case OsEventTypeList.CLICK_EVENT:
      // Without a row index a click on a list page cannot be attributed to a row.
      return pageHasList ? undefined : { kind: 'gesture', gesture: { type: 'tap' } };
    case OsEventTypeList.DOUBLE_CLICK_EVENT:
      return { kind: 'gesture', gesture: { type: 'double' } };
    case OsEventTypeList.SCROLL_TOP_EVENT:
      return pageHasList ? undefined : { kind: 'gesture', gesture: { type: 'up' } };
    case OsEventTypeList.SCROLL_BOTTOM_EVENT:
      return pageHasList ? undefined : { kind: 'gesture', gesture: { type: 'down' } };
    case OsEventTypeList.FOREGROUND_ENTER_EVENT:
      return { kind: 'foreground' };
    case OsEventTypeList.FOREGROUND_EXIT_EVENT:
      return { kind: 'background' };
    case OsEventTypeList.ABNORMAL_EXIT_EVENT:
      return { kind: 'closed', reason: 'lost' };
    case OsEventTypeList.SYSTEM_EXIT_EVENT:
      return { kind: 'closed', reason: 'exit' };
    default:
      return undefined;
  }
}

/** Drops a repeat of the same gesture arriving implausibly fast (one touch reported twice). */
export function makeDebouncer(windowMs = 120): (gesture: Gesture, now: number) => boolean {
  let lastKey = '';
  let lastAt = -Infinity;
  return (gesture, now) => {
    const key = JSON.stringify(gesture);
    // A dropped repeat must not restart the window: otherwise a steady stream of the same
    // gesture, each less than a window after the last, would be swallowed without end.
    if (key === lastKey && now - lastAt < windowMs) return false;
    lastKey = key;
    lastAt = now;
    return true;
  };
}
