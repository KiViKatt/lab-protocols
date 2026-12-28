import { detectTimer, parseCountTag, parseTimerTag } from './duration';
import { formatQuantity, isScalable, parseQuantity, scaleQuantity, scaleText } from './quantity';
import type { Ingredient, Protocol, Step } from './types';

const MATERIAL_HEADING = /^(?:materials?|reagents?|equipment|supplies|solutions?|you(?:'ll| will)? need|what you need|buffers?)\b(.*)$/i;
const INGREDIENT_HEADING = /^(?:ingredients?|components?)\b(.*)$/i;
/** The only words a list heading without a colon may add: "Materials and reagents", "Reagents needed". */
const HEADING_EXTRA = /^(?:needed|required|list|materials?|reagents?|equipment|supplies|solutions?|buffers?|consumables|tools|media|ingredients?|components?)$/i;
const HEADING_JOINER = /^(?:and|or|&|\+)$/i;
/** A heading's qualifier: "Materials for 6 wells", "Components per reaction". Groups: the words before it, the tail. */
const HEADING_TAIL = /^(.*?)(?:^|\s)(?:for|per)\s+(\S.*)$/i;
/** What may close a heading without being part of it: "Materials.", "Reagents -". */
const HEADING_END = /[\s.\-\u2013\u2014]+$/;
/** A tail longer than this is a sentence ("Reagents for day 2 are thawed overnight"), not a heading. */
const HEADING_TAIL_WORDS = 4;
/**
 * Heading words that also name a part of the work: "## Solutions for day 0" and "## Buffers
 * (day 1)" hold the steps that make them, so these take no qualifier without a colon.
 */
const WORK_HEADING = /^(?:solutions?|buffers?)\b/i;
const MAKES = /^(?:makes|yields?|final volume|batch)\s*:\s*(\S.*)$/i;
const STEP_MARKER = /^(?:\d+[.)]|[-*•]|\[[ xX]?\])\s+/;
/** "08.1  TITLE": a numbered card. Two spaces (or a tab) after the code keep "2.5 mL of buffer" a plain line. */
const CARD = /^(\d{1,2}\.\d{1,2})(?:\s{2,}|\t)(\S.*)$/;
/** "08 Day 0 checks": a group heading in grouped card notes, directly followed by "01  TITLE" cards. */
const GROUP = /^(\d{2}) (\S.*)$/;
const GROUP_CARD = /^(\d{2})(?:\s{2,}|\t)(\S.*)$/;
/** A fill-in blank: three or more underscores. */
export const BLANK = /_{3,}/g;

/**
 * Whether a line (or the text of a "##" heading) opens a materials or ingredient list.
 * Everything under such a heading stops being a step, so a line that merely starts with one
 * of the words must not count: "Buffer rinse for 5 min" and "## Solutions for day 0" are a
 * step and a section. A heading is the word(s) alone, with at most two more heading words
 * ("Reagents, buffers and equipment", "Materials needed"), or any line that starts with the
 * word and ends in its only colon ("Solutions for day 0:").
 *
 * Without a colon a heading may still say what the list is for, or else the list under it
 * would become steps to tap through: a parenthetical ("Materials (per plate)"), a short
 * "for ..." or "per ..." tail ("Ingredients for 500 mL"), a closing full stop or dash.
 * A line with a duration in it is something to do ("Buffer for 5 min"), never a heading.
 */
function isListHeading(pattern: RegExp, text: string): boolean {
  const match = pattern.exec(text);
  if (!match) return false;
  const rest = match[1].trim();
  if (rest.includes(':')) return rest.indexOf(':') === rest.length - 1;
  if (detectTimer(rest)) return false;
  const closed = rest.replace(HEADING_END, '');
  const bare = closed.replace(/\s*\([^)]*\)$/, '').replace(HEADING_END, '');
  const tail = HEADING_TAIL.exec(bare);
  const qualified = tail !== null || bare !== closed;
  if (qualified && WORK_HEADING.test(text)) return false;
  if (tail && tail[2].split(/\s+/).length > HEADING_TAIL_WORDS) return false;
  const extra = (tail ? tail[1] : bare).split(/[\s/,]+/).filter((word) => word && !HEADING_JOINER.test(word));
  return extra.length <= 2 && extra.every((word) => HEADING_EXTRA.test(word));
}

