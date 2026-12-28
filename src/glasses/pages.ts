import { fillStep } from '../core/parse';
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
export const INNER_W = SCREEN_W - PAD * 2;

const stepCache = new Map<string, string[]>();
const materialCache = new WeakMap<object, string[]>();

/** The body of a step, split into screens, with any filled-in values in place. */
export function stepPages(step: Step, values?: readonly string[]): string[] {
  const filled = fillStep(step, values);
  const paragraphs = [
    glassesText(filled.text),
    ...filled.body.map((line) => glassesText(line)),
    ...filled.warnings.map((w) => glassesText(`▲ ${w}`)),
    ...filled.notes.map((n) => glassesText(`· ${n}`)),
  ];
  const key = paragraphs.join('\n\u0000');
  const hit = stepCache.get(key);
  if (hit) return hit;
  const pages = paginate(paragraphs, INNER_W, BODY_LINES);
  if (stepCache.size > 500) stepCache.clear();
  stepCache.set(key, pages);
  return pages;
}

/** The materials list, split into screens. */
export function materialPages(protocol: Protocol): string[] {
  const hit = materialCache.get(protocol);
  if (hit) return hit;
  const lines = protocol.materials.length
    ? protocol.materials.map((m) => glassesText(`• ${m}`))
    : ['No materials listed.'];
  const pages = paginate(lines, INNER_W, MATERIAL_LINES);
  materialCache.set(protocol, pages);
  return pages;
}
