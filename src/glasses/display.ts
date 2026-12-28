import {
  StartUpPageCreateResult,
  type EvenAppBridge,
} from '@evenrealities/even_hub_sdk';
import type { Box, Page, TextBox } from './layout';
import { PAD } from './pages';
import { bridgeCall } from './queue';

const sameGeometry = (a: Box, b: Box) =>
  a.type === b.type && a.name === b.name && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/**
 * True when `next` can be reached from `prev` by only changing text contents.
 * Only what is drawn counts (boxes and the menu): anything else a page carries for the
 * app's own use never reaches the glasses, so it must not cost a rebuild.
 */
export function sameLayout(prev: Page, next: Page): boolean {
  if (prev.boxes.length !== next.boxes.length) return false;
  if (JSON.stringify(prev.menu ?? null) !== JSON.stringify(next.menu ?? null)) return false;
  return prev.boxes.every((a, i) => {
    const b = next.boxes[i];
    if (!sameGeometry(a, b)) return false;
    if (a.type === 'list' && b.type === 'list') {
      return a.items.length === b.items.length && a.items.every((item, k) => item === b.items[k]);
    }
    return true;
  });
}

function toContainer(page: Page) {
  const textObject: Record<string, unknown>[] = [];
  const listObject: Record<string, unknown>[] = [];
  page.boxes.forEach((box, i) => {
    const base = {
      xPosition: box.x,
      yPosition: box.y,
      width: box.w,
      height: box.h,
      containerID: i + 1,
      containerName: box.name,
      paddingLength: PAD,
      borderWidth: 0,
      isEventCapture: box.capture ? 1 : 0,
    };
    if (box.type === 'text') {
      textObject.push({ ...base, content: box.content, textColor: box.color });
    } else {
      listObject.push({
        ...base,
        itemContainer: {
          itemCount: box.items.length,
          itemWidth: 0,
          isItemSelectBorderEn: 1,
          itemName: box.items,
        },
      });
    }
  });
  const container: Record<string, unknown> = { containerTotalNum: page.boxes.length };
  if (textObject.length) container.textObject = textObject;
  if (listObject.length) container.listObject = listObject;
  if (page.menu?.length) {
    container.menuObject = { menuItems: page.menu.map((m) => ({ itemID: m.id, itemName: m.label })) };
  }
  return container;
}

const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 8000;
/** Consecutive refused redraws after which the page is assumed gone and created again (once). */
const RECREATE_AFTER = 3;

/**
 * Pushes pages to the glasses. Calls are serialized and coalesced (only the newest
 * pending page is sent), and a page that differs from the last one only in text is
 * sent as in-place text updates, which avoids the flicker of a full rebuild.
 *
 * A page the glasses did not take (refused, error, timeout) is sent again until they do,
 * as a full redraw and with a growing pause, so the glasses never stay on a half-updated
 * screen while the app has moved on.
 */
export class GlassesDisplay {
  private shown: Page | undefined;
  /** The newest page whose key boxes (see `acting`) the glasses have confirmed. */
  private keyed: Page | undefined;
  private pending: Page | undefined;
  private busy = false;
  private started = false;
  /** Set by invalidate(); survives a render that is in flight when it is called. */
  private forceFull = false;
  /** Bumped by markClosed(), so a render that was in flight then cannot report the page as up. */
  private epoch = 0;
  /** Bumped by invalidate(), so a render that was in flight then cannot report its page as what the glasses show. */
  private doubt = 0;
  /** The send loop, while it runs. */
  private work: Promise<void> | undefined;
  /** Set while the exit prompt is being asked for: nothing is drawn, and a failed page is not retried. */
  private leaving = false;
  /** Set by retryNow() while a call is out: the next pause between retries is skipped. */
  private hurry = false;
  private sent = 0;
  private failures = 0;
  private recreateTried = false;
  private retryMs = RETRY_MIN_MS;
  private wake: (() => void) | undefined;

  constructor(private readonly bridge: EvenAppBridge, private readonly onError: (message: string) => void = () => {}) {}

  /** The last page the glasses accepted; undefined when what they show is unknown (never drawn, closed, or a failed update). */
  get confirmed(): Page | undefined {
    return this.shown;
  }

