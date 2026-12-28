/**
 * Bench calculators: dilution, molarity, unit conversion, centrifuge speed, cell counting,
 * enzyme units and percent solutions.
 *
 * Every function is pure and checks its units: a volume cannot be entered where a mass is
 * expected, concentrations of different kinds are not mixed, and impossible input (zero,
 * negative, NaN, a final concentration above the stock) throws a CalcError with a sentence
 * the phone can show as it is. Nothing ever returns NaN or Infinity.
 *
 * The typed functions (solveDilution, solveMolarity, convert ...) return quantities with
 * full precision; rounding to four significant figures happens only when CALCULATORS turns
 * a result into lines for the phone and the glasses. Those lines repeat the input next to
 * the answer ("Final: 10 mL at 5 mM"), because a mistyped unit is easier to spot there
 * than in a bare number.
 */
import {
  attachUnit, convertUnit, formatNumber, normalizeUnit, readableQuantity, unitKind,
  type Quantity, type UnitKind,
} from './quantity';

/** Input that cannot be computed. The message is written for the person at the bench. */
export class CalcError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CalcError';
  }
}

function fail(message: string): never {
  throw new CalcError(message);
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function finite(value: number | undefined, what: string): number {
  if (value === undefined || value === null) fail(`Enter ${what}.`);
  if (typeof value !== 'number' || Number.isNaN(value)) fail(`${capitalize(what)} is not a number.`);
  if (!Number.isFinite(value)) fail(`${capitalize(what)} must be a finite number.`);
  return value;
}

function positive(value: number | undefined, what: string): number {
  const number = finite(value, what);
  if (number <= 0) fail(`${capitalize(what)} must be greater than zero.`);
  return number;
}

/** Guards every computed value: an overflow or 0/0 must surface as an error, not as a number. */
function computed(value: number): number {
  if (!Number.isFinite(value)) fail('The result is outside the range that can be computed. Check the values.');
  return value;
}

/** The unit every value of a kind is brought to before any arithmetic. */
const BASE: Partial<Record<UnitKind, string>> = {
  volume: 'L', mass: 'g', amount: 'mol', enzyme: 'U', molar: 'M', massConc: 'g/L',
  activity: 'U/mL', specificActivity: 'U/mg', cellConc: 'cells/mL', length: 'cm', molarMass: 'g/mol',
  percent: '%', volFraction: '% v/v', massFraction: '% w/w', fold: 'x', speed: 'rpm', rcf: 'x g',
};

interface Measured {
  /** In the base unit of its kind. */
  value: number;
  kind: UnitKind;
  /** As entered, with the unit in canonical spelling. */
  given: Quantity;
}

function measure(q: Quantity | undefined, what: string, kinds: UnitKind[], expected: string): Measured {
  if (!q) fail(`Enter ${what}.`);
  const value = positive(q.value, what);
  const unit = normalizeUnit(q.unit ?? '');
  const kind = unit === undefined ? undefined : unitKind(unit);
  if (unit === undefined || kind === undefined) fail(`Unknown unit "${q.unit}" for ${what}.`);
  const base = BASE[kind];
  const inBase = base === undefined ? undefined : convertUnit(value, unit, base);
  if (!kinds.includes(kind) || inBase === undefined) {
    fail(`${capitalize(what)} must be ${expected}, not ${unit === '' ? 'a bare number' : unit}.`);
  }
  return { value: computed(inBase), kind, given: { value, unit } };
}

function fromBase(value: number, kind: UnitKind, unit: string): Quantity {
  return { value: computed(convertUnit(value, BASE[kind]!, unit) ?? Number.NaN), unit };
}

const VOLUME = 'a volume (µL, mL, L)';
const MASS = 'a mass (µg, mg, g)';

function volumeOf(q: Quantity | undefined, what: string): Measured {
  return measure(q, what, ['volume'], VOLUME);
}

function molecularWeight(mw: number | undefined): number | undefined {
  return mw === undefined ? undefined : positive(mw, 'the molecular weight');
}

/**
 * Which value to solve for: the one named, or else the only one left empty. Naming it wins,
 * so a form that still holds an old answer in that box does not get in the way.
 */
function pickUnknown<K extends string>(
  input: Partial<Record<K, unknown>>, keys: readonly K[], names: Record<K, string>, solveFor: string | undefined,
): K {
  if (solveFor !== undefined) {
    const key = keys.find((k) => k === solveFor);
    if (key === undefined) fail(`Cannot solve for "${solveFor}".`);
    return key;
  }
  const missing = keys.filter((k) => input[k] === undefined);
  if (missing.length === 1) return missing[0];
  const all = keys.map((k) => names[k]).join(', ');
  fail(missing.length === 0 ? `Leave one value empty to solve for it: ${all}.` : `Enter all but one of: ${all}.`);
}

// ---------------------------------------------------------------------------------------
// Dilution: C1 · V1 = C2 · V2
// ---------------------------------------------------------------------------------------

export type DilutionKey = 'stockConc' | 'stockVolume' | 'finalConc' | 'finalVolume';

export interface DilutionInput {
  stockConc?: Quantity;
  stockVolume?: Quantity;
  finalConc?: Quantity;
  finalVolume?: Quantity;
  /** g/mol. Only needed to combine a molar concentration with a mass-per-volume one. */
  mw?: number;
}

export interface DilutionResult {
  solvedFor: DilutionKey;
  stockConc: Quantity;
  stockVolume: Quantity;
  finalConc: Quantity;
  finalVolume: Quantity;
  /** V2 − V1: what to add to the stock. */
  diluentVolume: Quantity;
  /** C1 / C2, e.g. 40 for a 40-fold dilution. */
  factor: number;
}

const DILUTION_KEYS: readonly DilutionKey[] = ['stockConc', 'stockVolume', 'finalConc', 'finalVolume'];
const DILUTION_NAMES: Record<DilutionKey, string> = {
  stockConc: 'stock concentration', stockVolume: 'stock volume',
  finalConc: 'final concentration', finalVolume: 'final volume',
};

/** Anything C1·V1 = C2·V2 holds for. A plain % only dilutes into a plain %: its basis is not stated. */
const CONCENTRATIONS: UnitKind[] = [
  'molar', 'massConc', 'percent', 'volFraction', 'massFraction', 'fold', 'activity', 'cellConc',
];
const CONCENTRATION = 'a concentration (mM, mg/mL, %, x, U/mL ...)';

/** Both concentrations in one unit, or the reason they cannot be compared. */
function commonBasis(a: Measured, b: Measured, mw: number | undefined): [number, number] {
  if (a.kind === b.kind) return [a.value, b.value];
  const kinds = [a.kind, b.kind];
  if (!kinds.includes('molar') || !kinds.includes('massConc')) {
    fail(`${a.given.unit} and ${b.given.unit} are different kinds of concentration and cannot be combined.`);
  }
  if (mw === undefined) {
    fail(`${a.given.unit} and ${b.given.unit} can only be combined with the molecular weight. Enter the MW.`);
  }
  // g/L ÷ g/mol = mol/L
  const molar = (m: Measured) => (m.kind === 'molar' ? m.value : m.value / mw);
  return [molar(a), molar(b)];
}

/**
 * Solves C1·V1 = C2·V2 for the value named in `solveFor`, or for the one left out.
 * A volume answer comes back in its most readable unit; a concentration answer in the unit
 * family of the other concentration (1 mg/mL diluted ten-fold is 100 µg/mL). Refuses a final
 * concentration above the stock, and a stock volume above the final volume.
 */
export function solveDilution(input: DilutionInput, solveFor?: DilutionKey): DilutionResult {
  const unknown = pickUnknown(input, DILUTION_KEYS, DILUTION_NAMES, solveFor);
  const mw = molecularWeight(input.mw);
  const conc = (key: 'stockConc' | 'finalConc') => (
    unknown === key ? undefined : measure(input[key], `the ${DILUTION_NAMES[key]}`, CONCENTRATIONS, CONCENTRATION)
  );
  const vol = (key: 'stockVolume' | 'finalVolume') => (
    unknown === key ? undefined : volumeOf(input[key], `the ${DILUTION_NAMES[key]}`)
  );
  const c1 = conc('stockConc');
  const c2 = conc('finalConc');
  const v1 = vol('stockVolume');
  const v2 = vol('finalVolume');

  let stockLitres: number;
  let finalLitres: number;
  let stockConc: Quantity;
  let finalConc: Quantity;
  let factor: number;
  if (c1 && c2) {
    // One volume is unknown: V1 = V2 · C2/C1, or V2 = V1 · C1/C2.
    const [stock, final] = commonBasis(c1, c2, mw);
    if (final > stock) {
      fail(`The final concentration (${echo(c2.given)}) is above the stock (${echo(c1.given)}). Diluting cannot concentrate.`);
    }
    factor = computed(stock / final);
    stockLitres = v1 ? v1.value : computed(v2!.value / factor);
    finalLitres = v2 ? v2.value : computed(v1!.value * factor);
    stockConc = c1.given;
    finalConc = c2.given;
  } else {
    // One concentration is unknown: C2 = C1 · V1/V2, or C1 = C2 · V2/V1.
    const known = (c1 ?? c2)!;
    stockLitres = v1!.value;
    finalLitres = v2!.value;
    if (stockLitres > finalLitres) {
      fail(`The stock volume (${echo(v1!.given)}) is larger than the final volume (${echo(v2!.given)}).`);
    }
    factor = computed(finalLitres / stockLitres);
    const solved = readableQuantity(fromBase(c1 ? known.value / factor : known.value * factor, known.kind, known.given.unit));
    stockConc = c1 ? known.given : solved;
    finalConc = c1 ? solved : known.given;
  }

  // V1 = V2 gives a difference of rounding noise, not a volume.
  const gap = finalLitres - stockLitres;
  const diluent = Math.abs(gap) <= 1e-12 * finalLitres ? 0 : gap;
  const finalVolume = v2 ? v2.given : readableQuantity({ value: finalLitres, unit: 'L' });
  return {
    solvedFor: unknown,
    stockConc,
    stockVolume: v1 ? v1.given : readableQuantity({ value: stockLitres, unit: 'L' }),
    finalConc,
    finalVolume,
    diluentVolume: diluent === 0 ? { value: 0, unit: finalVolume.unit } : readableQuantity({ value: computed(diluent), unit: 'L' }),
    factor,
  };
}

// ---------------------------------------------------------------------------------------
// Molarity: mass = concentration × volume × MW
// ---------------------------------------------------------------------------------------

export type MolarityKey = 'mass' | 'concentration' | 'volume';

export interface MolarityInput {
  mass?: Quantity;
  /** Molar (needs `mw`) or mass per volume (does not). */
  concentration?: Quantity;
  volume?: Quantity;
  /** g/mol */
  mw?: number;
}

export interface MolarityResult {
  solvedFor: MolarityKey;
  mass: Quantity;
  concentration: Quantity;
  volume: Quantity;
  /** The same solution as mass per volume: a cross-check that needs no molecular weight. */
  massConcentration: Quantity;
  /** Moles of solute, when the molecular weight is known. */
  amount?: Quantity;
}

const MOLARITY_KEYS: readonly MolarityKey[] = ['mass', 'concentration', 'volume'];
const MOLARITY_NAMES: Record<MolarityKey, string> = { mass: 'mass', concentration: 'concentration', volume: 'volume' };

/**
 * Solves mass = concentration × volume × MW for the value named or left out. With a
 * mass-per-volume concentration (mg/mL, % w/v) the molecular weight drops out and is not
 * required. A solved concentration is molar when the MW is given, otherwise mass per volume.
 */
export function solveMolarity(input: MolarityInput, solveFor?: MolarityKey): MolarityResult {
  const unknown = pickUnknown(input, MOLARITY_KEYS, MOLARITY_NAMES, solveFor);
  const mw = molecularWeight(input.mw);
  const mass = unknown === 'mass' ? undefined : measure(input.mass, 'the mass', ['mass'], MASS);
  const volume = unknown === 'volume' ? undefined : volumeOf(input.volume, 'the volume');
  const conc = unknown === 'concentration'
    ? undefined
    : measure(input.concentration, 'the concentration', ['molar', 'massConc'], 'molar (mM, µM) or mass per volume (mg/mL)');

  let gramsPerLitre: number | undefined;
  if (conc) {
    if (conc.kind === 'molar' && mw === undefined) fail('A molar concentration needs the molecular weight. Enter the MW.');
    gramsPerLitre = conc.kind === 'molar' ? computed(conc.value * mw!) : conc.value;
  }
  const grams = mass ? mass.value : computed(gramsPerLitre! * volume!.value);
  const litres = volume ? volume.value : computed(grams / gramsPerLitre!);
  const perLitre = gramsPerLitre ?? computed(grams / litres);

  const result: MolarityResult = {
    solvedFor: unknown,
    mass: mass ? mass.given : readableQuantity({ value: grams, unit: 'g' }),
    volume: volume ? volume.given : readableQuantity({ value: litres, unit: 'L' }),
    concentration: conc
      ? conc.given
      : readableQuantity(mw === undefined ? { value: perLitre, unit: 'mg/mL' } : { value: computed(perLitre / mw), unit: 'M' }),
    // g/L and mg/mL are the same number.
    massConcentration: readableQuantity({ value: perLitre, unit: 'mg/mL' }),
  };
  if (mw !== undefined) result.amount = readableQuantity({ value: computed(grams / mw), unit: 'mol' });
  return result;
}

// ---------------------------------------------------------------------------------------
// Unit conversion
// ---------------------------------------------------------------------------------------

const KIND_NAMES: Partial<Record<UnitKind, string>> = {
  volume: 'a volume', mass: 'a mass', amount: 'an amount of substance', molar: 'a molar concentration',
  massConc: 'a mass concentration', length: 'a length', temperature: 'a temperature', time: 'a time',
  enzyme: 'enzyme units', activity: 'an activity per volume', specificActivity: 'an activity per mass',
  percent: 'a percentage with no stated basis (w/v or v/v)', volFraction: 'a volume fraction',
  massFraction: 'a mass fraction', fold: 'an x-fold concentration', count: 'a count', cellConc: 'a cell density',
};

const SECONDS: Record<string, number> = { s: 1, min: 60, h: 3600, d: 86400 };
const ABSOLUTE_ZERO_C = -273.15;

function toKelvin(value: number, unit: string): number {
  if (unit === '°C') return value - ABSOLUTE_ZERO_C;
  if (unit === '°F') return (value - 32) * 5 / 9 - ABSOLUTE_ZERO_C;
  return value;
}

function fromKelvin(kelvin: number, unit: string): number {
  if (unit === '°C') return kelvin + ABSOLUTE_ZERO_C;
  if (unit === '°F') return (kelvin + ABSOLUTE_ZERO_C) * 9 / 5 + 32;
  return kelvin;
}

/** Removes binary noise (37.00000000000001) without rounding away real digits. */
function tidy(value: number): number {
  return Number(computed(value).toPrecision(12));
}

/**
 * Converts a quantity to another unit where that is physically meaningful: within mass,
 * volume, amount, molar concentration, mass concentration (1% w/v = 10 mg/mL), length, time
 * and temperature, and with a molecular weight (g/mol) between molar and mass concentration
 * and between mass and moles. Anything else (mL to mg, a plain % to mg/mL) is refused with
 * the reason. Only a temperature may be negative, and not below absolute zero.
 */
export function convert(q: Quantity, toUnit: string, mw?: number): Quantity {
  const value = finite(q?.value, 'the value to convert');
  const from = normalizeUnit(q.unit ?? '');
  const to = normalizeUnit(toUnit ?? '');
  const fromKind = from === undefined ? undefined : unitKind(from);
  const toKind = to === undefined ? undefined : unitKind(to);
  if (from === undefined || fromKind === undefined) fail(`Unknown unit "${q.unit}".`);
  if (to === undefined || toKind === undefined) fail(`Unknown unit "${toUnit}".`);
  if (from === '' || to === '') fail('Choose a unit to convert from and a unit to convert to.');

  if (fromKind === 'temperature' && toKind === 'temperature') {
    const kelvin = toKelvin(value, from);
    if (kelvin < -1e-9) fail(`${echo({ value, unit: from })} is below absolute zero.`);
    return { value: tidy(fromKelvin(kelvin, to)), unit: to };
  }
  if (value < 0) fail('Only a temperature can be negative.');
  if (fromKind === 'time' && toKind === 'time') return { value: tidy(value * SECONDS[from] / SECONDS[to]), unit: to };

  if (fromKind === toKind) {
    const same = convertUnit(value, from, to);
    if (same !== undefined) return { value: computed(same), unit: to };
  }
  const cross = (a: UnitKind, b: UnitKind) => (fromKind === a && toKind === b) || (fromKind === b && toKind === a);
  if (cross('molar', 'massConc') || cross('mass', 'amount')) {
    const weight = molecularWeight(mw) ?? fail(`Converting ${from} to ${to} needs the molecular weight. Enter the MW.`);
    // Mass-like side in g or g/L, mole-like side in mol or M; the MW links them either way.
    const base = convertUnit(value, from, BASE[fromKind]!)!;
    const massLike = fromKind === 'mass' || fromKind === 'massConc';
    return fromBase(tidy(massLike ? base / weight : base * weight), toKind, to);
  }
  const what = (kind: UnitKind, unit: string) => `${unit} is ${KIND_NAMES[kind] ?? `a ${kind}`}`;
  fail(`Cannot convert ${from} to ${to}: ${what(fromKind, from)}, ${what(toKind, to)}.`);
}

// ---------------------------------------------------------------------------------------
// Centrifuge: RCF = 1.118e-5 × r(cm) × rpm²
// ---------------------------------------------------------------------------------------

/** RCF per cm of rotor radius per rpm². */
export const RCF_CONSTANT = 1.118e-5;

/** Relative centrifugal force (x g) at a speed and a rotor radius in cm. */
export function rcfFromRpm(rpm: number, radiusCm: number): number {
  const speed = positive(rpm, 'the speed');
  return computed(RCF_CONSTANT * positive(radiusCm, 'the rotor radius') * speed * speed);
}

/** Speed in rpm that gives the wanted RCF (x g) at a rotor radius in cm. */
export function rpmFromRcf(rcf: number, radiusCm: number): number {
  return computed(Math.sqrt(positive(rcf, 'the RCF') / (RCF_CONSTANT * positive(radiusCm, 'the rotor radius'))));
}

// ---------------------------------------------------------------------------------------
// Cell counting
// ---------------------------------------------------------------------------------------

/** One large square of a hemocytometer is 1 mm × 1 mm × 0.1 mm deep. */
export const LARGE_SQUARE_UL = 0.1;

/**
 * Cells per mL from hemocytometer counts, one number per large square:
 * mean count × dilution factor ÷ 0.1 µL, i.e. mean × dilution × 10^4.
 * The dilution factor is how much the sample was diluted before loading (2 for an equal
 * volume of trypan blue, 1 for none), so it cannot be below 1.
 */
export function cellsPerMl(counts: number[], dilutionFactor = 1): number {
  if (!Array.isArray(counts) || counts.length === 0) fail('Enter the count of at least one large square.');
  let total = 0;
  for (const count of counts) {
    if (finite(count, 'each count') < 0) fail('A count cannot be negative.');
    total += count;
  }
  const dilution = finite(dilutionFactor, 'the dilution factor');
  if (dilution < 1) fail('The dilution factor is at least 1 (2 for an equal volume of trypan blue).');
  return computed(total / counts.length * dilution * (1000 / LARGE_SQUARE_UL));
}

/** Volume of suspension that holds the wanted number of cells. */
export function volumeForCells(targetCells: number, densityPerMl: number): Quantity {
  const cells = positive(targetCells, 'the number of cells needed');
  if (finite(densityPerMl, 'the cell density') <= 0) fail('No cells were counted, so no volume can deliver them.');
  return readableQuantity({ value: computed(cells / densityPerMl), unit: 'mL' });
}

/** Number of cells in a volume of suspension (per well, per dish, or in the whole tube). */
export function cellsInVolume(densityPerMl: number, volume: Quantity): number {
  if (finite(densityPerMl, 'the cell density') < 0) fail('The cell density cannot be negative.');
  return computed(densityPerMl * volumeOf(volume, 'the volume').value * 1000);
}

// ---------------------------------------------------------------------------------------
// Enzyme units
// ---------------------------------------------------------------------------------------

export interface EnzymeInput {
  /** Units the protocol asks for, e.g. 50 U. */
  units: Quantity;
  /** Lot activity from the vial or certificate: U/mL for a liquid, U/mg for a powder. */
  activity: Quantity;
  /** For a U/mg lot dissolved in liquid: its concentration, e.g. 10 mg/mL. */
  stockConc?: Quantity;
}

export interface EnzymeResult {
  /** Volume to pipette. Absent for a U/mg lot with no stock concentration. */
  volume?: Quantity;
  /** Mass of enzyme that holds the units. Only for a U/mg lot. */
  mass?: Quantity;
  /** Activity of the liquid, when it had to be worked out from U/mg × mg/mL. */
  activityPerMl?: Quantity;
}

/**
 * How much of an enzyme lot holds the required units: units ÷ activity. A U/mL lot gives a
 * volume; a U/mg lot gives a mass, and a volume too when the stock's mg/mL is known.
 */
export function enzymeAmount(input: EnzymeInput): EnzymeResult {
  const units = measure(input?.units, 'the units needed', ['enzyme'], 'in enzyme units (U)');
  const activity = measure(input?.activity, 'the lot activity', ['activity', 'specificActivity'], 'in U/mL or U/mg');
  const volume = (perMl: number) => readableQuantity({ value: computed(units.value / perMl), unit: 'mL' });
  if (activity.kind === 'activity') return { volume: volume(activity.value) };

  const result: EnzymeResult = { mass: readableQuantity({ value: computed(units.value / activity.value), unit: 'mg' }) };
  if (input.stockConc !== undefined) {
    // mg/mL and g/L are the same number.
    const stock = measure(input.stockConc, 'the stock concentration', ['massConc'], 'a mass per volume (mg/mL)');
    const perMl = computed(activity.value * stock.value);
    result.activityPerMl = { value: perMl, unit: 'U/mL' };
    result.volume = volume(perMl);
  }
  return result;
}

// ---------------------------------------------------------------------------------------
// Percent solutions
// ---------------------------------------------------------------------------------------

export interface PercentResult {
  basis: 'w/v' | 'v/v';
  /** Grams to weigh (w/v) or volume of the liquid to measure (v/v). */
  solute: Quantity;
  finalVolume: Quantity;
  /** v/v only: final volume minus solute. Approximate, since volumes of liquids do not add exactly. */
  diluentVolume?: Quantity;
}

/**
 * What goes into a percent solution of a given final volume. % w/v is grams per 100 mL;
 * % v/v is mL per 100 mL and cannot exceed 100. A plain % is refused: the basis decides
 * whether the answer is a mass or a volume.
 */
export function percentSolution(percent: Quantity, finalVolume: Quantity): PercentResult {
  const unit = normalizeUnit(percent?.unit ?? '');
  if (unit !== '% w/v' && unit !== '% v/v') fail('Choose % w/v (a solid, weighed) or % v/v (a liquid, measured).');
  const value = positive(percent.value, 'the percentage');
  const volume = volumeOf(finalVolume, 'the final volume');
  if (unit === '% w/v') {
    // g per 100 mL = 10 g per L
    return { basis: 'w/v', solute: readableQuantity({ value: computed(value * 10 * volume.value), unit: 'g' }), finalVolume: volume.given };
  }
  if (value > 100) fail('A % v/v solution cannot be above 100%.');
  const soluteLitres = computed(value / 100 * volume.value);
  const rest = volume.value - soluteLitres;
  return {
    basis: 'v/v',
    solute: readableQuantity({ value: soluteLitres, unit: 'L' }),
    finalVolume: volume.given,
    diluentVolume: Math.abs(rest) <= 1e-12 * volume.value ? { value: 0, unit: volume.given.unit } : readableQuantity({ value: rest, unit: 'L' }),
  };
}

// ---------------------------------------------------------------------------------------
// Registry: every calculator described for a phone form
// ---------------------------------------------------------------------------------------

export interface CalcField {
  key: string;
  label: string;
  unitChoices?: string[];
  defaultUnit?: string;
  optional?: boolean;
  hint?: string;
}

/** A finished line, formatted with units. `label: value` is at most 40 characters, one line on the glasses. */
export interface CalcResultLine {
  label: string;
  value: string;
}

export interface Calculator {
  id: string;
  title: string;
  description: string;
  fields: CalcField[];
  /** When the user picks which quantity is unknown. */
  solveFor?: { key: string; label: string }[];
  compute(input: Record<string, { value: number; unit?: string } | undefined>, solveFor?: string): CalcResultLine[];
}

type CalcInput = Record<string, { value: number; unit?: string } | undefined>;

const MAX_LINE = 40;

function line(label: string, value: string): CalcResultLine {
  return { label, value };
}

function fits(label: string, value: string): boolean {
  return label.length + 2 + value.length <= MAX_LINE;
}

/** "Final: 10 mL at 5 mM" on one line when it fits the glasses, otherwise as two lines. */
function pair(label: string, first: string, joiner: string, second: string, secondLabel: string): CalcResultLine[] {
  const joined = `${first} ${joiner} ${second}`;
  return fits(label, joined) ? [line(label, joined)] : [line(label, first), line(secondLabel, second)];
}

/** The first wording that fits the line; the last one is the fallback and is kept short. */
function fitted(label: string, ...wordings: string[]): CalcResultLine {
  return line(label, wordings.find((value) => fits(label, value)) ?? wordings[wordings.length - 1]);
}

/** Working is shown only when it fits: it supports the answer, it is not the answer. */
function working(label: string, value: string): CalcResultLine[] {
  return fits(label, value) ? [line(label, value)] : [];
}

/** A computed value: four significant figures, half up. */
function show(q: Quantity): string {
  return attachUnit(formatNumber(q.value), q.unit, q.value);
}

/** A value the user entered: repeated with the digits they gave (up to 8), not rounded to 4. */
function echo(q: Quantity): string {
  return attachUnit(formatNumber(q.value, { sig: 8 }), q.unit, q.value);
}

/** Cell numbers are written as powers of ten from 10^4 up, as on a counting sheet. */
function cells(value: number): string {
  return formatNumber(value, { sciFrom: 1e4 });
}

const VOLUME_UNITS = ['µL', 'mL', 'L'];
const CONCENTRATION_UNITS = [
  'M', 'mM', 'µM', 'nM', 'mg/mL', 'µg/mL', 'ng/µL', 'ng/mL', 'g/L', '% w/v', '% v/v', '%', 'x', 'U/mL',
];
const MW_FIELD: CalcField = {
  key: 'mw', label: 'Molecular weight', unitChoices: ['g/mol', 'kDa'], defaultUnit: 'g/mol', optional: true,
};

/**
 * The form's entry for a field as a quantity, with the field's default unit filled in.
 * A missing entry or a missing value is an empty box. NaN is not: it means something was
 * typed that is not a number, and that is reported rather than taken for the unknown.
 */
function entered(input: CalcInput, field: CalcField): Quantity | undefined {
  const entry = input?.[field.key];
  if (entry === undefined || entry === null || entry.value === undefined || entry.value === null) return undefined;
  return { value: entry.value, unit: entry.unit || field.defaultUnit || '' };
}

function reader(fields: CalcField[], input: CalcInput): (key: string) => Quantity | undefined {
  return (key) => {
    const field = fields.find((f) => f.key === key);
    return field ? entered(input, field) : undefined;
  };
}

function mwOf(q: Quantity | undefined): number | undefined {
  return q === undefined ? undefined : measure(q, 'the molecular weight', ['molarMass'], 'in g/mol or kDa').value;
}

function mwLine(mw: number | undefined): CalcResultLine[] {
  return mw === undefined ? [] : [line('MW', `${formatNumber(mw, { sig: 8 })} g/mol`)];
}

const DILUTION_FIELDS: CalcField[] = [
  { key: 'stockConc', label: 'Stock concentration', unitChoices: CONCENTRATION_UNITS, defaultUnit: 'mM' },
  { key: 'stockVolume', label: 'Stock volume', unitChoices: VOLUME_UNITS, defaultUnit: 'µL' },
  { key: 'finalConc', label: 'Final concentration', unitChoices: CONCENTRATION_UNITS, defaultUnit: 'mM' },
  { key: 'finalVolume', label: 'Final volume', unitChoices: VOLUME_UNITS, defaultUnit: 'mL' },
  { ...MW_FIELD, hint: 'Only to combine molar with mass-per-volume units' },
];

function computeDilution(input: CalcInput, solveFor?: string): CalcResultLine[] {
  const get = reader(DILUTION_FIELDS, input);
  const given: DilutionInput = {
    stockConc: get('stockConc'), stockVolume: get('stockVolume'), finalConc: get('finalConc'), finalVolume: get('finalVolume'),
  };
  const unknown = pickUnknown(given, DILUTION_KEYS, DILUTION_NAMES, solveFor);
  const mw = mwOf(get('mw'));
  const r = solveDilution({ ...given, [unknown]: undefined, mw }, unknown);
  const text = (key: DilutionKey) => (key === unknown ? show(r[key]) : echo(r[key]));
  const mixed = unitKind(r.stockConc.unit) !== unitKind(r.finalConc.unit);
  return [
    ...pair('Stock', text('stockVolume'), 'of', text('stockConc'), 'Stock conc.'),
    line('Diluent', show(r.diluentVolume)),
    ...pair('Final', text('finalVolume'), 'at', text('finalConc'), 'Final conc.'),
    line('Dilution', `${formatNumber(r.factor)}-fold`),
    ...(mixed ? mwLine(mw) : []),
  ];
}

const MOLARITY_FIELDS: CalcField[] = [
  { key: 'mass', label: 'Mass', unitChoices: ['µg', 'mg', 'g', 'kg'], defaultUnit: 'mg' },
  {
    key: 'concentration', label: 'Concentration', defaultUnit: 'mM',
    unitChoices: ['M', 'mM', 'µM', 'nM', 'mg/mL', 'µg/mL', 'g/L', '% w/v'],
  },
  { key: 'volume', label: 'Volume', unitChoices: VOLUME_UNITS, defaultUnit: 'mL' },
  { ...MW_FIELD, hint: 'Needed for molar units' },
];

function computeMolarity(input: CalcInput, solveFor?: string): CalcResultLine[] {
  const get = reader(MOLARITY_FIELDS, input);
  const given: MolarityInput = { mass: get('mass'), concentration: get('concentration'), volume: get('volume') };
  const unknown = pickUnknown(given, MOLARITY_KEYS, MOLARITY_NAMES, solveFor);
  const mw = mwOf(get('mw'));
  const r = solveMolarity({ ...given, [unknown]: undefined, mw }, unknown);
  const amount = r.amount ? [line('Amount', show(r.amount))] : [];
  if (unknown === 'mass') {
    return [
      line('Weigh', show(r.mass)),
      ...pair('For', echo(r.volume), 'at', echo(r.concentration), 'Concentration'),
      ...mwLine(mw), ...amount,
    ];
  }
  if (unknown === 'volume') {
    return [
      line('Volume', show(r.volume)),
      ...pair('From', echo(r.mass), 'at', echo(r.concentration), 'Concentration'),
      ...mwLine(mw), ...amount,
    ];
  }
  return [
    line('Concentration', show(r.concentration)),
    ...pair('From', echo(r.mass), 'in', echo(r.volume), 'Volume'),
    ...mwLine(mw),
    // Without a MW the answer already is the mass concentration.
    ...(mw === undefined ? [] : [line('Same as', show(r.massConcentration))]),
    ...amount,
  ];
}

/** Units offered by the converter, by kind. Molar and mass concentration, and mass and moles, pair up through the MW. */
const CONVERT_GROUPS: Partial<Record<UnitKind, string[]>> = {
  mass: ['kg', 'g', 'mg', 'µg', 'ng', 'pg'],
  volume: ['L', 'mL', 'µL', 'nL'],
  molar: ['M', 'mM', 'µM', 'nM', 'pM'],
  massConc: ['g/L', 'mg/mL', 'µg/mL', 'ng/µL', 'µg/µL', 'ng/mL', '% w/v'],
  amount: ['mol', 'mmol', 'µmol', 'nmol', 'pmol'],
  length: ['m', 'cm', 'mm', 'µm', 'nm'],
  temperature: ['°C', '°F', 'K'],
};
const CROSS_KIND: Partial<Record<UnitKind, UnitKind>> = { molar: 'massConc', massConc: 'molar', mass: 'amount', amount: 'mass' };
const CONVERT_UNITS = Object.values(CONVERT_GROUPS).flatMap((units) => units ?? []);

const CONVERT_FIELDS: CalcField[] = [
  { key: 'value', label: 'Value', unitChoices: CONVERT_UNITS, defaultUnit: 'mg/mL' },
  {
    key: 'to', label: 'Convert to', unitChoices: CONVERT_UNITS, optional: true,
    hint: 'Only the unit is used. Leave empty to see every matching unit.',
  },
  { ...MW_FIELD, hint: 'For molar to mass per volume, or mass to moles' },
];

/** Significant figures in a number as typed: 20.97 -> 4, 123456 -> 6. */
function typedFigures(value: number): number {
  return value.toExponential().split('e')[0].replace(/\D/g, '').length;
}

function computeConvert(input: CalcInput): CalcResultLine[] {
  const get = reader(CONVERT_FIELDS, input);
  const from = get('value') ?? fail('Enter the value to convert.');
  const value = finite(from.value, 'the value to convert');
  const unit = normalizeUnit(from.unit) ?? fail(`Unknown unit "${from.unit}".`);
  const kind = unitKind(unit) ?? fail(`Unknown unit "${from.unit}".`);
  const mw = mwOf(get('mw'));
  // A conversion is exact, so it keeps the digits that were typed; a temperature is given to 0.01.
  const sig = Math.min(Math.max(typedFigures(value), 4), 8);
  const text = (q: Quantity) => {
    const number = unitKind(q.unit) === 'temperature'
      ? formatNumber(Number(q.value.toFixed(2)), { sig: 8 })
      : formatNumber(q.value, { sig: unitKind(q.unit) === kind ? sig : 4 });
    return attachUnit(number, q.unit, q.value);
  };
  const source = line('From', echo({ value, unit }));

  const target = input?.to?.unit;
  if (target) {
    const result = convert({ value, unit }, target, mw);
    return [line('Result', text(result)), source, ...(unitKind(result.unit) === kind ? [] : mwLine(mw))];
  }

  const crossKind = mw === undefined ? undefined : CROSS_KIND[kind];
  const candidates = [...(CONVERT_GROUPS[kind] ?? []), ...(crossKind ? CONVERT_GROUPS[crossKind] ?? [] : [])]
    .filter((candidate) => candidate !== unit);
  if (candidates.length === 0) fail(`Choose the unit to convert ${unit === '' ? 'the value' : unit} to.`);
  const results = candidates.map((candidate) => convert({ value, unit }, candidate, mw));
  // Units that would need a power of ten to print are noise in a list; with nothing else, show them all.
  const readable = results.filter((q) => kind === 'temperature' || q.value === 0 || (Math.abs(q.value) >= 1e-4 && Math.abs(q.value) < 1e6));
  const listed = readable.length > 0 ? readable : results;
  return [
    line('Value', echo({ value, unit })),
    ...listed.map((q) => line('Equals', text(q))),
    ...(listed.some((q) => unitKind(q.unit) !== kind) ? mwLine(mw) : []),
  ];
}

const CENTRIFUGE_FIELDS: CalcField[] = [
  { key: 'rpm', label: 'Speed', unitChoices: ['rpm'], defaultUnit: 'rpm' },
  { key: 'rcf', label: 'RCF', unitChoices: ['x g'], defaultUnit: 'x g' },
  {
    key: 'radius', label: 'Rotor radius', unitChoices: ['cm', 'mm'], defaultUnit: 'cm',
    hint: 'From the rotor axis to the bottom of the tube',
  },
];
type CentrifugeKey = 'rcf' | 'rpm';
const CENTRIFUGE_KEYS: readonly CentrifugeKey[] = ['rcf', 'rpm'];
const CENTRIFUGE_NAMES: Record<CentrifugeKey, string> = { rcf: 'RCF', rpm: 'speed' };

/** A rotor is set in whole rpm and a force is quoted in whole x g: decimals there are false precision. */
function wholeAbove100(value: number): number {
  return value >= 100 ? Math.round(value) : value;
}

function computeCentrifuge(input: CalcInput, solveFor?: string): CalcResultLine[] {
  const get = reader(CENTRIFUGE_FIELDS, input);
  const unknown = pickUnknown({ rcf: get('rcf'), rpm: get('rpm') }, CENTRIFUGE_KEYS, CENTRIFUGE_NAMES, solveFor);
  const radius = measure(get('radius'), 'the rotor radius', ['length'], 'a length (cm or mm)');
  const at = `r = ${echo({ value: radius.value, unit: 'cm' })}`;
  const formula = working('Formula', '1.118 × 10^-5 × r(cm) × rpm²');
  if (unknown === 'rcf') {
    const rpm = measure(get('rpm'), 'the speed', ['speed'], 'in rpm');
    const rcf = rcfFromRpm(rpm.value, radius.value);
    return [
      line('RCF', show({ value: wholeAbove100(rcf), unit: 'x g' })),
      ...pair('From', echo(rpm.given), 'at', at, 'Radius'),
      ...formula,
    ];
  }
  const rcf = measure(get('rcf'), 'the RCF', ['rcf'], 'in x g');
  const rpm = rpmFromRcf(rcf.value, radius.value);
  return [
    line('Speed', show({ value: wholeAbove100(rpm), unit: 'rpm' })),
    ...pair('For', echo(rcf.given), 'at', at, 'Radius'),
    ...formula,
  ];
}

const SQUARE_KEYS = ['sq1', 'sq2', 'sq3', 'sq4', 'sq5'];
const CELLS_FIELDS: CalcField[] = [
  ...SQUARE_KEYS.map((key, i): CalcField => ({
    key, label: `Square ${i + 1}`, optional: i > 0,
    ...(i === 0 ? { hint: 'Cells in each large square counted (1 mm², 0.1 µL)' } : {}),
  })),
  { key: 'dilution', label: 'Dilution factor', optional: true, hint: '2 for an equal volume of trypan blue; empty = 1' },
  { key: 'target', label: 'Cells needed', optional: true, hint: 'To get the volume that holds them' },
  { key: 'volume', label: 'Volume per well', unitChoices: ['µL', 'mL'], defaultUnit: 'µL', optional: true, hint: 'To get cells per well' },
  { key: 'suspension', label: 'Suspension volume', unitChoices: ['µL', 'mL'], defaultUnit: 'mL', optional: true, hint: 'To get the total cells in the tube' },
];

function computeCells(input: CalcInput): CalcResultLine[] {
  const get = reader(CELLS_FIELDS, input);
  const counts = SQUARE_KEYS.map(get).filter((q): q is Quantity => q !== undefined).map((q) => q.value);
  const dilution = get('dilution')?.value ?? 1;
  const density = cellsPerMl(counts, dilution);
  const total = counts.reduce((sum, count) => sum + count, 0);
  const mean = formatNumber(total / counts.length);
  const lines = [
    line('Density', `${cells(density)} cells/mL`),
    fitted('Mean', `${mean} per square (${counts.length} square${counts.length === 1 ? '' : 's'})`, `${mean} per square`),
    ...working('Working', `${mean} × ${formatNumber(dilution)} × 10^4 per mL`),
  ];
  // Counting error is about 1/sqrt(n): 100 cells is roughly ±10%, 25 cells ±20%.
  if (total < 100) lines.push(fitted('Low count', `${formatNumber(total)} cells, aim for 100+`, 'aim for 100+ cells'));

  const suspension = get('suspension');
  const target = get('target');
  if (target) {
    const needed = volumeForCells(target.value, density);
    lines.push(...pair('Volume needed', show(needed), 'for', `${cells(target.value)} cells`, 'For'));
    if (suspension && convertUnit(needed.value, needed.unit, 'L')! > volumeOf(suspension, 'the suspension volume').value) {
      const have = echo(suspension);
      lines.push(fitted('Not enough', `need ${show(needed)}, have ${have}`, `have only ${have}`, 'tube is too small'));
    }
  }
  const perWell = get('volume');
  if (perWell) {
    const well = echo(volumeOf(perWell, 'the volume per well').given);
    lines.push(...pair('Cells per well', cells(cellsInVolume(density, perWell)), 'in', well, 'Well volume'));
  }
  if (suspension) {
    const tube = echo(volumeOf(suspension, 'the suspension volume').given);
    lines.push(...pair('Total cells', cells(cellsInVolume(density, suspension)), 'in', tube, 'Suspension'));
  }
  return lines;
}

const ENZYME_FIELDS: CalcField[] = [
  { key: 'units', label: 'Units needed', unitChoices: ['U', 'mU', 'kU'], defaultUnit: 'U' },
  {
    key: 'activity', label: 'Lot activity', unitChoices: ['U/mL', 'U/µL', 'U/mg'], defaultUnit: 'U/mL',
    hint: 'From the vial label or the certificate of analysis for this lot',
  },
  {
    key: 'stock', label: 'Stock concentration', unitChoices: ['mg/mL', 'µg/mL'], defaultUnit: 'mg/mL', optional: true,
    hint: 'Only for a U/mg lot dissolved in liquid',
  },
];

function computeEnzyme(input: CalcInput): CalcResultLine[] {
  const get = reader(ENZYME_FIELDS, input);
  const units = get('units') ?? fail('Enter the units needed.');
  const activity = get('activity') ?? fail('Enter the lot activity.');
  const stock = unitKind(activity.unit) === 'specificActivity' ? get('stock') : undefined;
  const r = enzymeAmount({ units, activity, stockConc: stock });
  const given = { value: units.value, unit: normalizeUnit(units.unit) ?? units.unit };
  const lot = { value: activity.value, unit: normalizeUnit(activity.unit) ?? activity.unit };
  const lines: CalcResultLine[] = [];
  if (r.volume) {
    lines.push(line('Pipette', show(r.volume)));
    // The lot is labelled per mL but the pipette is set in µL.
    if (r.volume.unit === 'mL') lines.push(line('Same as', show({ value: convertUnit(r.volume.value, 'mL', 'µL')!, unit: 'µL' })));
  } else if (r.mass) {
    lines.push(line('Weigh', show(r.mass)));
  }
  if (r.activityPerMl) {
    lines.push(line('Stock activity', show(r.activityPerMl)), line('Enzyme mass', show(r.mass!)));
    lines.push(...working('Working', `${echo(given)} ÷ ${show(r.activityPerMl)}`));
  } else {
    lines.push(...working('Working', `${echo(given)} ÷ ${echo(lot)}`));
  }
  return lines;
}

const PERCENT_FIELDS: CalcField[] = [
  {
    key: 'percent', label: 'Percent', unitChoices: ['% w/v', '% v/v'], defaultUnit: '% w/v',
    hint: 'w/v for a solid (g per 100 mL), v/v for a liquid (mL per 100 mL)',
  },
  { key: 'volume', label: 'Final volume', unitChoices: VOLUME_UNITS, defaultUnit: 'mL' },
];

function computePercent(input: CalcInput): CalcResultLine[] {
  const get = reader(PERCENT_FIELDS, input);
  const percent = get('percent') ?? fail('Enter the percentage.');
  const volume = get('volume') ?? fail('Enter the final volume.');
  const r = percentSolution(percent, volume);
  const stated = echo({ value: percent.value, unit: `% ${r.basis}` });
  if (r.basis === 'w/v') {
    return [
      line('Weigh', show(r.solute)),
      line('Bring to', echo(r.finalVolume)),
      ...working('Working', `${stated} = ${formatNumber(percent.value, { sig: 8 })} g per 100 mL`),
    ];
  }
  return [
    line('Measure', show(r.solute)),
    line('Bring to', echo(r.finalVolume)),
    // Liquids do not add up exactly (ethanol and water shrink), so the diluent is a guide.
    line('Diluent', `about ${show(r.diluentVolume!)}`),
    ...working('Working', `${stated} = ${formatNumber(percent.value, { sig: 8 })} mL per 100 mL`),
  ];
}

/** Every calculator, in the order the phone lists them. */
export const CALCULATORS: Calculator[] = [
  {
    id: 'dilution',
    title: 'Dilution',
    description: 'C1·V1 = C2·V2: how much stock and diluent for a working solution.',
    fields: DILUTION_FIELDS,
    solveFor: [
      { key: 'stockVolume', label: 'Stock volume to use' },
      { key: 'finalVolume', label: 'Final volume it makes' },
      { key: 'finalConc', label: 'Final concentration' },
      { key: 'stockConc', label: 'Stock concentration' },
    ],
    compute: computeDilution,
  },
  {
    id: 'molarity',
    title: 'Molarity',
    description: 'Mass = concentration × volume × molecular weight.',
    fields: MOLARITY_FIELDS,
    solveFor: [
      { key: 'mass', label: 'Mass to weigh' },
      { key: 'concentration', label: 'Concentration' },
      { key: 'volume', label: 'Volume' },
    ],
    compute: computeMolarity,
  },
  {
    id: 'convert',
    title: 'Convert units',
    description: 'Mass, volume, concentration (with MW: molar to mass), length, temperature.',
    fields: CONVERT_FIELDS,
    compute: computeConvert,
  },
  {
    id: 'centrifuge',
    title: 'Centrifuge',
    description: 'RCF (x g) from rpm and rotor radius, or rpm for a wanted RCF.',
    fields: CENTRIFUGE_FIELDS,
    solveFor: [
      { key: 'rcf', label: 'RCF (x g)' },
      { key: 'rpm', label: 'Speed (rpm)' },
    ],
    compute: computeCentrifuge,
  },
  {
    id: 'cells',
    title: 'Cell count',
    description: 'Hemocytometer counts to cells per mL, volume for a cell number, cells per well.',
    fields: CELLS_FIELDS,
    compute: computeCells,
  },
  {
    id: 'enzyme',
    title: 'Enzyme units',
    description: 'Volume to pipette for the units a step needs, from the lot activity.',
    fields: ENZYME_FIELDS,
    compute: computeEnzyme,
  },
  {
    id: 'percent',
    title: 'Percent solution',
    description: 'Grams for a % w/v solution, or mL for % v/v.',
    fields: PERCENT_FIELDS,
    compute: computePercent,
  },
];