/** A card's code: "08.2" is card 2 of group "08". */
interface CardCode {
  group: string;
  number: number;
}

/**
 * Reads a line as a card title: "08.2  TITLE", or "02  TITLE" under the group line "08 ...".
 * `label` is the code as the card shows it.
 */
function readCardLine(line: string, group: string | undefined): { code: CardCode; label: string; text: string } | undefined {
  const dotted = CARD.exec(line);
  if (dotted) {
    const [cardGroup, number] = dotted[1].split('.');
    return { code: { group: cardGroup, number: Number(number) }, label: dotted[1], text: dotted[2] };
  }
  const grouped = group === undefined ? null : GROUP_CARD.exec(line);
  if (group === undefined || !grouped) return undefined;
  const number = Number(grouped[1]);
  return { code: { group, number }, label: `${group}.${number}`, text: grouped[2] };
}

/**
 * Whether a card line continues the sequence after `current`: same group as written, number
 * plus one. Inside a card this is what tells the next card ("08.2  COUNT" after 08.1) from a
 * column-aligned amount ("80.0  g NaCl", "24  wells at 37 C"), which is never the next code.
 */
function followsCard(next: CardCode, current: CardCode): boolean {
  return next.group === current.group && next.number === current.number + 1;
}

/** The first line with text at or after `from`; '' when there is none. */
function nextTextLine(lines: string[], from: number): string {
  for (let i = from; i < lines.length; i++) {
    if (lines[i].trim()) return lines[i];
  }
  return '';
}

export interface ParsedProtocol {
  title: string;
  materials: string[];
  ingredients: Ingredient[];
  makes?: Protocol['makes'];
  steps: Step[];
}

/** Section name given to the steps generated from a recipe's ingredient list. */
export const INGREDIENT_SECTION = 'Ingredients';

/**
 * Parses protocol text. Two step styles can be mixed:
 *
 * One line per step:
 *
 *   # Title
 *   Materials:
 *   - PBS
 *
 *   ## Section name
 *   1. Step text [10m]
 *      ! warning line
 *      > note line (or any indented line)
 *
 * A materials list starts at a "Materials:" line (or the word alone; see isListHeading) and
 * runs to the next heading, numbered step or "Steps:" line; blank lines do not end it.
 *
 * Note cards, as written for the glasses' own notes (a code, two spaces, a title,
 * then the card's lines, then a blank line):
 *
 *   15.2  DIGEST / 30 MIN
 *   Move cortex into enzyme.
 *   Incubate at 37 C for 30 min.
 *
 * Grouped cards ("15 Digest 30 min" on one line, then "02  DIGEST / 30 MIN" cards)
 * are read the same way; the group becomes the section and the code becomes 15.2.
 * A card ends at a blank line or a heading. Without a blank line it also ends at the card
 * with the next code in sequence (15.3 after 15.2) and at a group line that is followed by
 * its card 01. Every other line belongs to the card, whatever it looks like: an amount
 * ("80.0  g NaCl"), or a numbered line, which starts a step only after a blank line.
 *
 * Tags in square brackets, on a step or card title:
 *   [10m] [1h30m] [45s]   timer          [5m x3]   timer repeated three times
 *   [2-3m]                range timer    [x5]      tally: tap once per repetition
 *   [stop]                stop point     [-]       no timer, even if the text mentions a time
 * A tag stands on its own and writes h, m and s in lowercase, so "[3H]thymidine", "[1 M] NaCl"
 * and "[10X] buffer" stay text; [stop] and [hold] count even when they touch a word, because
 * they cannot be notation. Without a tag, the first duration in the text ("for 10 min",
 * "3 × 5 min", "1 h 30 min", "2-3 min") becomes the timer, and a step whose text starts with
 * STOP becomes a stop point. "____" marks a value to fill in before the run.
 *
 * A recipe is a protocol with a batch size and an ingredient list. Each ingredient becomes
 * a step of its own (tap = added), followed by the written steps:
 *
 *   # Working DS
 *   Makes: 500 mL
 *   Ingredients:
 *   - 25 mL stock A
 *   - 3.0 g D-glucose | 33 mM          (the part after "|" is a note column)
 *   1. Bring to {500 mL} with water.   (amounts in braces scale with the batch)
 *
 * Steps written above the "Ingredients:" line are done before the ingredients. That is the
 * place for a check that has to pass before anything is added ("1. STOP: confirm the lot"),
 * because a stop point that follows the list is reached with every ingredient already ticked.
 */