  /**
   * The newest page whose text (the box that takes the touches) and status line the glasses
   * have confirmed. Those two are what a tap is made on, and they are sent first, so this
   * page can be one or two calls ahead of `confirmed`: its step number or bottom line may
   * still be on their way. Undefined whenever `confirmed` is.
   */
  get acting(): Page | undefined {
    return this.keyed;
  }

  /** Nothing is waiting to be sent or on its way: `confirmed` is the final word on what the glasses show. */
  get settled(): boolean {
    return !this.busy && !this.pending;
  }

  /** How many calls have gone out to the glasses so far: a change says this copy of the page has drawn on them. */
  get calls(): number {
    return this.sent;
  }

  /** The last attempt was not accepted and is being retried. Unlike `!settled`, this is false for a normal update in flight. */
  get failed(): boolean {
    return this.failures > 0;
  }

  show(page: Page): void {
    this.pending = page;
    if (!this.busy && !this.leaving) this.work = this.flush();
  }

  /**
   * What the glasses show is no longer known (the app was reopened, the link came back,
   * another copy of the page drew on them): the next show() redraws everything, and until
   * the glasses have taken that, no page counts as confirmed.
   */
  invalidate(): void {
    this.forceFull = true;
    this.shown = undefined;
    this.keyed = undefined;
    this.doubt++;
  }

  /**
   * The link is known to be back: a failed page is sent again now, not after the pause
   * between retries. If a call is still out, the pause that would follow it is skipped.
   */
  retryNow(): void {
    if (this.wake) this.wake();
    else if (this.busy) this.hurry = true;
  }

  /** The glasses closed the app: nothing is sent until the next show(), which has to create the page again. */
  markClosed(): void {
    this.epoch++;
    this.started = false;
    this.shown = undefined;
    this.keyed = undefined;
    this.pending = undefined;
    this.resetRetry();
    // Ends a pause between retries now; with nothing pending the send loop then stops.
    this.wake?.();
  }

  /**
   * Asks the glasses to show their "exit this app?" prompt. False when they did not take
   * the request (refused, error, no answer): the app is then still up and has to go on.
   * The request goes through the queue like every other call, and after page work that is
   * in flight. A page that was only waiting is dropped: drawn after the request it would
   * land on top of the prompt.
   */
  async exitPrompt(): Promise<boolean> {
    this.leaving = true;
    this.pending = undefined;
    this.wake?.();
    try {
      await this.work;
      return (await bridgeCall(() => this.bridge.shutDownPageContainer(1))) !== false;
    } catch (error) {
      this.onError(`exit prompt failed: ${String(error)}`);
      return false;
    } finally {
      this.leaving = false;
      // A page shown while the request was out was only kept.
      if (this.pending && !this.busy) this.work = this.flush();
    }
  }

  private resetRetry(): void {
    this.hurry = false;
    this.failures = 0;
    this.recreateTried = false;
    this.retryMs = RETRY_MIN_MS;
  }

  /**
   * A call for the page as it was at `epoch`. Behind a stuck call it can wait in the queue
   * for up to 30 s. If the glasses closed the app in that time it must not go out any more:
   * a rebuild sent then could bring back a page the user has just left. The check sits in
   * the function the queue runs, because that is the last moment before the call is sent.
   */
  private send<T>(epoch: number, call: () => Promise<T>): Promise<T> {
    return bridgeCall(() => {
      if (epoch !== this.epoch) throw new Error('the glasses app was closed before the call went out');
      this.sent++;
      return call();
    });
  }

