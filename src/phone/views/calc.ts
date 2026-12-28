/**
 * "Tools" tab: the bench calculators, as forms generated from the CALCULATORS registry.
 *
 * All arithmetic lives in src/core/calc.ts. This file only turns what is typed into the
 * registry's input, shows the lines it returns, and sends them to the glasses or the
 * clipboard. The parts that need no DOM (reading a typed number, laying out the fields,
 * choosing the lines for the glasses) are exported and unit-tested.
 */
import { showNote } from '../../core/app';
import { CALCULATORS, CalcError, convert, type CalcField, type CalcResultLine, type Calculator } from '../../core/calc';
import { attachUnit, formatNumber, unitKind, type UnitKind } from '../../core/quantity';
import type { AppState } from '../../core/types';
import { BODY_LINES, INNER_W } from '../../glasses/pages';
import { glassesText, textWidth } from '../../glasses/text';
import { h } from '../dom';
import type { GlassesState, PhoneView, ViewContext } from './context';
import './calc.css';

/* ---------------------------------------------------------------------------------------
 * Pure: reading a number box
 * ------------------------------------------------------------------------------------- */

const count = (text: string, mark: string) => text.split(mark).length - 1;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 3)).trimEnd()}...`;
}

/** "12,345" style grouping: one to three digits, then groups of exactly three. */
function groupedDigits(whole: string, mark: string): string | undefined {
  const parts = whole.split(mark);
  if (!/^\d{1,3}$/.test(parts[0])) return undefined;
  for (const part of parts.slice(1)) if (!/^\d{3}$/.test(part)) return undefined;
  return parts.join('');
}

/** Digits and separators as typed -> "1234.5", or undefined when the separators make no sense. */
function plainDecimal(mantissa: string): string | undefined {
  if (!/^[\d.,]+$/.test(mantissa) || !/\d/.test(mantissa)) return undefined;
  const commas = count(mantissa, ',');
  const dots = count(mantissa, '.');
  if (commas === 0 && dots <= 1) return mantissa;
  // One comma and nothing else is a decimal comma: it is the only separator key on a European phone keypad.
  if (dots === 0 && commas === 1) return mantissa.replace(',', '.');
  // Several separators: one kind groups thousands, and the other (if present) comes last, once, as the decimal mark.
  let whole = mantissa;
  let fraction = '';
  let group = commas > 0 ? ',' : '.';
  if (commas > 0 && dots > 0) {
    const decimal = mantissa.lastIndexOf(',') > mantissa.lastIndexOf('.') ? ',' : '.';
    if (count(mantissa, decimal) !== 1) return undefined;
    group = decimal === ',' ? '.' : ',';
    [whole, fraction] = mantissa.split(decimal);
  }
  const digits = groupedDigits(whole, group);
  if (digits === undefined) return undefined;
  return fraction === '' ? digits : `${digits}.${fraction}`;
}

const EASTERN_DIGITS = /[\u0660-\u0669\u06f0-\u06f9]/g;

/**
 * What a number box holds. `undefined` is an empty box (or one with only a sign or a
 * separator so far); `NaN` is text that is not a number, which the calculators report
 * instead of taking the box for the unknown.
 *
 * A single comma is a decimal comma ("0,5" is 0.5): that is the key a European phone
 * keypad has. With more than one separator the usual thousands forms are read
 * ("1,234.5", "1.234,5", "1,234,567"), and anything else is refused. Powers of ten may be
 * typed as "1e6" or "2 x 10^5". Spaces are ignored.
 */
export function parseNumberInput(raw: string): number | undefined {
  if (typeof raw !== 'string') return undefined;
  const text = raw
    .replace(/[\s\u00a0\u2007\u2009\u202f]+/g, '')
    .replace(/\u2212/g, '-')
    .replace(/\u066b/g, '.')
    .replace(/\u066c/g, ',')
    .replace(EASTERN_DIGITS, (ch) => String(ch.charCodeAt(0) & 0xf));
  if (text === '') return undefined;

  const power = /^(.*?)(?:[eE]([-+]?\d+)|[x\u00d7*]10\^([-+]?\d+))$/.exec(text);
  let mantissa = power ? power[1] : text;
  const exponent = power ? power[2] ?? power[3] : '0';

  let negative = false;
  if (mantissa.startsWith('-') || mantissa.startsWith('+')) {
    negative = mantissa.startsWith('-');
    mantissa = mantissa.slice(1);
  }
  // Still being typed: a sign or a separator alone is not an error yet.
  if (!power && (mantissa === '' || mantissa === '.' || mantissa === ',')) return undefined;

  const decimal = plainDecimal(mantissa);
  if (decimal === undefined) return Number.NaN;
  const value = Number(`${decimal}e${exponent}`);
  // Too large or too small for a double: an error, never Infinity or a silent zero.
  if (!Number.isFinite(value) || (value === 0 && /[1-9]/.test(decimal))) return Number.NaN;
  if (value === 0) return 0;
  return negative ? -value : value;
}

/**
 * "1,234" could be meant as one thousand two hundred and thirty-four. It is read as 1.234,
 * and this is the sentence that says so under the box. Undefined when there is no doubt.
 */
export function commaNote(raw: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const text = raw.replace(/[\s\u00a0\u2007\u2009\u202f]+/g, '');
  if (!/^[-+\u2212]?[1-9]\d{0,2},\d{3}$/.test(text)) return undefined;
  const value = parseNumberInput(text);
  if (value === undefined || Number.isNaN(value)) return undefined;
  return `Read as ${formatNumber(value, { sig: 12 })}: the comma is a decimal point.`;
}

/* ---------------------------------------------------------------------------------------
 * Pure: the form behind a calculator
 * ------------------------------------------------------------------------------------- */

/** What is typed and chosen for one calculator. Kept per calculator while the page lives. */
export interface CalcFormState {
  /** Text of each number box, exactly as typed. */
  text: Record<string, string>;
  /** Unit chosen for each field that offers units. */
  unit: Record<string, string>;
  /** Key of the value to solve for, where the calculator offers a choice. */
  solveFor?: string;
}

/**
 * Fields of which only the unit is used ("Convert to"), and the field whose unit decides
 * what they can offer. The registry does not mark these, so they are listed here.
 */
const UNIT_ONLY: Record<string, Record<string, string>> = { convert: { to: 'value' } };

/** For a unit-only field, the key of the field it converts from; otherwise undefined. */
export function unitOnlySource(calculator: Calculator, field: CalcField): string | undefined {
  return UNIT_ONLY[calculator.id]?.[field.key];
}

export function initialFormState(calculator: Calculator): CalcFormState {
  const unit: Record<string, string> = {};
  for (const field of calculator.fields) {
    if (!field.unitChoices?.length) continue;
    unit[field.key] = unitOnlySource(calculator, field) !== undefined ? '' : field.defaultUnit ?? field.unitChoices[0];
  }
  return { text: {}, unit, solveFor: calculator.solveFor?.[0]?.key };
}

/** The fields that get a box: all of them except the one being solved for. */
export function visibleFields(calculator: Calculator, form: CalcFormState): CalcField[] {
  return calculator.fields.filter((field) => field.key !== form.solveFor);
}

export type CalcInput = Record<string, { value: number; unit?: string } | undefined>;

/** The registry's input for what the form holds. An empty box is left out; unreadable text is passed as NaN. */
export function buildInput(calculator: Calculator, form: CalcFormState): CalcInput {
  const input: CalcInput = {};
  for (const field of visibleFields(calculator, form)) {
    const unit = form.unit[field.key];
    if (unitOnlySource(calculator, field) !== undefined) {
      if (unit) input[field.key] = { value: 1, unit };
      continue;
    }
    const value = parseNumberInput(form.text[field.key] ?? '');
    if (value !== undefined) input[field.key] = { value, unit };
  }
  return input;
}

export type CalcOutcome = { ok: true; lines: CalcResultLine[] } | { ok: false; message: string };

function compute(calculator: Calculator, input: CalcInput, solveFor: string | undefined): CalcOutcome {
  try {
    const lines = calculator.compute(input, solveFor);
    return lines.length > 0 ? { ok: true, lines } : { ok: false, message: 'Nothing to show for these values.' };
  } catch (error) {
    // A CalcError is written for the person at the bench; anything else is a bug that must not take the page down.
    return { ok: false, message: error instanceof CalcError ? error.message : 'This could not be computed. Check the values.' };
  }
}

/**
 * Runs the calculator on the form. Never throws: unusable input comes back as a sentence.
 * Text that is not a number is reported first and by the name of its box; the calculators
 * check their values in their own order and would ask for an empty box before that.
 */
export function runCalculator(calculator: Calculator, form: CalcFormState): CalcOutcome {
  const input = buildInput(calculator, form);
  const unreadable = visibleFields(calculator, form).find((field) => Number.isNaN(input[field.key]?.value));
  if (unreadable) return { ok: false, message: `${unreadable.label}: "${clip((form.text[unreadable.key] ?? '').trim(), 16)}" is not a number.` };
  return compute(calculator, input, form.solveFor);
}

export type FormItem =
  | { kind: 'field'; field: CalcField }
  /** Numbered boxes of one kind ("Square 1" ... "Square 5"), shown side by side. */
  | { kind: 'series'; name: string; hint?: string; fields: CalcField[] };

function numbered(field: CalcField): { name: string; index: number } | undefined {
  if (field.unitChoices?.length) return undefined;
  const match = /^(.*\S)\s+(\d+)$/.exec(field.label);
  return match ? { name: match[1], index: Number(match[2]) } : undefined;
}

/** Groups consecutive unit-less fields labelled "Name 1", "Name 2" ... into one row of small boxes. */
export function layoutFields(fields: CalcField[]): FormItem[] {
  const items: FormItem[] = [];
  let i = 0;
  while (i < fields.length) {
    const first = numbered(fields[i]);
    let end = i + 1;
    if (first) {
      while (end < fields.length) {
        const next = numbered(fields[end]);
        if (!next || next.name !== first.name || next.index !== first.index + (end - i)) break;
        end += 1;
      }
    }
    if (first && end - i >= 2) {
      const group = fields.slice(i, end);
      items.push({ kind: 'series', name: `${first.name}s`, hint: group.find((f) => f.hint)?.hint, fields: group });
    } else {
      items.push({ kind: 'field', field: fields[i] });
      end = i + 1;
    }
    i = end;
  }
  return items;
}

const KIND_TITLES: Partial<Record<UnitKind, string>> = {
  mass: 'Mass', volume: 'Volume', molar: 'Molar', massConc: 'Mass per volume', amount: 'Amount',
  length: 'Length', temperature: 'Temperature', percent: 'Percent', volFraction: 'Percent',
  massFraction: 'Percent', fold: 'Fold', activity: 'Activity', specificActivity: 'Activity',
  enzyme: 'Enzyme units', molarMass: 'Molecular weight',
};

export interface UnitGroup {
  title: string;
  units: string[];
}

/**
 * A long unit list split by what the units measure, for a picker with headings. Returns
 * undefined when headings would not help: one kind only, or groups of one or two units.
 */
export function unitGroups(units: string[]): UnitGroup[] | undefined {
  const groups: UnitGroup[] = [];
  for (const unit of units) {
    const kind = unitKind(unit);
    const title = (kind && KIND_TITLES[kind]) ?? 'Other';
    const group = groups.find((g) => g.title === title);
    if (group) group.units.push(unit);
    else groups.push({ title, units: [unit] });
  }
  return groups.length >= 2 && units.length / groups.length >= 3 ? groups : undefined;
}

/**
 * The units a value in `from` can be converted to, out of `units`. Asks the converter
 * itself (with a stand-in molecular weight, so molar and mass concentration count as
 * convertible), so this list never disagrees with what the calculator accepts.
 */
export function convertTargets(units: string[], from: string): string[] {
  return units.filter((unit) => {
    if (unit === from) return false;
    try {
      convert({ value: 1, unit: from }, unit, 1);
      return true;
    } catch {
      return false;
    }
  });
}

/* ---------------------------------------------------------------------------------------
 * Pure: lines for the glasses and for the clipboard
 * ------------------------------------------------------------------------------------- */

/** The note screen on the glasses has six body lines. */
export const GLASSES_MAX_LINES = BODY_LINES;
/** One line of the 576 px display, in characters: the limit the registry writes its own lines to. */
export const GLASSES_MAX_CHARS = 40;

export function lineText(line: CalcResultLine): string {
  return `${line.label}: ${line.value}`;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;
const NEXT_WORD = /^ ?(\p{L}+)/u;

/**
 * Whether `token` stands in `text` as a whole: "5 mM" is in "10 mL at 5 mM" but not in
 * "2.5 mM" or "15 mM". With `counts`, the token is a bare number, and a bare number followed
 * by a word is a count of that word ("2 squares", "100 µL"): it only matches when `counts`
 * accepts the word, so a dilution factor of 2 is not taken as shown by "(2 squares)".
 */
export function containsToken(text: string, token: string, counts?: (word: string) => boolean): boolean {
  if (token === '') return false;
  let at = text.indexOf(token);
  while (at !== -1) {
    const before = at > 0 ? text[at - 1] : '';
    const rest = text.slice(at + token.length);
    const after = rest[0] ?? '';
    const afterNext = rest[1] ?? '';
    const joinedBefore = WORD_CHAR.test(before) || before === '.' || before === ',';
    const joinedAfter = WORD_CHAR.test(after) || ((after === '.' || after === ',') && /\d/.test(afterNext));
    const word = counts ? NEXT_WORD.exec(rest)?.[1] : undefined;
    if (!joinedBefore && !joinedAfter && (word === undefined || counts!(word))) return true;
    at = text.indexOf(token, at + 1);
  }
  return false;
}

/** The ways the calculators write a value that was entered. */
function spellings(value: number, unit: string): string[] {
  return [
    attachUnit(formatNumber(value, { sig: 8 }), unit, value),
    attachUnit(formatNumber(value), unit, value),
    attachUnit(formatNumber(value, { sciFrom: 1e4 }), unit, value),
  ];
}

function sameLine(a: CalcResultLine, b: CalcResultLine): boolean {
  return a.label === b.label && a.value === b.value;
}

/** "Cells needed" names "cells"; "Dilution factor" does not name "squares". */
function labelNames(label: string, word: string): boolean {
  const stem = word.toLowerCase().replace(/s$/, '');
  return stem.length > 1 && label.toLowerCase().split(/[^\p{L}]+/u).some((part) => part.replace(/s$/, '') === stem);
}

/** An entered value that the result lines do not repeat, as a short phrase: "Squares 12, 9", "85 mm". */
export interface GivenPhrase {
  text: string;
  /**
   * True for a row of counts that the lines sum up with their number ("Mean: 11.75 per
   * square (4 squares)"). The single counts are worth showing where there is room, but the
   * result can be read without them.
   */
  summarised: boolean;
}

/**
 * The entered values that went into the result but cannot be read in the lines shown: the
 * single hemocytometer counts, a rotor radius typed in mm and shown in cm, a lot activity
 * that only appears multiplied by the stock concentration. Values the lines already repeat,
 * and values these lines do not depend on (a molecular weight between two molar
 * concentrations, a well volume when the cells-per-well line is not among them), are left out.
 *
 * `shown` is the whole result, or the part of it that will be displayed (the glasses have
 * room for six lines).
 */
export function unseenInputs(calculator: Calculator, form: CalcFormState, shown: readonly CalcResultLine[]): GivenPhrase[] {
  const text = shown.map(lineText).join('\n');
  const input = buildInput(calculator, form);
  const seen = (value: number, unit: string, label: string) => {
    const counts = unit === '' ? (word: string) => labelNames(label, word) : undefined;
    return spellings(value, unit).some((s) => containsToken(text, s, counts));
  };
  const usable = (field: CalcField): number | undefined => {
    const value = input[field.key]?.value;
    return value !== undefined && Number.isFinite(value) && unitOnlySource(calculator, field) === undefined ? value : undefined;
  };
  const phrases: GivenPhrase[] = [];
  for (const item of layoutFields(visibleFields(calculator, form))) {
    if (item.kind === 'series') {
      const entered = item.fields.flatMap((field) => {
        const value = usable(field);
        return value === undefined ? [] : [{ field, value }];
      });
      if (entered.length > 0 && entered.some(({ field, value }) => !seen(value, '', field.label))) {
        const one = item.name.replace(/s$/, '');
        const name = entered.length === 1 ? one : item.name;
        phrases.push({
          text: `${name} ${entered.map(({ value }) => formatNumber(value, { sig: 8 })).join(', ')}`,
          summarised: containsToken(text, `${entered.length} ${name.toLowerCase()}`),
        });
      }
      continue;
    }
    const value = usable(item.field);
    if (value === undefined) continue;
    const unit = item.field.unitChoices?.length ? form.unit[item.field.key] ?? '' : '';
    if (seen(value, unit, item.field.label)) continue;
    // Not used by what is shown: without it, every one of these lines would read the same.
    const without = compute(calculator, { ...input, [item.field.key]: undefined }, form.solveFor);
    if (without.ok && shown.every((line) => without.lines.some((other) => sameLine(line, other)))) continue;
    const spelled = spellings(value, unit)[0];
    phrases.push({ text: unit === '' ? `${item.field.label} ${spelled}` : spelled, summarised: false });
  }
  return phrases;
}

/** Whether the glasses draw this text on one line: measured with the firmware font's widths, not guessed from its length. */
export function fitsGlassesLine(text: string): boolean {
  return textWidth(glassesText(text)) <= INNER_W;
}

/** At most 40 characters and at most one line of the display; what is cut off ends in "...". */
export function fitGlassesLine(text: string): string {
  const clipped = clip(text, GLASSES_MAX_CHARS);
  if (fitsGlassesLine(clipped)) return clipped;
  let kept = clipped.replace(/\.\.\.$/, '');
  while (kept.length > 1 && !fitsGlassesLine(`${kept.trimEnd()}...`)) kept = kept.slice(0, -1);
  return `${kept.trimEnd()}...`;
}

/** "Given: Squares 12, 9, 85 mm" within one glasses line; what does not fit is replaced by "...". */
export function givenLine(phrases: string[], max = GLASSES_MAX_CHARS): string | undefined {
  if (phrases.length === 0) return undefined;
  const whole = `Given: ${phrases.join(', ')}`;
  if (whole.length <= max) return whole;
  // Not everything fits: as many values as leave room for the mark that more follow.
  const more = ', ...';
  let used = 0;
  while (`Given: ${phrases.slice(0, used + 1).join(', ')}`.length + more.length <= max) used += 1;
  if (used > 0) return `Given: ${phrases.slice(0, used).join(', ')}${more}`;
  // Not even the first one does: cut it after a whole number, so that half a value is never shown as a value.
  const first = `Given: ${phrases[0]}`;
  const cut = first.slice(0, max - 3);
  const tidy = /^[,\s]/.test(first.slice(cut.length)) ? cut : cut.replace(/[,\s]+[^,\s]*$/, '');
  return `${tidy.length > 'Given: '.length ? tidy : cut.trimEnd()}...`;
}

/** Lines that show the working behind an answer. They are the first to go when the display is full. */
const SUPPORT_LABELS = new Set(['Working', 'Formula']);
const isSupport = (line: CalcResultLine) => SUPPORT_LABELS.has(line.label);
/**
 * Lines that warn about the result. They are never cut from the glasses: "Volume needed"
 * must not be shown while "Not enough" stays behind on the phone. The registry does not
 * mark these, so they are known by their labels.
 */
const WARNING_LABELS = new Set(['Low count', 'Not enough']);
const isWarning = (line: CalcResultLine) => WARNING_LABELS.has(line.label);

/** Every way to shorten a result from the end, longest first. Warnings stay in all of them. */
function cutsOf(list: readonly CalcResultLine[]): CalcResultLine[][] {
  const cuts: CalcResultLine[][] = [];
  for (let keep = list.filter((line) => !isWarning(line)).length; keep >= 1; keep--) {
    let taken = 0;
    cuts.push(list.filter((line) => isWarning(line) || taken++ < keep));
  }
  return cuts;
}

interface GlassesPick {
  given: string | undefined;
  kept: readonly CalcResultLine[];
  /** Result lines left on the phone; when some of them are answers, the last line says so. */
  more: number;
  size: number;
}

/**
 * What "Show on glasses" sends: at most six lines, each one line of the display (at most
 * 40 characters). The result lines already repeat the values next to the answer
 * ("Final: 10 mL at 5 mM"); any entered value that the lines sent depend on but do not show
 * comes first, on a "Given:" line, so a number is never read out of context.
 *
 * When the result is longer than the display, the lines are cut from the end, and the last
 * line says how many are left on the phone. The cut is made where the most answers stay
 * and the "Given:" line is still complete; the working is kept if it costs no answer, and
 * a warning ("Not enough: ...") is never cut. Counts that the lines sum up ("4 squares")
 * are listed only where there is a line to spare.
 */
export function glassesLines(calculator: Calculator, form: CalcFormState, lines: readonly CalcResultLine[]): string[] {
  const answers = lines.filter((line) => !isSupport(line));
  const pick = (kept: readonly CalcResultLine[], allowCut: boolean): GlassesPick | undefined => {
    const needed = unseenInputs(calculator, form, kept).filter((phrase) => !phrase.summarised).map((phrase) => phrase.text);
    const given = givenLine(needed);
    if (!allowCut && given !== undefined && (given.endsWith('...') || !fitsGlassesLine(given))) return undefined;
    const cut = kept.filter((line) => !isSupport(line)).length < answers.length;
    const size = (given === undefined ? 0 : 1) + kept.length + (cut ? 1 : 0);
    return size <= GLASSES_MAX_LINES ? { given, kept, more: cut ? lines.length - kept.length : 0, size } : undefined;
  };

  // With and without the working: most answers first, then most lines.
  const cuts = [...cutsOf(lines), ...cutsOf(answers)];
  const shownAnswers = (kept: readonly CalcResultLine[]) => kept.filter((line) => !isSupport(line)).length;
  cuts.sort((a, b) => shownAnswers(b) - shownAnswers(a) || b.length - a.length);

  let best: GlassesPick | undefined;
  for (const kept of cuts) {
    best = pick(kept, false);
    if (best) break;
  }
  // Nothing fits with its "Given:" line whole (one very long value): keep the first answers and let that line end in "...".
  for (const kept of cutsOf(answers)) {
    best ??= pick(kept, true);
  }
  if (!best) return lines.slice(0, 1).map(lineText).map(fitGlassesLine);

  let given = best.given;
  const all = givenLine(unseenInputs(calculator, form, best.kept).map((phrase) => phrase.text));
  const whole = all !== undefined && !all.endsWith('...') && fitsGlassesLine(all);
  if (whole && (given !== undefined || best.size < GLASSES_MAX_LINES)) given = all;

  return [
    ...(given === undefined ? [] : [given]),
    ...best.kept.map(lineText),
    ...(best.more > 0 ? [`+${best.more} more on the phone`] : []),
  ].map(fitGlassesLine);
}

/** The result as plain text for a lab notebook: title, any values the lines do not show, then every line. */
export function resultText(calculator: Calculator, form: CalcFormState, lines: readonly CalcResultLine[]): string {
  const unseen = unseenInputs(calculator, form, lines).map((phrase) => phrase.text);
  return [
    calculator.title,
    ...(unseen.length > 0 ? [`Given: ${unseen.join(', ')}`] : []),
    ...lines.map(lineText),
  ].join('\n');
}

/** Whether the glasses are showing exactly these lines under this title. */
export function noteMatches(screen: AppState['screen'], title: string, lines: readonly string[]): boolean {
  return screen.kind === 'note' && screen.title === title
    && screen.lines.length === lines.length && screen.lines.every((line, i) => line === lines[i]);
}

/**
 * The line under the buttons: where the result can be seen right now. `current` = the note on
 * screen is this result, `mine` = it is a result of this calculator. It never says "on the
 * glasses" when the glasses show nothing of the app.
 */
export function noteStatus(current: boolean, mine: boolean, glasses: GlassesState): string {
  if (current) {
    if (glasses === 'connected') return 'On the glasses now. Tap on the glasses to close it.';
    if (glasses === 'closed') return 'The app is closed on the glasses: this is in the preview only. Tap Show on glasses to bring it back.';
    return 'In the preview now. Tap there to close it.';
  }
  if (!mine) return '';
  return glasses === 'connected' ? 'The glasses still show an earlier result.' : 'The preview still shows an earlier result.';
}

/** The message after "Show on glasses". */
export function sentText(glasses: GlassesState): string {
  if (glasses === 'connected') return 'Sent to the glasses. Tap there to close it.';
  if (glasses === 'closed') return 'The app is closed on the glasses: shown in the preview.';
  return 'No glasses connected: shown in the preview.';
}

/* ---------------------------------------------------------------------------------------
 * The view
 * ------------------------------------------------------------------------------------- */

/** Last inputs of every calculator, and the one last open. Module-level so they outlive a rebuilt view. */
const memory = new Map<string, CalcFormState>();
let lastOpen: string | undefined;
let instances = 0;

const UNDO_MS = 6000;
/** Time for the keypad to go away before the result is brought into view. */
const REVEAL_MS = 300;

/** How long the clipboard may take before the fallback is used. A WebView can leave the request unanswered for ever. */
export const CLIPBOARD_WAIT_MS = 1000;

/** What `work` resolves to, or `otherwise` if it fails or has not settled after `ms`. Never rejects. */
export function settledWithin<T>(work: Promise<T>, ms: number, otherwise: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(otherwise), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(otherwise);
      },
    );
  });
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      const written = await settledWithin(navigator.clipboard.writeText(text).then(() => true), CLIPBOARD_WAIT_MS, false);
      if (written) return true;
    }
  } catch {
    // Blocked by the WebView: try the old way below.
  }
  const focused = document.activeElement;
  const area = h('textarea', { class: 'calc-offscreen', readonly: true, 'aria-hidden': 'true', tabindex: -1 });
  area.value = text;
  document.body.append(area);
  let ok = false;
  try {
    area.select();
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  // Selecting the helper took the focus: give it back, so a keyboard user stays on "Copy result".
  if (focused instanceof HTMLElement && focused.isConnected) focused.focus({ preventScroll: true });
  return ok;
}

export function createCalcView(ctx: ViewContext): PhoneView {
  const uid = `calc${++instances}`;
  let calculator = CALCULATORS.find((c) => c.id === lastOpen) ?? CALCULATORS[0];
  let outcome: CalcOutcome = { ok: false, message: '' };
  let noteLines: string[] = [];
  let undo: { id: string; text: Record<string, string> } | undefined;
  let undoTimer: ReturnType<typeof setTimeout> | undefined;
  let revealTimer: ReturnType<typeof setTimeout> | undefined;
  /** Refreshes what depends on the boxes of the current form (notes under them, the sign key, the "Convert to" list). */
  let fieldUpdaters: (() => void)[] = [];

  const formOf = (c: Calculator): CalcFormState => {
    let form = memory.get(c.id);
    if (!form) {
      form = initialFormState(c);
      memory.set(c.id, form);
    }
    return form;
  };

  /* ----- skeleton: built once ----- */
  const picker = h('div', { class: 'calc-picker', role: 'group', 'aria-label': 'Calculator' });
  const pickButtons = new Map<string, HTMLButtonElement>();
  for (const c of CALCULATORS) {
    const button = h('button', { class: 'btn calc-pick', type: 'button', 'aria-pressed': 'false', onClick: () => open(c) }, c.title);
    pickButtons.set(c.id, button);
    picker.append(button);
  }

  const description = h('p', { class: 'meta calc-description' });
  const solveBox = h('div', { class: 'calc-field' });
  const fieldsBox = h('div', { class: 'calc-fields' });
  const resultBox = h('div', { class: 'calc-result', role: 'status', 'aria-live': 'polite', 'aria-label': 'Result' });

  const showButton = h('button', { class: 'btn primary calc-action', type: 'button', onClick: () => showOnGlasses() }, 'Show on glasses');
  const copyButton = h('button', { class: 'btn calc-action', type: 'button', onClick: () => void copyResult() }, 'Copy result');
  const clearButton = h('button', { class: 'btn calc-action', type: 'button', onClick: () => clearOrUndo() }, 'Clear');
  const glassesStatus = h('p', { class: 'meta calc-status', role: 'status' });

  const copyAreaId = `${uid}-copy`;
  const copyArea = h('textarea', { id: copyAreaId, class: 'field calc-copy-text', readonly: true, rows: 5, spellcheck: 'false' });
  const copyBox = h('div', { class: 'calc-copy', hidden: true },
    h('label', { class: 'calc-label', for: copyAreaId }, 'Result as text'),
    copyArea,
    h('p', { class: 'meta' }, 'Copying is blocked here. The text is selected: press and hold it, then choose Copy.'),
  );

  const formBox = h('form', {
    class: 'calc-form', novalidate: true, autocomplete: 'off',
    onSubmit: (event: Event) => event.preventDefault(),
    // There is nothing to submit: the "done" key of the keypad just puts the keypad away.
    onKeydown: (event: Event) => {
      if ((event as KeyboardEvent).key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
      event.preventDefault();
      event.target.blur();
    },
    // The keypad was put away ("done", or a tap beside the boxes): the result is below the form, often off the screen.
    onFocusout: (event: Event) => {
      if (event.target instanceof HTMLInputElement) revealResultSoon();
    },
  }, solveBox, fieldsBox);
  const actionsBox = h('div', { class: 'calc-actions' }, showButton, copyButton, clearButton);

  const element = h('section', { class: 'stack calc', 'aria-label': 'Lab calculators' },
    h('h2', {}, 'Tools'),
    picker,
    description,
    formBox,
    resultBox,
    actionsBox,
    glassesStatus,
    copyBox,
  );

  /* ----- form ----- */

  function selectOf(id: string, label: string | undefined, onChange: (value: string) => void): HTMLSelectElement {
    const select = h('select', {
      id, class: 'field calc-select', 'aria-label': label,
      onChange: () => onChange(select.value),
    });
    return select;
  }

  function fillOptions(select: HTMLSelectElement, units: string[], selected: string, first?: { value: string; label: string }): void {
    const option = (value: string, label: string) => {
      const el = h('option', { value }, label);
      el.selected = value === selected;
      return el;
    };
    const groups = unitGroups(units);
    select.replaceChildren(
      ...(first ? [option(first.value, first.label)] : []),
      ...(groups
        ? groups.map((group) => h('optgroup', { label: group.title }, ...group.units.map((unit) => option(unit, unit))))
        : units.map((unit) => option(unit, unit))),
    );
    select.value = selected;
  }

  const wrapSelect = (select: HTMLSelectElement, extra = '') => h('span', { class: `calc-select-wrap ${extra}`.trim() }, select);

  function labelOf(field: CalcField, id: string): HTMLElement {
    return h('label', { class: 'calc-label', for: id },
      field.label,
      field.optional && h('span', { class: 'calc-optional' }, ' (optional)'));
  }

  function numberBox(field: CalcField, id: string, form: CalcFormState, extra: Record<string, string> = {}): HTMLInputElement {
    const input = h('input', {
      id, class: 'field calc-input', type: 'text', inputmode: 'decimal', autocomplete: 'off', autocorrect: 'off',
      autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'done', ...extra,
      onInput: () => {
        form.text[field.key] = input.value;
        dropUndo();
        refresh();
      },
    });
    input.value = form.text[field.key] ?? '';
    return input;
  }

  /** Marks a box whose text is not a number; the sentence about it is in the result panel. */
  function markInvalid(input: HTMLInputElement): void {
    const bad = Number.isNaN(parseNumberInput(input.value) ?? 0);
    if (bad) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  function unitOnlyRow(field: CalcField, source: string, form: CalcFormState): HTMLElement {
    const id = `${uid}-${calculator.id}-${field.key}`;
    const all = field.unitChoices ?? [];
    const select = selectOf(id, undefined, (value) => {
      form.unit[field.key] = value;
      refresh();
    });
    let offeredFor: string | undefined;
    fieldUpdaters.push(() => {
      const from = form.unit[source] ?? '';
      if (from === offeredFor) return;
      offeredFor = from;
      const targets = convertTargets(all, from);
      if (!targets.includes(form.unit[field.key] ?? '')) form.unit[field.key] = '';
      fillOptions(select, targets, form.unit[field.key] ?? '', { value: '', label: 'Every matching unit' });
    });
    return h('div', { class: 'calc-field' },
      labelOf({ ...field, optional: false }, id),
      wrapSelect(select, 'calc-select-wide'),
    );
  }

  function fieldRow(field: CalcField, form: CalcFormState): HTMLElement {
    const source = unitOnlySource(calculator, field);
    if (source !== undefined) return unitOnlyRow(field, source, form);

    const id = `${uid}-${calculator.id}-${field.key}`;
    const hintId = `${id}-hint`;
    const noteId = `${id}-note`;
    const units = field.unitChoices ?? [];
    const input = numberBox(field, id, form, { 'aria-describedby': `${field.hint ? `${hintId} ` : ''}${noteId}` });
    const note = h('p', { id: noteId, class: 'meta calc-note', hidden: true });
    const row = h('div', { class: 'calc-row' }, input);

    // A phone's decimal keypad has no minus key, and freezers are at -20 and -80.
    const sign = h('button', {
      class: 'btn calc-sign', type: 'button', hidden: true, 'aria-label': `Change the sign of ${field.label.toLowerCase()}`,
      onMousedown: (event: Event) => event.preventDefault(), // keep the keyboard up
      onClick: () => {
        const text = input.value.trim();
        input.value = /^[-\u2212]/.test(text) ? text.slice(1) : `-${text}`;
        form.text[field.key] = input.value;
        dropUndo();
        refresh();
      },
    }, '+/\u2212');
    row.append(sign);

    if (units.length > 1) {
      const select = selectOf(`${id}-unit`, `Unit of ${field.label.toLowerCase()}`, (value) => {
        form.unit[field.key] = value;
        refresh();
      });
      fillOptions(select, units, form.unit[field.key] ?? units[0]);
      row.append(wrapSelect(select));
    } else if (units.length === 1) {
      row.append(h('span', { class: 'calc-unit' }, units[0]));
    }

    fieldUpdaters.push(() => {
      markInvalid(input);
      const text = commaNote(input.value) ?? '';
      if (note.textContent !== text) note.textContent = text;
      note.hidden = text === '';
      sign.hidden = unitKind(form.unit[field.key] ?? '') !== 'temperature';
    });

    return h('div', { class: 'calc-field' },
      labelOf(field, id),
      row,
      field.hint && h('p', { id: hintId, class: 'meta calc-hint' }, field.hint),
      note,
    );
  }

  function seriesRow(item: Extract<FormItem, { kind: 'series' }>, form: CalcFormState): HTMLElement {
    const hintId = `${uid}-${calculator.id}-${item.fields[0].key}-hint`;
    const cells = item.fields.map((field) => {
      const id = `${uid}-${calculator.id}-${field.key}`;
      const number = /(\d+)$/.exec(field.label)?.[1] ?? '';
      const input = numberBox(field, id, form, { 'aria-label': field.label, ...(item.hint ? { 'aria-describedby': hintId } : {}) });
      fieldUpdaters.push(() => markInvalid(input));
      return h('label', { class: 'calc-cell', for: id }, h('span', { class: 'calc-cell-number', 'aria-hidden': 'true' }, number), input);
    });
    return h('fieldset', { class: 'calc-field calc-series' },
      h('legend', { class: 'calc-label' }, item.name),
      h('div', { class: 'calc-cells', style: `--calc-cells: ${cells.length}` }, ...cells),
      item.hint && h('p', { id: hintId, class: 'meta calc-hint' }, item.hint),
    );
  }

  function buildSolveFor(): void {
    const options = calculator.solveFor;
    solveBox.hidden = !options?.length;
    if (!options?.length) {
      solveBox.replaceChildren();
      return;
    }
    const form = formOf(calculator);
    const id = `${uid}-${calculator.id}-solve`;
    const select = selectOf(id, undefined, (value) => {
      form.solveFor = value;
      buildFields();
      refresh();
    });
    select.replaceChildren(...options.map((o) => h('option', { value: o.key }, o.label)));
    select.value = form.solveFor ?? options[0].key;
    solveBox.replaceChildren(h('label', { class: 'calc-label', for: id }, 'Solve for'), wrapSelect(select, 'calc-select-wide'));
  }

  function buildFields(): void {
    const form = formOf(calculator);
    fieldUpdaters = [];
    fieldsBox.replaceChildren(...layoutFields(visibleFields(calculator, form)).map((item) => (
      item.kind === 'series' ? seriesRow(item, form) : fieldRow(item.field, form)
    )));
  }

  /* ----- results ----- */

  function renderResult(): void {
    if (!outcome.ok) {
      resultBox.replaceChildren(h('p', { class: 'calc-message' }, outcome.message));
      return;
    }
    resultBox.replaceChildren(h('dl', { class: 'calc-lines' }, ...outcome.lines.map((line) => (
      h('div', { class: 'calc-line', 'data-support': isSupport(line), 'data-warning': isWarning(line) }, h('dt', {}, line.label), h('dd', {}, line.value))
    ))));
  }

  /** Label and status that depend on what the glasses show right now. Cheap: called on every store change. */
  function renderGlasses(state: AppState): void {
    const mine = state.screen.kind === 'note' && state.screen.title === calculator.title;
    const current = outcome.ok && noteMatches(state.screen, calculator.title, noteLines);
    const label = mine && !current && outcome.ok ? 'Update on glasses' : 'Show on glasses';
    const status = noteStatus(current, mine, ctx.glassesState());
    if (showButton.textContent !== label) showButton.textContent = label;
    if (glassesStatus.textContent !== status) glassesStatus.textContent = status;
    glassesStatus.hidden = status === '';
  }

  /** Recomputes from the form. Touches the result and the notes under the boxes, never the boxes themselves. */
  function refresh(): void {
    const form = formOf(calculator);
    for (const update of fieldUpdaters) update();
    outcome = runCalculator(calculator, form);
    noteLines = outcome.ok ? glassesLines(calculator, form, outcome.lines) : [];
    renderResult();
    showButton.disabled = !outcome.ok;
    copyButton.disabled = !outcome.ok;
    const typed = Object.values(form.text).some((text) => text.trim() !== '');
    clearButton.disabled = !typed && undo?.id !== calculator.id;
    copyBox.hidden = true;
    renderGlasses(ctx.store.get());
  }

  /**
   * Brings the result (and the buttons under it, when both fit) into view once typing has
   * stopped. Only on the user's own "done", only when there is a result, and never while
   * anything in this view has the focus: update() does not come through here.
   */
  function revealResultSoon(): void {
    clearTimeout(revealTimer);
    const asked = calculator;
    revealTimer = setTimeout(() => {
      if (!outcome.ok || calculator !== asked || !element.isConnected) return;
      // Focus on another box, or on a button of this view: the user is typing on, or is already down at the result.
      if (element.contains(document.activeElement)) return;
      const height = actionsBox.getBoundingClientRect().bottom - resultBox.getBoundingClientRect().top;
      const room = window.visualViewport?.height ?? window.innerHeight;
      (height <= room ? actionsBox : resultBox).scrollIntoView({ block: 'nearest' });
    }, REVEAL_MS);
  }

  function open(next: Calculator): void {
    clearTimeout(revealTimer);
    calculator = next;
    lastOpen = next.id;
    dropUndo();
    for (const [id, button] of pickButtons) button.setAttribute('aria-pressed', String(id === next.id));
    description.textContent = next.description;
    buildSolveFor();
    buildFields();
    refresh();
  }

  /* ----- actions ----- */

  function showOnGlasses(): void {
    if (!outcome.ok) return;
    ctx.store.set(showNote(ctx.store.get(), calculator.title, noteLines));
    // The app may have been closed on the glasses: bring it back, or the result is only in the preview.
    ctx.showOnGlasses();
    renderGlasses(ctx.store.get());
    ctx.toast(sentText(ctx.glassesState()));
  }

  async function copyResult(): Promise<void> {
    if (!outcome.ok) return;
    clearTimeout(revealTimer);
    const text = resultText(calculator, formOf(calculator), outcome.lines);
    const copied = await writeClipboard(text);
    if (copied) {
      ctx.toast('Result copied');
      return;
    }
    // The clipboard can take a moment to refuse. If the result changed meanwhile, this text is no longer it.
    if (!outcome.ok || resultText(calculator, formOf(calculator), outcome.lines) !== text) return;
    copyArea.value = text;
    copyBox.hidden = false;
    // Tall enough to show all of it, wrapped lines included: nothing to scroll inside the box.
    copyArea.style.height = 'auto';
    copyArea.style.height = `${copyArea.scrollHeight + 2}px`;
    copyArea.focus({ preventScroll: true });
    copyArea.select();
    copyArea.setSelectionRange(0, text.length); // iOS ignores select() on its own
    // No toast: it would lie on top of the text that is to be pressed, and the box says the same.
    copyBox.scrollIntoView({ block: 'nearest' });
  }

  function dropUndo(): void {
    if (!undo) return;
    undo = undefined;
    clearTimeout(undoTimer);
    clearButton.textContent = 'Clear';
  }

  function clearOrUndo(): void {
    const form = formOf(calculator);
    if (undo?.id === calculator.id) {
      form.text = undo.text;
      dropUndo();
    } else {
      undo = { id: calculator.id, text: form.text };
      form.text = {};
      clearButton.textContent = 'Undo clear';
      clearTimeout(undoTimer);
      undoTimer = setTimeout(() => {
        dropUndo();
        refresh();
      }, UNDO_MS);
    }
    buildFields();
    refresh();
  }

  open(calculator);

  return {
    element,
    update: renderGlasses,
    hide() {
      clearTimeout(revealTimer);
      dropUndo();
      refresh();
    },
  };
}
