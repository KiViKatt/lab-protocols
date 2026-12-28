import { getTextWidth } from '@evenrealities/pretext';
import type { Gesture } from '../core/types';
import type { Page } from '../glasses/layout';
import { PAD } from '../glasses/pages';
import { LINE_H, SCREEN_H, SCREEN_W } from '../glasses/text';
import { h } from './dom';

const ITEM_H = 40;
const OPACITY = [0, 0.4, 0.62, 0.82, 1];
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

/** Picks a font size whose average glyph width matches the glasses font, so wrapping lands in about the same places. */
function calibratedFontSize(): number {
  const sample = 'Incubate sections in primary antibody for 2 h at 4 °C, then wash 3 × 10 min';
  try {
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return 19;
    ctx.font = `20px ${FONT}`;
    const width = ctx.measureText(sample).width;
    if (!width) return 19;
    return Math.min(22, Math.max(15, (20 * getTextWidth(sample)) / width));
  } catch {
    return 19;
  }
}

/**
 * An on-phone mirror of the glasses display that can also be operated: the buttons send the
 * same gestures the temple touchpad does. In a plain browser it is the whole "device".
 */
export class Preview {
  readonly element: HTMLElement;
  private readonly screen: HTMLElement;
  private page: Page | undefined;
  private signature = '';
  private listKey = '';
  private cursor = 0;

  constructor(private readonly onGesture: (gesture: Gesture) => void, controlsOpen = true) {
    this.screen = h('div', { class: 'glass-screen', role: 'group', 'aria-label': 'What the glasses show' });
    this.screen.style.fontSize = `${calibratedFontSize()}px`;
    const frame = h('div', { class: 'glass-frame' }, this.screen);
    const button = (label: string, title: string, gesture: Gesture['type'], extra = '') =>
      h('button', { class: `pad-btn ${extra}`, type: 'button', title, 'aria-label': title, 'data-gesture': gesture, onClick: () => this.press(gesture) }, label);
    const controls = h('div', { class: 'pad' },
      button('▲', 'Swipe up', 'up'),
      button('Tap', 'Tap', 'tap', 'pad-main'),
      button('▼', 'Swipe down', 'down'),
      button('Double-tap', 'Double-tap', 'double'),
    );
    const drawer = h('details', { class: 'pad-drawer', open: controlsOpen },
      h('summary', {}, 'Control from the phone'),
      controls,
    );
    this.element = h('div', { class: 'glass' }, frame, drawer);

    const fit = () => {
      const scale = frame.clientWidth / SCREEN_W;
      this.screen.style.transform = `scale(${scale})`;
      frame.style.height = `${SCREEN_H * scale}px`;
    };
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fit).observe(frame);
    requestAnimationFrame(fit);
  }

  hasList(): boolean {
    return !!this.page?.boxes.some((box) => box.type === 'list');
  }

  show(page: Page): void {
    const signature = JSON.stringify(page.boxes);
    if (signature === this.signature) return;
    this.signature = signature;
    this.page = page;
    const list = page.boxes.find((box) => box.type === 'list');
    const listKey = list && list.type === 'list' ? JSON.stringify(list.items) : '';
    if (listKey !== this.listKey) {
      // The firmware puts the highlight back on the first row whenever a list is rebuilt.
      this.listKey = listKey;
      this.cursor = 0;
    }
    this.draw();
  }

  private press(type: Gesture['type']): void {
    const list = this.page?.boxes.find((box) => box.type === 'list');
    if (list && list.type === 'list') {
      // On a list the glasses move the highlight themselves; mirror that here.
      if (type === 'up' || type === 'down') {
        const next = this.cursor + (type === 'down' ? 1 : -1);
        this.cursor = Math.min(Math.max(next, 0), list.items.length - 1);
        this.draw();
        return;
      }
      if (type === 'tap') {
        this.onGesture({ type: 'select', index: this.cursor });
        return;
      }
    }
    if (type === 'tap' || type === 'double' || type === 'up' || type === 'down') this.onGesture({ type });
  }

  private draw(): void {
    const page = this.page;
    if (!page) return;
    const nodes: HTMLElement[] = [];
    for (const box of page.boxes) {
      const style = `left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px;padding:${PAD}px;line-height:${LINE_H}px;`;
      if (box.type === 'text') {
        const el = h('div', { class: 'glass-text', style: `${style}opacity:${OPACITY[box.color] ?? 1};` });
        el.textContent = box.content;
        nodes.push(el);
        continue;
      }
      const visible = Math.max(1, Math.floor((box.h - PAD * 2) / ITEM_H));
      const first = Math.min(Math.max(0, this.cursor - visible + 1), Math.max(0, box.items.length - visible));
      const rows = box.items.slice(first, first + visible).map((item, offset) => {
        const index = first + offset;
        const row = h('button', {
          class: `glass-item${index === this.cursor ? ' is-cursor' : ''}`,
          type: 'button',
          style: `height:${ITEM_H}px;line-height:${ITEM_H - 4}px;`,
          onClick: () => {
            this.cursor = index;
            this.onGesture({ type: 'select', index });
          },
        });
        row.textContent = item;
        return row;
      });
      nodes.push(h('div', { class: 'glass-list', style }, ...rows));
    }
    this.screen.replaceChildren(...nodes);
  }
}
