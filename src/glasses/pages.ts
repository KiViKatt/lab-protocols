import { BLANK, ingredientText } from '../core/parse';
import type { Protocol, Step } from '../core/types';
import { glassesText, LINE_H, paginate, SCREEN_W } from './text';

/** Layout constants shared by the page builder and the state machine (which needs page counts). */
export const PAD = 4;
export const HEAD_H = LINE_H + PAD * 2;
export const BODY_LINES = 6;
/** The materials screen has no status line, so its body is one line taller. */
export const MATERIAL_LINES = 7;
export const BODY_Y = HEAD_H + 2;
/** A few pixels more than six lines need, so a body that fits exactly never gets a scrollbar on the glasses. */
export const BODY_SLACK = 4;
export const BODY_H = BODY_LINES * LINE_H + PAD * 2 + BODY_SLACK;
export const INNER_W = SCREEN_W - PAD * 2;

const stepCache = new Map<string, string[]>();
const materialCache = new Map<string, string[]>();

/**
 * The body of a step, split into screens. Pass the step as it should read (batch scale
 * applied, fill-in values in place): see viewStep() in core/app.ts.
 */
export function stepPages(step: Step): string[] {
  const paragraphs = [
    glassesText(step.text),
    ...step.body.map((line) => glassesText(line)),
    ...step.warnings.map((w) => glassesText(`▲ ${w}`)),
    ...step.notes.map((n) => glassesText(`· ${n}`)),
  ];
  const key = paragraphs.join('\n\u0000');
  const hit = stepCache.get(key);
  if (hit) return hit;
  const pages = paginate(paragraphs, INNER_W, BODY_LINES);
  if (stepCache.size > 500) stepCache.clear();
  stepCache.set(key, pages);
  return pages;
}

/**
 * An ingredient's name with its fill-in blanks replaced by the values typed for them; a blank
 * without a value stays as written. `step` is the ingredient's own step: it knows which of
 * the protocol's blanks are its own. The amount is not part of the name, so a row that shows
 * the amount in a column of its own does not repeat it.
 */
export function ingredientName(step: Step, values: readonly string[] | undefined): string {
  const name = step.ingredient?.name ?? step.text;
  let index = step.blankStart;
  const end = step.blankStart + step.blankCount;
  return name.replace(BLANK, (blank) => {
    if (index >= end) return blank;
    const value = values?.[index++]?.trim();
    return value ? value : blank;
  });
}

/** The values each protocol's list was last built with, for callers that only ask how many pages it has. */
const listedWith = new WeakMap<Protocol, readonly string[]>();

/**
 * A recipe's ingredients at a batch scale, with the fill-in values in their names, then the
 * materials list, split into screens.
 *
 * Called without `values`, it answers for the list as it was last built for this protocol:
 * the state machine asks for the page count that way, and a count taken from the unfilled
 * list could stop a swipe short of the last page when a value makes the list longer.
 */
export function materialPages(protocol: Protocol, scale = 1, values?: readonly string[]): string[] {
  if (values) listedWith.set(protocol, values);
  const used = values ?? listedWith.get(protocol);
  // Each ingredient has a step of its own, in the same order (written steps may come between them).
  const steps = protocol.steps.filter((step) => step.ingredient);
  const names = protocol.ingredients.map((ingredient, i) => {
    const step = steps[i];
    return step && step.blankCount && step.ingredient!.name === ingredient.name ? ingredientName(step, used) : ingredient.name;
  });
  const key = [protocol.id, protocol.updatedAt, scale, protocol.materials.length, protocol.ingredients.length, ...names].join('\u0000');
  const hit = materialCache.get(key);
  if (hit) return hit;
  const lines = [
    ...protocol.ingredients.map((ingredient, i) => glassesText(`• ${ingredientText({ ...ingredient, name: names[i] }, scale)}`)),
    ...protocol.materials.map((m) => glassesText(`• ${m}`)),
  ];
  const pages = paginate(lines.length ? lines : ['Nothing listed.'], INNER_W, MATERIAL_LINES);
  if (materialCache.size > 200) materialCache.clear();
  materialCache.set(key, pages);
  return pages;
}