export function parseProtocol(source: string): ParsedProtocol {
  const lines = source.replace(/\r\n?/g, '\n').split('\n').map((raw) => raw.replace(/\t/g, '    ').replace(/\s+$/, ''));
  let title = '';
  const materials: string[] = [];
  const ingredients: Ingredient[] = [];
  let makes: Protocol['makes'];
  const drafts: Draft[] = [];
  /** How many written steps stood above the first ingredient: those are done before the ingredients. */
  let stepsAboveList = 0;
  let section: string | undefined;
  let mode: 'steps' | 'materials' | 'ingredients' = 'steps';
  let group: string | undefined;
  /** The card whose body lines are being collected, until the next blank line. */
  let card: Draft | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      card = undefined;
      continue;
    }
    const indented = /^\s{2,}/.test(line);

    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      card = undefined;
      const text = heading[2].trim();
      if (heading[1].length === 1 && !title) {
        title = text;
      } else if (isListHeading(INGREDIENT_HEADING, text)) {
        mode = 'ingredients';
      } else if (isListHeading(MATERIAL_HEADING, text)) {
        mode = 'materials';
      } else {
        mode = 'steps';
        section = text;
        group = undefined;
      }
      continue;
    }

    // Inside a card a line is the card's own until the blank line that ends it: columns
    // aligned with two spaces ("80.0  g NaCl", "24  wells at 37 C") are not new cards. Only
    // what continues the sequence is let through, because cards written without blank lines
    // between them would otherwise merge and lose their check-offs, stop points and timers.
    if (!indented) {
      const cardLine = readCardLine(line, group);
      if (cardLine && (!card?.code || followsCard(cardLine.code, card.code))) {
        mode = 'steps';
        card = { head: `${cardLine.label} ${cardLine.text.trim()}`, body: [], warnings: [], notes: [], section, isCard: true, code: cardLine.code };
        drafts.push(card);
        continue;
      }
      const groupMatch = GROUP.exec(line);
      // Blank lines between the group line and its first card are fine. Inside a card that
      // first card must be number 01, so that "24 wells per plate" stays a line of the card.
      const firstCard = groupMatch ? GROUP_CARD.exec(nextTextLine(lines, i + 1)) : null;
      if (groupMatch && firstCard && (!card || Number(firstCard[1]) === 1)) {
        mode = 'steps';
        card = undefined;
        group = groupMatch[1];
        section = `${groupMatch[1]} ${groupMatch[2].trim()}`;
        continue;
      }
    }

    if (card) {
      if (trimmed.startsWith('!')) card.warnings.push(trimmed.replace(/^!+\s*/, ''));
      else if (trimmed.startsWith('>')) card.notes.push(trimmed.replace(/^>+\s*/, ''));
      else card.body.push(trimmed);
      continue;
    }

    if (!indented && isListHeading(INGREDIENT_HEADING, trimmed)) {
      mode = 'ingredients';
      continue;
    }
    if (!indented && isListHeading(MATERIAL_HEADING, trimmed)) {
      mode = 'materials';
      continue;
    }
    // The batch size belongs to the recipe's header. Once the steps have begun, a line such
    // as "Yield: 2 mg" is something the author wants to read at that step.
    const batch = !indented && !makes && drafts.length === 0 ? MAKES.exec(trimmed) : null;
    if (batch) {
      const text = batch[1].trim();
      const amount = parseQuantity(text);
      makes = amount && amount.rest === '' ? { text, amount: amount.quantity } : { text };
      continue;
    }
    if (!indented && /^(steps?|procedure|method|protocol):?$/i.test(trimmed)) {
      mode = 'steps';
      continue;
    }

    // A protocol pasted without "# Title" takes its first line as the title. Only the first:
    // a later warning, note, material or unmarked step must stay where the author put it.
    // Indentation does not matter here: text pasted with a uniform indent has an indented
    // first line, and an indented note cannot come first, because it needs a step above it.
    const opening = mode === 'steps' && drafts.length === 0 && materials.length === 0 && ingredients.length === 0;
    if (!title && opening && !STEP_MARKER.test(trimmed) && !/^[!>]/.test(trimmed)) {
      title = trimmed;
      continue;
    }

    if (mode === 'materials' || mode === 'ingredients') {
      // A numbered line ends the block; bullets and plain lines belong to it.
      if (/^\d+[.)]\s+/.test(trimmed)) {
        mode = 'steps';
      } else if (mode === 'materials') {
        materials.push(trimmed.replace(STEP_MARKER, ''));
        continue;
      } else {
        if (ingredients.length === 0) stepsAboveList = drafts.length;
        ingredients.push(parseIngredient(trimmed.replace(STEP_MARKER, '')));
        continue;
      }
    }

    const last = drafts[drafts.length - 1];
    if (last && trimmed.startsWith('!')) {
      last.warnings.push(trimmed.replace(/^!+\s*/, ''));
      continue;
    }
    if (last && trimmed.startsWith('>')) {
      last.notes.push(trimmed.replace(/^>+\s*/, ''));
      continue;
    }
    if (last && indented && !STEP_MARKER.test(trimmed)) {
      last.notes.push(trimmed);
      continue;
    }

    drafts.push({ head: trimmed.replace(STEP_MARKER, ''), body: [], warnings: [], notes: [], section, isCard: false });
  }

  // Blanks are numbered in the order the steps are done, so each step is finished in that order.
  let blank = 0;
  const steps: Step[] = [];
  const add = (step: Step) => {
    blank += step.blankCount;
    steps.push(step);
  };
  for (const draft of drafts.slice(0, stepsAboveList)) add(finishStep(draft, blank));
  // All ingredients stay together, also when a recipe has a second list further down: the
  // glasses show them as one table.
  for (const ingredient of ingredients) add(ingredientStep(ingredient, blank));
  for (const draft of drafts.slice(stepsAboveList)) add(finishStep(draft, blank));
  const parsed: ParsedProtocol = { title: title || 'Untitled protocol', materials, ingredients, steps };
  if (makes) parsed.makes = makes;
  return parsed;
}

