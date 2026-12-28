/**
 * Quantities as they are written at the bench ("400 mL", "0.24 g", "50 U"), and scaling a
 * recipe without changing what the author wrote more than the arithmetic requires.
 *
 * Three rules shape everything here, because a wrong number ruins an experiment:
 * - Nothing is guessed. A unit that is not in the table, a number with an ambiguous comma
 *   ("1,5 mL") or a range ("2-3 drops") is not a quantity, and text that is not a quantity
 *   is shown exactly as written.
 * - Only extensive amounts scale (mass, volume, moles, enzyme units, counts). A
 *   concentration, a temperature or a dish diameter is the same in a half batch.
 * - A value that was not scaled keeps the author's own digits ("3.0 g", "1,000 mL").
 *   A value that was scaled is rounded to four significant figures, half up, and never
 *   carries digits the arithmetic did not produce.
 *
 * No DOM, no state.
 */

export interface Quantity {
  value: number;
  /** Canonical symbol: 'µL', 'mL', 'g', 'mM', 'U', '%', 'x', '' (a bare count) ... */
  unit: string;
}

/** What a unit measures. Units of one kind convert into each other by a power of ten. */
export type UnitKind =
  | 'volume' | 'mass' | 'amount' | 'enzyme' | 'count'
  | 'molar' | 'massConc' | 'activity' | 'specificActivity' | 'cellConc' | 'molarMass'
  | 'percent' | 'volFraction' | 'massFraction' | 'fold'
  | 'temperature' | 'ph' | 'normality' | 'length' | 'time' | 'speed' | 'rcf';

/** `exp`: one of this unit is 10^exp of the kind's base unit (L, g, mol, M, g/L, U/L, U/g ...). */
interface UnitDef {
  kind: UnitKind;
  exp: number;
}

// A Map, not an object: user text such as "constructor" must never resolve to a unit.
const UNITS = new Map<string, UnitDef>();

function define(kind: UnitKind, units: Record<string, number>): void {
  for (const [unit, exp] of Object.entries(units)) UNITS.set(unit, { kind, exp });
}

define('volume', { L: 0, mL: -3, 'µL': -6, nL: -9 });
define('mass', { kg: 3, g: 0, mg: -3, 'µg': -6, ng: -9, pg: -12 });
define('amount', { mol: 0, mmol: -3, 'µmol': -6, nmol: -9, pmol: -12 });
// IU is kept as its own symbol: for an enzyme it equals U, but a label that says IU should still say IU.
define('enzyme', { U: 0, mU: -3, kU: 3, IU: 0 });
define('count', { '': 0 });
define('molar', { M: 0, mM: -3, 'µM': -6, nM: -9, pM: -12 });
// 1% w/v is 1 g per 100 mL = 10 g/L, so it is a mass concentration; a bare % has no stated basis.
define('massConc', { '% w/v': 1 });
define('percent', { '%': 0 });
define('volFraction', { '% v/v': 0 });
define('massFraction', { '% w/w': 0 });
define('fold', { x: 0 });
define('temperature', { '°C': 0, '°F': 0, K: 0 });
define('ph', { pH: 0 });
define('normality', { N: 0 });
define('length', { m: 0, cm: -2, mm: -3, 'µm': -6, nm: -9 });
define('time', { s: 0, min: 0, h: 0, d: 0 });
define('speed', { rpm: 0 });
define('rcf', { 'x g': 0 });
define('molarMass', { 'g/mol': 0, Da: 0, kDa: 3 });

/**
 * Countable things a recipe is made in or from. Deliberately short: "4 bottles" scales,
 * "4 Nunc bottles" does not, because a number followed by an unknown word is far more often
 * a catalogue name or a tube label than an amount. Singular -> plural.
 */
