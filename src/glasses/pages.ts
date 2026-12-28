import type { Protocol, Step } from '../core/types';
import { glassesText, LINE_H, paginate, SCREEN_W } from './text';

/** Layout constants shared by the page builder and the state machine (which needs page counts). */
export const PAD = 4;
export const HEAD_H = LINE_H + PAD * 2;
export const BODY_LINES = 6;
/** The materials screen has no status line, so its body is one line taller. */
export const MATERIAL_LINES = 7;
export const BODY_Y = HEAD_H + 2;
export const BODY_H = BODY_LINES * LINE_H + PAD * 2;
export const FOOT_Y = BODY_Y + BODY_H + 2;
export const FOOT_H = 2 * LINE_H + PAD * 2;
export const INNER_W = SCREEN_W - PAD * 2;

const cache = new WeakMap<object, string[]>();

/** The body of a step, split into screens. */
export function stepPages(step: Step): string[] {
  const hit = cache.get(step);
  if (hit) return hit;
  const paragraphs = [
    glassesText(step.text),
    ...step.warnings.map((w) => glassesText(`▲ ${w}`)),
    ...step.notes.map((n) => glassesText(`· ${n}`)),
  ];
  const pages = paginate(paragraphs, INNER_W, BODY_LINES);
  cache.set(step, pages);
  return pages;
}

/** The materials list, split into screens. */
export function materialPages(protocol: Protocol): string[] {
  const hit = cache.get(protocol);
  if (hit) return hit;
  const lines = protocol.materials.length
    ? protocol.materials.map((m) => glassesText(`• ${m}`))
    : ['No materials listed.'];
  const pages = paginate(lines, INNER_W, MATERIAL_LINES);
  cache.set(protocol, pages);
  return pages;
}