/** The step an ingredient is ticked off on; its text is the ingredient line at scale 1. */
function ingredientStep(ingredient: Ingredient, blankStart: number): Step {
  const text = ingredientText(ingredient, 1);
  return { text, body: [], warnings: [], notes: [], section: INGREDIENT_SECTION, ingredient, blankStart, blankCount: countBlanks([text]) };
}

/**
 * Whether a line that is an amount and nothing else is an ingredient amount: "24 coverslips",
 * "2 tablets", "500 mL". Left as a name it would show the same number at every batch scale,
 * under a header that says ×2. A bare number ("12") has no unit to say what it counts, and
 * "70%" or "37 °C" read the same at every scale, so those stay names, as written.
 */
function standsAlone(quantity: { unit: string }): boolean {
  return quantity.unit !== '' && isScalable(quantity.unit);
}

/**
 * "25 mL stock A | 5%" -> amount 25 mL, name "stock A", note "5%".
 * "24 coverslips" -> amount 24 coverslips and an empty name: the amount already says what it is.
 */
function parseIngredient(line: string): Ingredient {
  const bar = line.indexOf(' | ');
  const main = (bar >= 0 ? line.slice(0, bar) : line).trim();
  const note = bar >= 0 ? line.slice(bar + 3).trim() : '';
  const amount = parseQuantity(main);
  let ingredient: Ingredient = { name: main };
  if (amount && amount.rest) {
    ingredient = { name: amount.rest, amount: amount.quantity, amountText: main.slice(0, main.length - amount.rest.length).trim() };
  } else if (amount && standsAlone(amount.quantity)) {
    ingredient = { name: '', amount: amount.quantity, amountText: main };
  }
  if (note) ingredient.note = note;
  return ingredient;
}