const COUNT_NOUNS = new Map<string, string>([
  ['vial', 'vials'], ['tube', 'tubes'], ['plate', 'plates'], ['dish', 'dishes'], ['well', 'wells'],
  ['flask', 'flasks'], ['bottle', 'bottles'], ['coverslip', 'coverslips'], ['aliquot', 'aliquots'],
  ['drop', 'drops'], ['tablet', 'tablets'], ['cell', 'cells'], ['embryo', 'embryos'], ['pup', 'pups'],
  ['slice', 'slices'],
]);

/** Spellings where the case of the letters carries meaning, so they match exactly or not at all. */
const EXACT = new Map<string, string>([
  ['X', 'x'], ['×', 'x'],
  ['℃', '°C'], ['ºC', '°C'], ['˚C', '°C'], ['C', '°C'], ['℉', '°F'], ['ºF', '°F'], ['˚F', '°F'],
  ['gm', 'g'],
  ['sec', 's'], ['secs', 's'], ['mins', 'min'], ['hr', 'h'], ['hrs', 'h'], ['day', 'd'], ['days', 'd'],
]);

/**
 * Spellings that mean the same in any case. Volume is here ("ML" can only be millilitres at
 * a bench) but mass and molarity are not: "Mg" is magnesium or a megagram, "G" is gauge or
 * gravity, "MM" is not millimolar, and "mm"/"nm" are lengths while "mM"/"nM" are molar.
 */
const CASELESS = new Map<string, string>([
  ['l', 'L'], ['ml', 'mL'], ['µl', 'µL'], ['ul', 'µL'], ['mcl', 'µL'], ['nl', 'nL'],
  ['liter', 'L'], ['liters', 'L'], ['litre', 'L'], ['litres', 'L'],
  ['milliliter', 'mL'], ['milliliters', 'mL'], ['millilitre', 'mL'], ['millilitres', 'mL'],
  ['microliter', 'µL'], ['microliters', 'µL'], ['microlitre', 'µL'], ['microlitres', 'µL'],
  ['kg', 'kg'], ['kilogram', 'kg'], ['kilograms', 'kg'], ['gram', 'g'], ['grams', 'g'],
  ['milligram', 'mg'], ['milligrams', 'mg'], ['microgram', 'µg'], ['micrograms', 'µg'],
  ['nanogram', 'ng'], ['nanograms', 'ng'],
  ['molar', 'M'], ['millimolar', 'mM'], ['micromolar', 'µM'], ['nanomolar', 'nM'], ['picomolar', 'pM'],
  ['unit', 'U'], ['units', 'U'], ['percent', '%'],
  ['°c', '°C'], ['°f', '°F'], ['degc', '°C'], ['degf', '°F'], ['deg c', '°C'], ['deg f', '°F'],
  ['micron', 'µm'], ['microns', 'µm'],
  ['rpm', 'rpm'], ['rcf', 'x g'], ['xg', 'x g'], ['x g', 'x g'], ['×g', 'x g'], ['× g', 'x g'],
]);
for (const [singular, plural] of COUNT_NOUNS) {
  CASELESS.set(singular, singular);
  CASELESS.set(plural, singular);
}

const MOLAR_PER_LITRE = new Map<string, string>([
  ['mol', 'M'], ['mmol', 'mM'], ['µmol', 'µM'], ['nmol', 'nM'], ['pmol', 'pM'],
]);

const PERCENT_BASIS = /^(?:%|percent)\s*\(?\s*(w\/v|v\/v|w\/w)\s*\)?$/i;

function unitDef(unit: string): UnitDef | undefined {
  const simple = UNITS.get(unit);
  if (simple) return simple;
  if (COUNT_NOUNS.has(unit)) return { kind: 'count', exp: 0 };
  const slash = unit.indexOf('/');
  if (slash <= 0) return undefined;
  const top = unit.slice(0, slash);
  const bottom = UNITS.get(unit.slice(slash + 1));
  if (!bottom) return undefined;
  if (top === 'cells') return bottom.kind === 'volume' ? { kind: 'cellConc', exp: -bottom.exp } : undefined;
  const above = UNITS.get(top);
  if (!above) return undefined;
  if (above.kind === 'mass' && bottom.kind === 'volume') return { kind: 'massConc', exp: above.exp - bottom.exp };
  if (above.kind === 'enzyme' && bottom.kind === 'volume') return { kind: 'activity', exp: above.exp - bottom.exp };
  if (above.kind === 'enzyme' && bottom.kind === 'mass') return { kind: 'specificActivity', exp: above.exp - bottom.exp };
  return undefined;
}