  /** Waits between retries; markClosed() cuts the wait short. */
  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.wake = undefined;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wake = done;
    });
  }

  private async flush(): Promise<void> {
    this.busy = true;
    try {
      while (this.pending && !this.leaving) {
        const page = this.pending;
        this.pending = undefined;
        const epoch = this.epoch;
        try {
          await this.render(page, epoch);
          if (epoch === this.epoch) this.resetRetry();
        } catch (error) {
          // Closed while the call was out or still waiting its turn: the outcome no longer
          // matters and nothing is retried.
          if (epoch !== this.epoch) continue;
          this.shown = undefined;
          this.keyed = undefined;
          this.failures++;
          this.onError(`render failed: ${String(error)}`);
          // The exit prompt is being asked for: its answer decides what is drawn next.
          if (this.leaving) continue;
          // Retry here, in the loop, so it is always the newest page that goes out: a page
          // shown during the pause replaces this one, and markClosed() clears it.
          this.pending ??= page;
          const wait = this.retryMs;
          this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS);
          if (this.hurry) this.hurry = false;
          else await this.pause(wait);
        }
      }
    } finally {
      this.busy = false;
    }
  }

  private async render(page: Page, epoch: number): Promise<void> {
    const doubt = this.doubt;
    if (this.started && this.shown && !this.forceFull && sameLayout(this.shown, page)) {
      const previous = this.shown;
      let ok = true;
      const changed = (i: number): boolean => {
        const box = page.boxes[i];
        const old = previous.boxes[i];
        return box.type === 'text' && old.type === 'text' && (box.content !== old.content || box.color !== old.color);
      };
      // The box that takes the touches (the step's text) goes first, then the status line,
      // then the others in their order. The updates arrive one call apart: this way the text
      // the wearer acts on is never older than the step number above it, and a tap can be
      // taken as soon as those two are up (see `acting`).
      const rank = (box: Box): number => (box.capture ? 0 : box.name === 'status' ? 1 : 2);
      const order = page.boxes.map((_, i) => i).filter(changed).sort((a, b) => rank(page.boxes[a]) - rank(page.boxes[b]));
      /** How many of the updates still to go change the text or the status line. */
      let keyLeft = order.filter((i) => rank(page.boxes[i]) < 2).length;
      // Two steps in a row can read the same ("Wash with PBS." three times). Then the step number
      // is the only thing that tells the wearer the tap was taken, so the tap waits for it too.
      // (Not for the bottom line: a countdown elsewhere changes it every second.)
      const numberOnly = keyLeft === 0 && order.some((i) => page.boxes[i].name === 'count');
      if (numberOnly) keyLeft = 1;
      const counts = numberOnly ? (box: Box): boolean => box.name === 'count' : (box: Box): boolean => rank(box) < 2;
      // After an invalidate() these updates prove nothing; the forced redraw follows.
      const key = (): void => {
        if (keyLeft === 0 && doubt === this.doubt) this.keyed = page;
      };
      key();
      for (const i of order) {
        const box = page.boxes[i] as TextBox;
        // Offset 0 and length 0 replace the whole text in place, without the flicker of a rebuild.
        ok = await this.send(epoch, () => this.bridge.textContainerUpgrade({
          containerID: i + 1,
          containerName: box.name,
          contentOffset: 0,
          contentLength: 0,
          content: box.content,
          textColor: box.color,
        } as never));
        if (epoch !== this.epoch) return;
        if (!ok) break;
        if (counts(box)) keyLeft--;
        key();
      }
      if (ok) {
        if (doubt === this.doubt) this.shown = page;
        return;
      }
      // A refused update: what the glasses show is not known until the redraw below is taken.
      this.keyed = undefined;
    }
    await this.full(page, epoch);
  }

  private async full(page: Page, epoch: number): Promise<void> {
    // Cleared before the calls go out, so an invalidate() that arrives while they are
    // in flight still forces the redraw after this one.
    this.forceFull = false;
    const doubt = this.doubt;
    const container = toContainer(page) as never;
    const create = async () =>
      (await this.send(epoch, () => this.bridge.createStartUpPageContainer(container))) === StartUpPageCreateResult.success;
    const rebuild = () => this.send(epoch, () => this.bridge.rebuildPageContainer(container));
    let ok: boolean;
    if (!this.started) {
      // The startup page can be created only once per launch. If creating is refused the page
      // may already exist (the phone page was reloaded mid-session), so try a rebuild.
      ok = (await create()) || (epoch === this.epoch && (await rebuild()));
    } else {
      ok = await rebuild();
      // After the first create every change is a rebuild. Only when rebuilds keep being refused
      // is the page assumed gone (closed without a close event) and created again, once.
      if (!ok && epoch === this.epoch && this.failures + 1 >= RECREATE_AFTER && !this.recreateTried) {
        this.recreateTried = true;
        ok = await create();
      }
    }
    if (epoch !== this.epoch) return;
    if (!ok) throw new Error('the glasses rejected the page');
    this.started = true;
    if (doubt === this.doubt) {
      this.shown = page;
      this.keyed = page;
    }
  }
}