/** An ingredient's amount at a batch scale, in the author's own digits when unscaled. */
export function ingredientAmount(ingredient: Ingredient, scale: number): string {
  if (!ingredient.amount) return '';
  if (scale === 1) return formatQuantity(ingredient.amount, ingredient.amountText);
  return formatQuantity(scaleQuantity(ingredient.amount, scale));
}

/** The ingredient as one line: "24 mL PDL working solution"; "48 coverslips" when the amount is all there is. */
export function ingredientText(ingredient: Ingredient, scale: number): string {
  return [ingredientAmount(ingredient, scale), ingredient.name].filter(Boolean).join(' ');
}

/** A recipe's batch size at a scale ("500 mL" at 0.5 -> "250 mL"); the written text when it is not a plain amount. */
export function makesText(protocol: Pick<Protocol, 'makes'>, scale: number): string {
  const makes = protocol.makes;
  if (!makes) return '';
  if (!makes.amount) return makes.text;
  return scale === 1 ? formatQuantity(makes.amount, makes.text) : formatQuantity(scaleQuantity(makes.amount, scale));
}

interface Draft {
  head: string;
  body: string[];
  warnings: string[];
  notes: string[];
  section: string | undefined;
  isCard: boolean;
  /** A card's own code, to recognise the card that follows it. */
  code?: CardCode;
}

function countBlanks(lines: string[]): number {
  return lines.reduce((n, line) => n + (line.match(BLANK)?.length ?? 0), 0);
}

/** What may come straight before a tag: white space, an opening parenthesis or another bracket ("[optional][5m]"). */
const BEFORE_TAG = /[\s(\]]/;
/** What may come straight after a tag: nothing, white space, punctuation or the next bracket. */
const AFTER_TAG = /^[\s.,;:!?)[]/;
const WORD_CHAR = /[\p{L}\d]/u;

function finishStep(draft: Draft, blankStart: number): Step {
  let timer: Step['timer'];
  let count: number | undefined;
  let hold = false;
  let timerTagged = false;
  /** Whether a tag was cut out of its own parentheses, which then stand empty: "Wash ([5m])". */
  let emptied = false;

  const cut = draft.head.replace(/\[([^\]]*)\]/g, (whole, inner: string, offset: number, head: string) => {
    const end = offset + whole.length;
    const wrapped = head[offset - 1] === '(' && head[end] === ')';
    const word = inner.trim().toLowerCase();
    // [stop] and [hold] count wherever they stand, whatever touches them: they cannot be lab
    // notation, and a lost stop point lets the run go past the place it was meant to wait.
    if (word === 'stop' || word === 'hold') {
      hold = true;
      emptied ||= wrapped;
      // Keeps the two words apart that the tag stood between: "Hold[stop]here".
      return offset > 0 && end < head.length && WORD_CHAR.test(head[offset - 1]) && WORD_CHAR.test(head[end]) ? ' ' : '';
    }
    // Any other tag stands alone. Brackets attached to a word are notation that belongs to
    // the text ("[3H]thymidine", "[35S]GTP") and must never be cut out of it.
    const startsAlone = offset === 0 || BEFORE_TAG.test(head[offset - 1]);
    const endsAlone = end === head.length || AFTER_TAG.test(head[end]);
    if (!startsAlone || !endsAlone) return whole;
    const tally = parseCountTag(inner);
    if (tally !== undefined && count === undefined) {
      count = tally;
    } else {
      const parsed = timerTagged ? undefined : parseTimerTag(inner);
      if (parsed === undefined) return whole; // not a tag, e.g. "[optional]", or a second timer
      timerTagged = true;
      timer = parsed ?? undefined;
    }
    emptied ||= wrapped;
    return '';
  });
  const text = (emptied ? cut.replace(/\s*\(\)/g, '') : cut).replace(/\s{2,}/g, ' ').trim();

  if (!timerTagged && count === undefined) {
    // A card's time is usually in its lines ("Incubate at 37 C for 30 min."), not its title.
    for (const candidate of draft.isCard ? [text, ...draft.body] : [text]) {
      timer = detectTimer(candidate);
      if (timer) break;
    }
  }
  if (count !== undefined) timer = undefined;
  if (/^(?:\d{1,2}\.\d{1,2}\s+)?STOP\b/.test(text)) hold = true;

  const step: Step = {
    text,
    body: draft.body,
    warnings: draft.warnings,
    notes: draft.notes,
    blankStart,
    blankCount: countBlanks([text, ...draft.body, ...draft.warnings, ...draft.notes]),
  };
  if (timer) step.timer = timer;
  if (count !== undefined) step.count = count;
  if (hold) step.hold = true;
  if (draft.section) step.section = draft.section;
  // Only a real card carries a code: "12.5 mL of buffer" as a step also starts with digits and a dot.
  const code = draft.isCard ? /^(\d{1,2}\.\d{1,2})\s/.exec(text) : null;
  if (code) step.code = code[1];
  return step;
}