/**
 * Maps the ways a unit gets typed to one canonical symbol: 'uL', 'ul', 'µl' and 'μL' (Greek
 * mu, which is what most keyboards and the glasses produce) all become 'µL' with the micro
 * sign U+00B5; 'mcg' -> 'µg'; 'ml' -> 'mL'; 'mg/ml' -> 'mg/mL'; 'mmol/L' -> 'mM'.
 * Case is respected wherever it carries meaning (see CASELESS). An empty string is the
 * unit of a bare count and maps to itself. Unknown units return undefined.
 */
export function normalizeUnit(text: string): string | undefined {
  if (typeof text !== 'string') return undefined;
  const raw = text.trim().replace(/\u03bc/g, 'µ').replace(/\s+/g, ' ').replace(/ ?\/ ?/g, '/');
  if (raw === '') return '';
  if (unitDef(raw)) return raw;

  // "u" and "mc" stand in for the micro sign nobody can type: ug, uL, uM, um, umol, mcg.
  const micro = raw.replace(/^(?:u|mc)(?=[A-Za-z])/, 'µ');
  if (micro !== raw && UNITS.has(micro)) return micro;

  const alias = EXACT.get(raw) ?? CASELESS.get(raw.toLowerCase());
  if (alias !== undefined) return alias;

  const basis = PERCENT_BASIS.exec(raw);
  if (basis) return `% ${basis[1].toLowerCase()}`;

  const slash = raw.indexOf('/');
  if (slash <= 0) return undefined;
  const top = normalizeUnit(raw.slice(0, slash));
  const bottom = normalizeUnit(raw.slice(slash + 1));
  if (!top || !bottom) return undefined;
  if (bottom === 'L' && MOLAR_PER_LITRE.has(top)) return MOLAR_PER_LITRE.get(top);
  const compound = `${top === 'cell' ? 'cells' : top}/${bottom}`;
  return unitDef(compound) ? compound : undefined;
}

/** The kind of a unit in any accepted spelling, or undefined if the unit is unknown. */
export function unitKind(unit: string): UnitKind | undefined {
  const canonical = normalizeUnit(unit);
  return canonical === undefined ? undefined : unitDef(canonical)?.kind;
}

// Powers of ten up to 1e22 are exact doubles, so one multiply or divide is correctly rounded;
// multiplying by 0.001 instead would add noise (1500 * 0.001 is not 1.5).
function shift10(value: number, exp: number): number {
  return exp >= 0 ? value * 10 ** exp : value / 10 ** -exp;
}

/** Drops binary noise beyond 12 significant digits (0.1 + 0.2 -> 0.3) without real rounding. */
function clean(value: number): number {
  return Number.isFinite(value) ? Number(value.toPrecision(12)) : value;
}

/**
 * Converts between two units of the same kind by a power of ten (mL -> µL, mg/mL -> µg/mL).
 * Returns undefined when the units are unknown, of different kinds, or not decimal multiples
 * of each other (temperatures, times): the caller has to decide what that means.
 */
export function convertUnit(value: number, from: string, to: string): number | undefined {
  const a = unitDef(normalizeUnit(from) ?? '?');
  const b = unitDef(normalizeUnit(to) ?? '?');
  if (!a || !b || a.kind !== b.kind) return undefined;
  if (a.kind === 'temperature' || a.kind === 'time') return normalizeUnit(from) === normalizeUnit(to) ? value : undefined;
  return clean(shift10(value, a.exp - b.exp));
}

