import {
  StartUpPageCreateResult,
  type EvenAppBridge,
} from '@evenrealities/even_hub_sdk';
import type { Box, Page } from './layout';
import { PAD } from './pages';
import { bridgeCall } from './queue';

const sameGeometry = (a: Box, b: Box) =>
  a.type === b.type && a.name === b.name && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/** True when `next` can be reached from `prev` by only changing text contents. */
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

/**
 * Pushes pages to the glasses. Calls are serialized and coalesced (only the newest
 * pending page is sent), and a page that differs from the last one only in text is
 * sent as in-place text updates, which avoids the flicker of a full rebuild.
 */
export class GlassesDisplay {
  private shown: Page | undefined;
  private pending: Page | undefined;
  private busy = false;
  private started = false;

  constructor(private readonly bridge: EvenAppBridge, private readonly onError: (message: string) => void = () => {}) {}

  show(page: Page): void {
    this.pending = page;
    if (!this.busy) void this.flush();
  }

  /** Forces the next show() to redraw everything (e.g. after the glasses app was reopened). */
  invalidate(): void {
    this.shown = undefined;
  }

  /** The glasses closed the app; the next show() has to create the page again. */
  markClosed(): void {
    this.started = false;
    this.shown = undefined;
  }

  /** Asks the glasses to show their "exit this app?" prompt. */
  async exitPrompt(): Promise<void> {
    try {
      await bridgeCall(() => this.bridge.shutDownPageContainer(1));
    } catch (error) {
      this.onError(`exit prompt failed: ${String(error)}`);
    }
  }

  private async flush(): Promise<void> {
    this.busy = true;
    try {
      while (this.pending) {
        const page = this.pending;
        this.pending = undefined;
        try {
          await this.render(page);
        } catch (error) {
          this.shown = undefined;
          this.onError(`render failed: ${String(error)}`);
        }
      }
    } finally {
      this.busy = false;
    }
  }

  private async render(page: Page): Promise<void> {
    if (this.started && this.shown && sameLayout(this.shown, page)) {
      const previous = this.shown;
      let ok = true;
      for (let i = 0; i < page.boxes.length && ok; i++) {
        const box = page.boxes[i];
        const old = previous.boxes[i];
        if (box.type !== 'text' || old.type !== 'text') continue;
        if (box.content === old.content && box.color === old.color) continue;
        // Offset 0 and length 0 replace the whole text in place, without the flicker of a rebuild.
        ok = await bridgeCall(() => this.bridge.textContainerUpgrade({
          containerID: i + 1,
          containerName: box.name,
          contentOffset: 0,
          contentLength: 0,
          content: box.content,
          textColor: box.color,
        } as never));
      }
      if (ok) {
        this.shown = page;
        return;
      }
    }
    await this.full(page);
  }

  private async full(page: Page): Promise<void> {
    const container = toContainer(page) as never;
    const create = async () =>
      (await bridgeCall(() => this.bridge.createStartUpPageContainer(container))) === StartUpPageCreateResult.success;
    const rebuild = () => bridgeCall(() => this.bridge.rebuildPageContainer(container));
    // The startup page can be created only once per launch; after that every change is a rebuild.
    // Whichever is expected first, fall back to the other (e.g. the page was reloaded mid-session).
    const ok = this.started ? (await rebuild()) || (await create()) : (await create()) || (await rebuild());
    if (ok) {
      this.started = true;
      this.shown = page;
    } else {
      this.shown = undefined;
      this.onError('the glasses rejected the page');
    }
  }
}