/** The step's lines in display order, as [kind, text] pairs. Blanks are numbered in this order. */
export function stepLines(step: Step): { kind: 'text' | 'body' | 'warning' | 'note'; text: string }[] {
  return [
    { kind: 'text' as const, text: step.text },
    ...step.body.map((text) => ({ kind: 'body' as const, text })),
    ...step.warnings.map((text) => ({ kind: 'warning' as const, text })),
    ...step.notes.map((text) => ({ kind: 'note' as const, text })),
  ];
}

/**
 * The step as it should be read for a run: amounts in braces and ingredient amounts at the
 * batch scale, and blanks replaced by their filled-in values (unfilled blanks stay as written).
 */
export function resolveStep(step: Step, values: readonly string[] | undefined, scale = 1): Step {
  let index = step.blankStart;
  const resolve = (line: string) =>
    scaleText(line, scale).replace(BLANK, (blank) => {
      const value = values?.[index++]?.trim();
      return value ? value : blank;
    });
  // Order matters: blanks are numbered in the order of stepLines().
  const text = resolve(step.ingredient ? ingredientText(step.ingredient, scale) : step.text);
  const body = step.body.map(resolve);
  const warnings = step.warnings.map(resolve);
  const notes = step.notes.map(resolve);
  return { ...step, text, body, warnings, notes };
}

/** Kept for callers that only fill blanks. */
export function fillStep(step: Step, values: readonly string[] | undefined): Step {
  return resolveStep(step, values, 1);
}

export function blankTotal(protocol: Pick<Protocol, 'steps'>): number {
  return protocol.steps.reduce((n, step) => n + step.blankCount, 0);
}

export function makeId(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'protocol';
  return `${slug}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Builds a stored protocol from source text. Pass `existing` to keep its identity. */
export function protocolFromSource(source: string, now: number, existing?: Pick<Protocol, 'id' | 'builtin'>): Protocol {
  const parsed = parseProtocol(source);
  const protocol: Protocol = {
    id: existing?.id ?? makeId(parsed.title),
    title: parsed.title,
    materials: parsed.materials,
    ingredients: parsed.ingredients,
    steps: parsed.steps,
    source,
    updatedAt: now,
  };
  if (parsed.makes) protocol.makes = parsed.makes;
  if (existing?.builtin) protocol.builtin = existing.builtin;
  return protocol;
}

export const NEW_PROTOCOL_TEMPLATE = `# New protocol

Materials:
- Reagent or equipment
- Another item

## First part
1. Describe the first step.
2. Incubate for 10 min at RT.
   ! Warnings start with an exclamation mark
   > Notes start with > (or just indent the line)
3. Wash 3 × 5 min in PBS.
4. Let settle for 2-3 min.
5. Rinse the wells five times [x5]
6. STOP: check the lot is ____ U/mL before going on.
7. A step with an explicit timer [1h30m]
8. A step that mentions 5 min but should not get a timer [-]
`;