/**
 * Extensive amounts scale with the batch: mass, volume, moles, enzyme units and counts.
 * Everything else does not: concentrations, %, x-fold, temperature, pH, normality, speeds,
 * times, and lengths (a 35 mm dish or a 0.2 µm filter is equipment, not an amount).
 * Unknown units do not scale.
 */
export function isScalable(unit: string): boolean {
  const kind = unitKind(unit);
  return kind === 'volume' || kind === 'mass' || kind === 'amount' || kind === 'enzyme' || kind === 'count';
}

/** Units a value may move between to stay readable, smallest first. Enzyme units and counts stay put. */
const LADDERS: Partial<Record<UnitKind, string[]>> = {
  volume: ['nL', 'µL', 'mL', 'L'],
  mass: ['pg', 'ng', 'µg', 'mg', 'g', 'kg'],
  amount: ['pmol', 'nmol', 'µmol', 'mmol', 'mol'],
  molar: ['pM', 'nM', 'µM', 'mM', 'M'],
  massConc: ['pg/mL', 'ng/mL', 'µg/mL', 'mg/mL'],
};

/**
 * Moves a quantity to the largest unit of its kind in which it is at least 1 as displayed
 * (0.25 mL -> 250 µL, 1500 µL -> 1.5 mL, 999.96 µL -> 1 mL because that is what four
 * significant figures show). Works for amounts and for molar and per-mL mass concentrations;
 * a unit outside those ladders (g/L, % w/v, U, °C) is returned as it is.
 */
export function readableQuantity(q: Quantity): Quantity {
  const unit = normalizeUnit(q.unit);
  const def = unit === undefined ? undefined : unitDef(unit);
  const ladder = def && LADDERS[def.kind];
  if (unit === undefined || !def || !ladder || !ladder.includes(unit) || !Number.isFinite(q.value) || q.value === 0) {
    return { value: q.value, unit: unit ?? q.unit };
  }
  for (let i = ladder.length - 1; i >= 0; i--) {
    const value = clean(shift10(q.value, def.exp - unitDef(ladder[i])!.exp));
    if (i === 0 || Math.abs(roundSig(value, 4)) >= 1) return { value, unit: ladder[i] };
  }
  return { value: q.value, unit };
}

/**
 * Multiplies an amount and moves it to the most readable unit of its family:
 * 0.5 mL x 0.5 -> 250 µL, 1500 µL -> 1.5 mL, 0.0008 g -> 800 µg, 2500 mL -> 2.5 L.
 * The value keeps its precision (binary noise removed); rounding is formatQuantity's job.
 * Non-scalable and unknown units come back unchanged, and so does everything when the
 * factor is not a positive finite number or the product overflows: an unusable factor must
 * not turn a recipe into zeros, NaN or Infinity on the glasses.
 */
export function scaleQuantity(q: Quantity, factor: number): Quantity {
  const usable = Number.isFinite(factor) && factor > 0 && Number.isFinite(q.value * factor);
  if (!usable || !isScalable(q.unit)) return { value: q.value, unit: q.unit };
  return readableQuantity({ value: clean(q.value * factor), unit: q.unit });
}

interface Rounded {
  /** Exactly `sig` digits, no sign, no point. */
  digits: string;
  /** Decimal exponent of the first digit: 1234 -> 3, 0.012 -> -2. */
  exp: number;
}

/**
 * Decimal rounding, half away from zero, on the value as a person would write it. The
 * native toPrecision rounds the binary value, which turns 1.2345 into 1.234 because the
 * double is a hair below; someone checking by hand expects 1.235.
 */
function roundDigits(value: number, sig: number): Rounded {
  const [mantissa, exponent] = Math.abs(value).toExponential(11).split('e');
  let exp = Number(exponent);
  let whole = Math.round(Number(`${mantissa}e${sig - 1}`));
  if (whole >= 10 ** sig) {
    // 9.9996 rounds up into the next decade.
    whole /= 10;
    exp += 1;
  }
  return { digits: String(whole), exp };
}

function roundSig(value: number, sig: number): number {
  if (!Number.isFinite(value) || value === 0) return value;
  const { digits, exp } = roundDigits(value, sig);
  return Math.sign(value) * Number(`${digits}e${exp - sig + 1}`);
}

/**
 * A number for the display: `sig` significant figures at most (default 4), rounded half
 * up, no trailing zeros, no exponent letters. Plain decimals from 0.0001 up to `sciFrom`
 * (default one million); outside that "1.25 × 10^6", written with a caret because the
 * glasses font has no superscript minus. Thousands separators are never produced: "1,500"
 * reads as one and a half to half of Europe. Non-finite input gives "?" rather than "NaN".
 */
export function formatNumber(value: number, options: { sig?: number; sciFrom?: number } = {}): string {
  if (!Number.isFinite(value)) return '?';
  if (value === 0) return '0';
  const sig = Math.min(Math.max(Math.round(options.sig ?? 4), 1), 12);
  const { digits, exp } = roundDigits(value, sig);
  const sign = value < 0 ? '-' : '';
  const stripped = digits.replace(/0+$/, '');

  if (exp < -4 || Number(`${digits}e${exp - sig + 1}`) >= (options.sciFrom ?? 1e6)) {
    const mantissa = stripped.length > 1 ? `${stripped[0]}.${stripped.slice(1)}` : stripped;
    return `${sign}${mantissa} × 10^${exp}`;
  }
  const point = exp + 1;
  if (point >= digits.length) return `${sign}${digits}${'0'.repeat(point - digits.length)}`;
  const whole = point > 0 ? digits.slice(0, point) : '0';
  const fraction = (point > 0 ? digits.slice(point) : '0'.repeat(-point) + digits).replace(/0+$/, '');
  return fraction ? `${sign}${whole}.${fraction}` : `${sign}${whole}`;
}

/**
 * Puts a formatted number and a unit together the way they are written at the bench:
 * "1.5 mL", "70%", "4% w/v", "10x", "pH 7.4", "2 vials" / "1 vial", "12" for a bare count.
 * `value` is only used to choose singular or plural for count nouns.
 */
export function attachUnit(number: string, unit: string, value?: number): string {
  const canonical = normalizeUnit(unit) ?? unit.trim();
  if (canonical === '') return number;
  if (canonical === 'x' || canonical.startsWith('%')) return `${number}${canonical}`;
  if (canonical === 'pH') return `pH ${number}`;
  const plural = COUNT_NOUNS.get(canonical);
  if (plural !== undefined) return `${number} ${value === 1 ? canonical : plural}`;
  return `${number} ${canonical}`;
}

const SUPERSCRIPT_DIGITS = '⁰¹²³⁴⁵⁶⁷⁸⁹';

/**
 * A leading number: digits, an optional decimal part, an optional power of ten ("1e6",
 * "2 × 10^5", "2 x 10⁵"). A comma is accepted only as a thousands separator in the strict
 * US form ("1,000", "12,500.5"), which is how these protocols are written; "1,5" or "0,25"
 * could be a decimal comma or a typo, so it is refused rather than read either way.
 */
const NUMBER = new RegExp(
  '^([-\\u2212])?((?:\\d{1,3}(?:,\\d{3})+(?!\\d)|\\d+)(?:\\.\\d+)?|\\.\\d+)'
  + `(?:\\s*[x×]\\s*10(?:\\^([-\\u2212]?\\d+)|(\\u207b?[${SUPERSCRIPT_DIGITS}]+))|[eE]([-+]?\\d+))?`,
);

interface NumberReading {
  value: number;
  /** The number exactly as written, sign and separators included. */
  digits: string;
}

function readNumber(text: string): NumberReading | undefined {
  const match = NUMBER.exec(text);
  if (!match) return undefined;
  let exponent = '0';
  if (match[3] !== undefined) exponent = match[3];
  else if (match[4] !== undefined) {
    exponent = [...match[4]].map((ch) => (ch === '\u207b' ? '-' : String(SUPERSCRIPT_DIGITS.indexOf(ch)))).join('');
  } else if (match[5] !== undefined) exponent = match[5];
  const mantissa = match[2].replace(/,/g, '');
  const value = Number(`${match[1] ? '-' : ''}${mantissa.startsWith('.') ? '0' : ''}${mantissa}e${exponent.replace('\u2212', '-')}`);
  // Too large or too small for a double: better not a quantity than Infinity or a silent zero.
  if (!Number.isFinite(value) || (value === 0 && /[1-9]/.test(mantissa))) return undefined;
  return { value, digits: match[0] };
}

const PERCENT_UNIT = /^(?:%|percent(?![A-Za-z]))(?:\s*\(?(?:w\/v|v\/v|w\/w)\)?)?(?![\p{L}\p{N}])/iu;
const RCF_UNIT = /^[x×]\s?g(?![\p{L}\p{N}/])/u;
const DEGREE_UNIT = /^deg\s?[CF](?![\p{L}\p{N}])/u;
// A unit is one word: it ends at white space or at punctuation that cannot be part of a unit.
// A hyphen is part of the word, so "5 L-glutamine" and "35-mm" are not five litres or 35 mm.
const UNIT_WORD = /^[^\s,;:()[\]{}]+/;

/** The unit at the start of `text`, and how many characters it takes up. */
function readUnit(text: string): { unit: string; length: number } | undefined {
  for (const special of [PERCENT_UNIT, RCF_UNIT, DEGREE_UNIT]) {
    const match = special.exec(text);
    const unit = match ? normalizeUnit(match[0]) : undefined;
    if (match && unit !== undefined) return { unit, length: match[0].length };
  }
  const word = UNIT_WORD.exec(text)?.[0].replace(/[.!?]+$/, '');
  if (!word) return undefined;
  const unit = normalizeUnit(word);
  return unit ? { unit, length: word.length } : undefined;
}

interface Reading extends NumberReading {
  unit: string;
  rest: string;
}

function readQuantity(text: string): Reading | undefined {
  if (typeof text !== 'string') return undefined;
  const number = readNumber(text.trimStart());
  if (!number) return undefined;
  const after = text.trimStart().slice(number.digits.length);
  if (after.trim() === '') return { ...number, unit: '', rest: '' };
  const found = readUnit(after.trimStart());
  if (!found) return undefined;
  const rest = after.trimStart().slice(found.length).trim();
  // "3 × 1 mL aliquots" is a multiplication, not a three-fold concentrate.
  if (found.unit === 'x' && /^\d/.test(rest)) return undefined;
  return { ...number, unit: found.unit, rest };
}

/**
 * Reads a quantity at the start of a line and returns what follows it:
 * "400 mL ultrafiltered water" -> 400 mL + "ultrafiltered water";
 * "7 uL of 0.1 N NaOH" -> 7 µL + "of 0.1 N NaOH"; "1,000 mL" -> 1000 mL; "12" -> a bare count.
 *
 * Returns undefined when the text does not start with a number ("Confirmed L-cysteine per
 * SOP"), when the number is a range ("2-3 drops") or has an ambiguous comma ("1,5 mL"), and
 * when the word after the number is not a known unit ("4 Nunc bottles", "5 mL/well",
 * "5 L-glutamine"). The countable nouns that do count as units are listed in COUNT_NOUNS.
 */
export function parseQuantity(text: string): { quantity: Quantity; rest: string } | undefined {
  const reading = readQuantity(text);
  return reading && { quantity: { value: reading.value, unit: reading.unit }, rest: reading.rest };
}

function sameValue(a: number, b: number): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return a === b || Math.abs(a - b) <= 1e-12 * Math.max(Math.abs(a), Math.abs(b));
}

/**
 * "1.5 mL", "250 µL", "0.24 g". The rules, in full:
 * 1. If `original` (the author's text for this quantity, e.g. "3.0 g") is the same value in
 *    the same unit, the author's digits are kept exactly: "3.0 g", "80.0 g", "1,000 mL".
 * 2. Otherwise the value is rounded to at most 4 significant figures, half up, with no
 *    trailing zeros and no floating-point noise: 0.1 + 0.2 -> "0.3", 3.0 g doubled -> "6 g".
 * 3. The unit is always the canonical symbol with one space ("7 uL" -> "7 µL"); %, x-fold,
 *    pH and count nouns follow attachUnit.
 * The unit is never changed here: choosing mL over µL is scaleQuantity's decision.
 */
export function formatQuantity(q: Quantity, original?: string): string {
  const unit = normalizeUnit(q.unit) ?? q.unit;
  const source = original === undefined ? undefined : readQuantity(original);
  const kept = source && source.rest === '' && source.unit === unit && sameValue(source.value, q.value) ? source.digits : undefined;
  return attachUnit(kept ?? formatNumber(q.value), unit, q.value);
}

const RANGE_SEPARATOR = /^\s*(?:[-\u2013\u2014]|to(?=\s))\s*/;

/** "2-3 mL", "300–500 µL", "2 to 3 drops": two numbers sharing one unit, the lower first. */
function readRange(text: string): { low: NumberReading; separator: string; high: Reading } | undefined {
  const trimmed = text.trim();
  const low = readNumber(trimmed);
  if (!low) return undefined;
  const separator = RANGE_SEPARATOR.exec(trimmed.slice(low.digits.length))?.[0];
  if (!separator) return undefined;
  const high = readQuantity(trimmed.slice(low.digits.length + separator.length));
  if (!high || high.rest !== '' || !(low.value < high.value)) return undefined;
  return { low, separator, high };
}

function scaleGroup(inner: string, factor: number): string | undefined {
  const single = readQuantity(inner);
  if (single && single.rest === '') {
    const quantity = { value: single.value, unit: single.unit };
    return formatQuantity(factor === 1 ? quantity : scaleQuantity(quantity, factor), inner);
  }
  const range = readRange(inner);
  if (!range) return undefined;
  const { low, separator, high } = range;
  if (factor === 1 || !isScalable(high.unit) || !Number.isFinite(high.value * factor)) {
    return `${low.digits}${separator}${attachUnit(high.digits, high.unit)}`;
  }
  // Both ends are shown in the unit that suits the upper one, so the range still reads as one.
  const upper = scaleQuantity({ value: high.value, unit: high.unit }, factor);
  const lower = convertUnit(low.value * factor, high.unit, upper.unit) ?? low.value * factor;
  return `${formatNumber(lower)}${separator}${attachUnit(formatNumber(upper.value), upper.unit)}`;
}

/**
 * Scales the amounts an author marked with braces: "Bring to {500 mL} with water" at 0.5
 * -> "Bring to 250 mL with water". The braces are removed and the quantity is written as
 * formatQuantity writes it, so at factor 1 the author's digits survive untouched
 * ("{3.0 g}" -> "3.0 g") and a marked concentration ("{5 mM}") never changes at any factor.
 * A marked range scales at both ends ("{300–500 µL}" x4 -> "1.2–2 mL").
 *
 * A group counts only if a quantity is all it holds. Anything else in braces ("{optional}",
 * "{500 mL water}", "{2 Nunc bottles}", "{}") is left exactly as written, braces included:
 * visible braces tell the author the mark was not understood, which is safer than scaling
 * half of it. Braces do not nest: in "{{5 mL}}" the inner pair is the group and the outer
 * braces stay. Text outside braces is never touched.
 *
 * A factor that is not a positive finite number scales nothing (same as factor 1). Never throws.
 */
export function scaleText(text: string, factor: number): string {
  const source = typeof text === 'string' ? text : String(text ?? '');
  const usable = typeof factor === 'number' && Number.isFinite(factor) && factor > 0 ? factor : 1;
  try {
    return source.replace(/\{([^{}]*)\}/g, (whole, inner: string) => scaleGroup(inner, usable) ?? whole);
  } catch {
    return source;
  }
}
