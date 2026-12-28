import { describe, expect, it } from 'vitest';
import {
  CALCULATORS, CalcError, cellsInVolume, cellsPerMl, convert, enzymeAmount, percentSolution, rcfFromRpm, rpmFromRcf,
  solveDilution, solveMolarity, volumeForCells,
} from '../src/core/calc';
import { glassesText } from '../src/glasses/text';
import {
  convertUnit, formatNumber, formatQuantity, isScalable, normalizeUnit, parseQuantity, readableQuantity, scaleQuantity,
  scaleText, unitKind, type Quantity,
} from '../src/core/quantity';

const MICRO = '\u00b5'; // micro sign, the canonical one
const GREEK_MU = '\u03bc'; // what keyboards and the glasses font produce

const q = (value: number, unit: string): Quantity => ({ value, unit });

/** Runs a registry calculator and returns its lines as "Label: value". */
function run(id: string, input: Record<string, { value: number; unit?: string } | undefined>, solveFor?: string): string[] {
  const calculator = CALCULATORS.find((c) => c.id === id);
  if (!calculator) throw new Error(`no calculator ${id}`);
  return calculator.compute(input, solveFor).map((l) => `${l.label}: ${l.value}`);
}

/** Small deterministic generator, so a failing fuzz case can be reproduced. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

describe('normalizeUnit', () => {
  it.each([
    ['uL', `${MICRO}L`], ['ul', `${MICRO}L`], [`${MICRO}l`, `${MICRO}L`], [`${GREEK_MU}L`, `${MICRO}L`],
    [`${GREEK_MU}l`, `${MICRO}L`], [`${MICRO}L`, `${MICRO}L`], ['mcL', `${MICRO}L`], ['UL', `${MICRO}L`],
    ['ug', `${MICRO}g`], [`${GREEK_MU}g`, `${MICRO}g`], ['mcg', `${MICRO}g`],
    ['uM', `${MICRO}M`], [`${GREEK_MU}M`, `${MICRO}M`], ['um', `${MICRO}m`], ['umol', `${MICRO}mol`],
    ['ml', 'mL'], ['mL', 'mL'], ['ML', 'mL'], ['l', 'L'], ['L', 'L'], ['nl', 'nL'],
    ['g', 'g'], ['mg', 'mg'], ['kg', 'kg'], ['ng', 'ng'], ['pg', 'pg'], ['gm', 'g'], ['grams', 'g'],
    ['M', 'M'], ['mM', 'mM'], ['nM', 'nM'], ['pM', 'pM'], ['mmol/L', 'mM'], ['mol/l', 'M'],
    ['U', 'U'], ['units', 'U'], ['IU', 'IU'], ['mU', 'mU'],
    ['%', '%'], ['percent', '%'], ['%w/v', '% w/v'], ['% (w/v)', '% w/v'], ['% V/V', '% v/v'],
    ['x', 'x'], ['X', 'x'], ['×', 'x'],
    ['mg/ml', 'mg/mL'], ['ug/ml', `${MICRO}g/mL`], [`ng/${GREEK_MU}l`, `ng/${MICRO}L`], ['g/l', 'g/L'], ['mg / mL', 'mg/mL'],
    ['U/ml', 'U/mL'], ['U/mg', 'U/mg'], ['units/mL', 'U/mL'], ['cells/ml', 'cells/mL'],
    ['°C', '°C'], ['C', '°C'], ['degC', '°C'], ['℃', '°C'], ['°F', '°F'], ['K', 'K'],
    ['pH', 'pH'], ['N', 'N'], ['rpm', 'rpm'], ['RPM', 'rpm'], ['x g', 'x g'], ['xg', 'x g'], ['×g', 'x g'],
    ['m', 'm'], ['cm', 'cm'], ['mm', 'mm'], ['nm', 'nm'], ['min', 'min'], ['hr', 'h'], ['sec', 's'],
    ['g/mol', 'g/mol'], ['kDa', 'kDa'], ['vials', 'vial'], ['Bottles', 'bottle'], ['  mL  ', 'mL'], ['', ''],
  ])('%j -> %j', (spelling, canonical) => expect(normalizeUnit(spelling)).toBe(canonical));

  it('always writes micro as the micro sign U+00B5, never Greek mu', () => {
    for (const spelling of ['uL', 'ul', `${GREEK_MU}L`, 'ug', 'uM', 'mcg', `${GREEK_MU}g/mL`]) {
      const unit = normalizeUnit(spelling)!;
      expect(unit.codePointAt(unit.indexOf(MICRO))).toBe(0xb5);
      expect(unit).not.toContain(GREEK_MU);
    }
  });

  it('respects case where case carries meaning', () => {
    expect(unitKind('mM')).toBe('molar');
    expect(unitKind('mm')).toBe('length');
    expect(unitKind('M')).toBe('molar');
    expect(unitKind('m')).toBe('length');
    expect(unitKind('nM')).toBe('molar');
    expect(unitKind('nm')).toBe('length');
    // MM is not millimolar, Mg is magnesium or a megagram, G is gauge or gravity.
    for (const wrong of ['MM', 'Mm', 'NM', 'Mg', 'MG', 'G', 'NG', 'u', 'c', 'k', 'S', 'H']) {
      expect(normalizeUnit(wrong)).toBeUndefined();
    }
  });

  it.each(['Nunc', 'foo', 'mL/well', 'w/v', 'g/g/g', 'constructor', '__proto__', 'toString', 'hasOwnProperty', '/', 'm/'])(
    'does not know %j', (word) => expect(normalizeUnit(word)).toBeUndefined(),
  );
});

describe('parseQuantity', () => {
  it.each([
    ['400 mL ultrafiltered water', 400, 'mL', 'ultrafiltered water'],
    ['3.0 g D-glucose', 3, 'g', 'D-glucose'],
    ['0.24 g Na2HPO4, anhydrous', 0.24, 'g', 'Na2HPO4, anhydrous'],
    ['50 U papain', 50, 'U', 'papain'],
    ['7 uL of 0.1 N NaOH', 7, `${MICRO}L`, 'of 0.1 N NaOH'],
    ['80.0 g NaCl + 4.0 g KCl', 80, 'g', 'NaCl + 4.0 g KCl'],
    ['25 mL stock A + 14 mL stock B', 25, 'mL', 'stock A + 14 mL stock B'],
    ['20.97 g HEPES free acid', 20.97, 'g', 'HEPES free acid'],
    ['1 mg/mL in sterile water.', 1, 'mg/mL', 'in sterile water.'],
    [`180 ${MICRO}L per vial at -20 °C.`, 180, `${MICRO}L`, 'per vial at -20 °C.'],
    [`300 ${GREEK_MU}L BSA/TI stock`, 300, `${MICRO}L`, 'BSA/TI stock'],
    ['3 mL of 1 mg/mL PDL stock', 3, 'mL', 'of 1 mg/mL PDL stock'],
    ['10 mL of 1 M glucose', 10, 'mL', 'of 1 M glucose'],
    ['1 M glucose', 1, 'M', 'glucose'],
    ['0.1 N NaOH', 0.1, 'N', 'NaOH'],
    ['5mL DS', 5, 'mL', 'DS'],
    ['  12 mL  DS ', 12, 'mL', 'DS'],
    ['1.5 mL.', 1.5, 'mL', '.'],
    ['70% ethanol', 70, '%', 'ethanol'],
    ['4% (w/v) PFA', 4, '% w/v', 'PFA'],
    ['10x PBS', 10, 'x', 'PBS'],
    ['1X PBS', 1, 'x', 'PBS'],
    ['300 x g for 5 min', 300, 'x g', 'for 5 min'],
    ['-20 °C freezer', -20, '°C', 'freezer'],
    ['37 C for 30 min', 37, '°C', 'for 30 min'],
    ['5 mmol/L KCl', 5, 'mM', 'KCl'],
    ['4 bottles', 4, 'bottle', ''],
    ['1 vial of APV', 1, 'vial', 'of APV'],
    ['.5 mL', 0.5, 'mL', ''],
    ['12', 12, '', ''],
  ])('%j', (text, value, unit, rest) => {
    expect(parseQuantity(text)).toEqual({ quantity: { value, unit }, rest });
  });

  it('reads a strict thousands separator and refuses an ambiguous comma', () => {
    expect(parseQuantity('1,000 mL')).toEqual({ quantity: { value: 1000, unit: 'mL' }, rest: '' });
    expect(parseQuantity('12,500.5 g agar')).toEqual({ quantity: { value: 12500.5, unit: 'g' }, rest: 'agar' });
    // Could be a decimal comma (1.5 mL) or a typo: either reading risks a thousand-fold error.
    for (const text of ['1,5 mL', '0,25 g', '1,00 mL', '1,0005 mL', '1234,567 mL', '1, 2 mL']) {
      expect(parseQuantity(text)).toBeUndefined();
    }
  });

  it('reads powers of ten', () => {
    expect(parseQuantity('2 x 10^5 cells/mL')).toEqual({ quantity: { value: 200000, unit: 'cells/mL' }, rest: '' });
    expect(parseQuantity('1.5 × 10⁶ cells')).toEqual({ quantity: { value: 1500000, unit: 'cell' }, rest: '' });
    expect(parseQuantity('1e6 cells in DS')).toEqual({ quantity: { value: 1000000, unit: 'cell' }, rest: 'in DS' });
    expect(parseQuantity('5 × 10^-3 M')).toEqual({ quantity: { value: 0.005, unit: 'M' }, rest: '' });
    expect(parseQuantity('1e999 g')).toBeUndefined();
  });

  it.each([
    'Confirmed L-cysteine per SOP', // no leading number
    '2-3 drops', // a range is not one quantity
    '2–3 mL',
    '4 Nunc bottles', // a number and an unknown word
    '5 L-glutamine', // a hyphenated word, not five litres
    '35-mm dish',
    '5 mL/well', // per-well volumes do not scale with the batch
    '3 × 1 mL aliquots', // a multiplication, not three-fold
    '02.1  DS STOCK B / 250 mL', // card code
    '1. Wash 3 × 5 min in PBS.', // step number
    '15.2  DIGEST / 30 MIN',
    '- 400 mL water',
    'pH 7.4',
    '5 constructor',
    '5 __proto__',
    '5.',
    '',
    '   ',
    'mL',
  ])('%j is not a leading quantity', (text) => expect(parseQuantity(text)).toBeUndefined());

  it('tolerates input that is not a string', () => {
    expect(parseQuantity(undefined as unknown as string)).toBeUndefined();
    expect(parseQuantity(42 as unknown as string)).toBeUndefined();
  });
});

describe('isScalable', () => {
  it.each(['mL', 'uL', 'L', 'nL', 'g', 'mg', 'ug', 'ng', 'kg', 'mol', 'mmol', 'U', 'mU', 'IU', '', 'vial', 'bottles', 'cells'])(
    '%j scales', (unit) => expect(isScalable(unit)).toBe(true),
  );
  it.each([
    'M', 'mM', 'uM', 'nM', 'mg/mL', 'ug/mL', 'g/L', 'U/mL', 'U/mg', 'cells/mL', '%', '% w/v', '% v/v', 'x', '°C', '°F', 'K',
    'pH', 'N', 'rpm', 'x g', 'min', 'h', 'mm', 'um', 'g/mol', 'Nunc', 'banana',
  ])('%j does not scale', (unit) => expect(isScalable(unit)).toBe(false));
});

describe('scaleQuantity', () => {
  it('multiplies and moves to the most readable unit', () => {
    expect(scaleQuantity(q(0.5, 'mL'), 0.5)).toEqual(q(250, `${MICRO}L`)); // 0.25 mL
    expect(scaleQuantity(q(1500, `${MICRO}L`), 1)).toEqual(q(1.5, 'mL'));
    expect(scaleQuantity(q(0.0008, 'g'), 1)).toEqual(q(800, `${MICRO}g`));
    expect(scaleQuantity(q(2500, 'mL'), 1)).toEqual(q(2.5, 'L'));
    expect(scaleQuantity(q(500, 'mL'), 2)).toEqual(q(1, 'L'));
    expect(scaleQuantity(q(80, 'g'), 20)).toEqual(q(1.6, 'kg')); // 1600 g
    expect(scaleQuantity(q(7, `${MICRO}L`), 0.1)).toEqual(q(700, 'nL'));
    expect(scaleQuantity(q(0.8, 'mg'), 0.5)).toEqual(q(400, `${MICRO}g`));
    expect(scaleQuantity(q(2, 'mmol'), 0.25)).toEqual(q(500, `${MICRO}mol`));
    expect(scaleQuantity(q(20.97, 'g'), 2)).toEqual(q(41.94, 'g'));
  });

  it('accepts any spelling of the unit', () => {
    expect(scaleQuantity(q(7, 'ul'), 2)).toEqual(q(14, `${MICRO}L`));
  });

  it('leaves no floating-point noise in the value', () => {
    expect(scaleQuantity(q(0.1, 'mL'), 3)).toEqual(q(300, `${MICRO}L`)); // 0.1 * 3 = 0.30000000000000004
    expect(scaleQuantity(q(0.1, 'g'), 0.2).value + 0).toBe(20); // 20 mg, not 20.000000000000004
  });

  it('chooses the unit by what four significant figures will show', () => {
    // 999.96 µL displays as 1000, so it is 1 mL rather than "1000 µL".
    const scaled = scaleQuantity(q(999.96, `${MICRO}L`), 1);
    expect(scaled.unit).toBe('mL');
    expect(formatQuantity(scaled)).toBe('1 mL');
  });

  it('keeps enzyme units and counts in their own unit', () => {
    expect(scaleQuantity(q(50, 'U'), 0.5)).toEqual(q(25, 'U'));
    expect(scaleQuantity(q(50, 'U'), 100)).toEqual(q(5000, 'U'));
    expect(scaleQuantity(q(4, 'bottle'), 0.5)).toEqual(q(2, 'bottle'));
    expect(scaleQuantity(q(3, ''), 4)).toEqual(q(12, ''));
  });

  it('returns non-scalable and unknown units unchanged', () => {
    for (const quantity of [q(5, 'mM'), q(1, 'mg/mL'), q(70, '%'), q(10, 'x'), q(37, '°C'), q(7.4, 'pH'), q(0.1, 'N'), q(35, 'mm'), q(4, 'Nunc')]) {
      expect(scaleQuantity(quantity, 2)).toEqual(quantity);
    }
  });

  it('does not scale by a factor that is not a positive finite number', () => {
    for (const factor of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(scaleQuantity(q(500, 'mL'), factor)).toEqual(q(500, 'mL'));
    }
    expect(scaleQuantity(q(0, 'mL'), 2)).toEqual(q(0, 'mL'));
    expect(scaleQuantity(q(5, 'mL'), 1e308)).toEqual(q(5, 'mL')); // the product overflows
    expect(scaleQuantity(q(Number.NaN, 'mL'), 2).value).toBeNaN();
    expect(formatQuantity(q(Number.NaN, 'mL'), '5 mL')).toBe('? mL'); // never the author's digits for a broken value
  });

  it('comes back to the same amount after scaling there and back', () => {
    const amounts = [
      q(400, 'mL'), q(500, 'mL'), q(1, 'mL'), q(7, `${MICRO}L`), q(180, `${MICRO}L`), q(2.6, 'mL'), q(80, 'g'), q(0.24, 'g'),
      q(0.3, 'g'), q(20.97, 'g'), q(1.802, 'g'), q(0.8, 'mg'), q(12.31, 'mg'), q(50, 'U'), q(4, 'bottle'), q(3, ''),
    ];
    for (const amount of amounts) {
      for (const factor of [0.5, 2, 0.25, 4, 10, 0.1, 3, 1 / 3, 1.5, 7, 0.01, 250]) {
        const back = scaleQuantity(scaleQuantity(amount, factor), 1 / factor);
        const same = scaleQuantity(amount, 1);
        expect(back.unit).toBe(same.unit);
        expect(Math.abs(back.value - same.value)).toBeLessThanOrEqual(1e-9 * same.value);
        expect(formatQuantity(back)).toBe(formatQuantity(same));
      }
    }
  });
});

describe('formatNumber', () => {
  it.each([
    [0.1 + 0.2, '0.3'], // 0.30000000000000004
    [0.1 * 3, '0.3'],
    [1.1 * 1.1, '1.21'], // 1.2100000000000002
    [1.5, '1.5'], [250, '250'], [0.24, '0.24'], [20.97, '20.97'], [1.802, '1.802'], [1000, '1000'], [0, '0'], [-0.5, '-0.5'],
    [1.54320987654, '1.543'], // 50 / 32.4
    [5.07279, '5.073'],
    [351.9933, '352'],
    [0.99996, '1'],
    [9.9996, '10'], // rounds into the next decade
    [12345, '12350'], // four figures, also for whole numbers
    [99999, '100000'],
    [0.001234, '0.001234'],
    [0.0001, '0.0001'],
  ])('%d -> %s', (value, text) => expect(formatNumber(value)).toBe(text));

  it('rounds half up on the decimal value, as someone checking by hand would', () => {
    // toPrecision(4) gives 1.234 and 1.000 here, because the doubles sit a hair below.
    expect((1.2345).toPrecision(4)).toBe('1.234');
    expect(formatNumber(1.2345)).toBe('1.235');
    expect(formatNumber(1.0005)).toBe('1.001');
    expect(formatNumber(2.675, { sig: 3 })).toBe('2.68');
    expect(formatNumber(98.565)).toBe('98.57');
    expect(formatNumber(-1.2345)).toBe('-1.235');
    expect(formatNumber(1.2344)).toBe('1.234');
  });

  it('writes very small and very large values as powers of ten, never with an exponent letter', () => {
    expect(formatNumber(0.00009999)).toBe('9.999 × 10^-5');
    expect(formatNumber(1e-9)).toBe('1 × 10^-9');
    expect(formatNumber(1234567)).toBe('1.235 × 10^6');
    expect(formatNumber(999999.6)).toBe('1 × 10^6');
    expect(formatNumber(1e21)).toBe('1 × 10^21');
    expect(formatNumber(1.08e6, { sciFrom: 1e4 })).toBe('1.08 × 10^6');
    expect(formatNumber(5400, { sciFrom: 1e4 })).toBe('5400');
    for (const value of [1e-300, 1e-7, 123456789, 1e21, 1e300, Number.MAX_VALUE, Number.MIN_VALUE]) {
      expect(formatNumber(value)).not.toMatch(/e|NaN|Infinity/);
    }
  });

  it('keeps more figures only when asked, and never prints NaN', () => {
    expect(formatNumber(197.13, { sig: 8 })).toBe('197.13');
    expect(formatNumber(310.15, { sig: 8 })).toBe('310.15');
    expect(formatNumber(Number.NaN)).toBe('?');
    expect(formatNumber(Number.POSITIVE_INFINITY)).toBe('?');
  });
});

describe('formatQuantity', () => {
  it('writes value, one space, canonical unit', () => {
    expect(formatQuantity(q(1.5, 'mL'))).toBe('1.5 mL');
    expect(formatQuantity(q(250, `${MICRO}L`))).toBe(`250 ${MICRO}L`);
    expect(formatQuantity(q(0.24, 'g'))).toBe('0.24 g');
    expect(formatQuantity(q(7, 'ul'))).toBe(`7 ${MICRO}L`);
    expect(formatQuantity(q(0.1 + 0.2, 'mL'))).toBe('0.3 mL');
    expect(formatQuantity(q(1.54320987654, 'mL'))).toBe('1.543 mL');
    expect(formatQuantity(q(4, 'Nunc'))).toBe('4 Nunc');
  });

  it('follows bench conventions for %, x-fold, pH, temperatures and counts', () => {
    expect(formatQuantity(q(70, '%'))).toBe('70%');
    expect(formatQuantity(q(4, '% w/v'))).toBe('4% w/v');
    expect(formatQuantity(q(10, 'x'))).toBe('10x');
    expect(formatQuantity(q(7.4, 'pH'))).toBe('pH 7.4');
    expect(formatQuantity(q(-20, '°C'))).toBe('-20 °C');
    expect(formatQuantity(q(300, 'x g'))).toBe('300 x g');
    expect(formatQuantity(q(1, 'vial'))).toBe('1 vial');
    expect(formatQuantity(q(2, 'vial'))).toBe('2 vials');
    expect(formatQuantity(q(1.5, 'dish'))).toBe('1.5 dishes');
    expect(formatQuantity(q(12, ''))).toBe('12');
  });

  it('does not change the unit: that is scaleQuantity\'s decision', () => {
    expect(formatQuantity(q(1500, `${MICRO}L`))).toBe(`1500 ${MICRO}L`);
    expect(formatQuantity(q(0.0008, 'g'))).toBe('0.0008 g');
    expect(formatQuantity(scaleQuantity(q(0.0008, 'g'), 1))).toBe(`800 ${MICRO}g`);
    expect(formatQuantity(scaleQuantity(q(1500, `${MICRO}L`), 1))).toBe('1.5 mL');
    expect(formatQuantity(scaleQuantity(q(2500, 'mL'), 1))).toBe('2.5 L');
  });

  it('keeps the author\'s digits when the value is the one they wrote', () => {
    expect(formatQuantity(q(3, 'g'), '3.0 g')).toBe('3.0 g');
    expect(formatQuantity(q(80, 'g'), '80.0 g')).toBe('80.0 g');
    expect(formatQuantity(q(0.3, 'g'), '0.30 g')).toBe('0.30 g');
    expect(formatQuantity(q(1000, 'mL'), '1,000 mL')).toBe('1,000 mL');
    expect(formatQuantity(q(7, `${MICRO}L`), '7 uL')).toBe(`7 ${MICRO}L`);
    expect(formatQuantity(q(400, 'mL'), '400mL')).toBe('400 mL');
  });

  it('adds no trailing zeros once the value has changed', () => {
    expect(formatQuantity(q(6, 'g'), '3.0 g')).toBe('6 g');
    expect(formatQuantity(q(0.15, 'g'), '0.30 g')).toBe('0.15 g');
    expect(formatQuantity(q(1.5, 'mL'), `1500 ${MICRO}L`)).toBe('1.5 mL'); // same amount, other unit
    expect(formatQuantity(q(3, 'g'), 'three grams')).toBe('3 g'); // an original that is not a quantity is ignored
    expect(formatQuantity(q(3, 'g'), '3.0 g NaCl')).toBe('3 g'); // nor one with other text in it
  });
});

describe('scaleText', () => {
  it('scales marked amounts and removes the braces', () => {
    expect(scaleText('Bring to {500 mL} with water', 0.5)).toBe('Bring to 250 mL with water');
    expect(scaleText('Dissolve {80.0 g} NaCl + {4.0 g} KCl in {400 mL}', 0.25)).toBe('Dissolve 20 g NaCl + 1 g KCl in 100 mL');
    expect(scaleText('{0.5 mL}', 0.5)).toBe(`250 ${MICRO}L`);
    expect(scaleText('{0.24 g} Na2HPO4', 3)).toBe('720 mg Na2HPO4'); // 0.72 g: below 1, so the next unit down, like 0.25 mL -> 250 µL
    expect(scaleText('{0.24 g} Na2HPO4', 5)).toBe('1.2 g Na2HPO4');
    expect(scaleText('{20.97 g} HEPES in {200 mL}', 2)).toBe('41.94 g HEPES in 400 mL');
    expect(scaleText('Add {50 U} papain.', 3)).toBe('Add 150 U papain.');
    expect(scaleText(`{0.33 mL}`, 3)).toBe(`990 ${MICRO}L`);
    expect(scaleText('{1,000 mL}', 0.5)).toBe('500 mL');
    expect(scaleText('Coat {4} bottles', 2)).toBe('Coat 8 bottles');
    expect(scaleText('{1 vial}', 2)).toBe('2 vials');
    expect(scaleText('{2 vials}', 0.5)).toBe('1 vial');
  });

  it('keeps the author\'s own digits at factor 1', () => {
    expect(scaleText('{3.0 g}', 1)).toBe('3.0 g');
    expect(scaleText('{80.0 g} NaCl + {4.0 g} KCl', 1)).toBe('80.0 g NaCl + 4.0 g KCl');
    expect(scaleText('{0.30 g} KH2PO4, anhydrous', 1)).toBe('0.30 g KH2PO4, anhydrous');
    expect(scaleText('{1,000 mL}', 1)).toBe('1,000 mL');
    expect(scaleText(`{1500 ${MICRO}L}`, 1)).toBe(`1500 ${MICRO}L`); // no unit change when nothing is scaled
    expect(scaleText('{7 uL} of 0.1 N NaOH', 1)).toBe(`7 ${MICRO}L of 0.1 N NaOH`);
  });

  it('never scales concentrations, temperatures or other intensive values, even when marked', () => {
    expect(scaleText('{7 uL} of {0.1 N} NaOH', 2)).toBe(`14 ${MICRO}L of 0.1 N NaOH`);
    expect(scaleText('{50.0 mM} at {37 °C}, {70%}, {10x}, {35 mm}, {300 x g}', 4)).toBe('50.0 mM at 37 °C, 70%, 10x, 35 mm, 300 x g');
    expect(scaleText(`{50 ${MICRO}L} of {5 mM} APV`, 0.5)).toBe(`25 ${MICRO}L of 5 mM APV`);
  });

  it('scales both ends of a marked range', () => {
    expect(scaleText(`{300–500 ${GREEK_MU}L} per well`, 4)).toBe('1.2–2 mL per well');
    expect(scaleText('{2-3 drops}', 2)).toBe('4-6 drops');
    expect(scaleText('{2 to 3 mL}', 0.5)).toBe('1 to 1.5 mL');
    expect(scaleText('{2-3 mL}', 1)).toBe('2-3 mL');
    expect(scaleText('{2–8 °C}', 2)).toBe('2–8 °C');
    expect(scaleText('{3-2 mL}', 2)).toBe('{3-2 mL}'); // not a range
  });

  it('leaves a group that is not a quantity exactly as written, braces included', () => {
    expect(scaleText('{optional} {500 mL water} {2 Nunc bottles} {} { } {mL} {1,5 mL}', 2))
      .toBe('{optional} {500 mL water} {2 Nunc bottles} {} { } {mL} {1,5 mL}');
    expect(scaleText('{{5 mL}}', 2)).toBe('{10 mL}');
    expect(scaleText('no braces: 500 mL and 3.0 g stay', 2)).toBe('no braces: 500 mL and 3.0 g stay');
  });

  it('treats an unusable factor as no scaling', () => {
    for (const factor of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY, undefined as unknown as number, '2' as unknown as number]) {
      expect(scaleText('Bring to {500 mL}', factor)).toBe('Bring to 500 mL');
    }
  });

  it('handles the amounts marked in the lab\'s own recipes', () => {
    const groups = [
      '10 mL', '500 mL', '50 U', '5 mL', '1 mL', '9 mL', `80 ${MICRO}L`, `7 ${MICRO}L`, '400 mL', '3 mL', '10 mg', '1 g', '0.8 mg',
      '80.0 g', '8.16 mL', '7.5 g', '65 mL', '510 mL', '435 mL', '4.0 g', '4 g', `300 ${MICRO}L`, '3.33 mL', '3.0 g', '27 mL',
      '20.97 g', '2.6 mL', `150 ${MICRO}L`, '12.31 mg', '1.802 g', '1.5 mL', '0.36 mL', '0.33 mL', '0.30 g', '0.24 g',
    ];
    for (const group of groups) {
      expect(scaleText(`Add {${group}} now.`, 1)).toBe(`Add ${group} now.`);
      const parsed = parseQuantity(group)!;
      const doubled = scaleQuantity(parsed.quantity, 2);
      expect(scaleText(`{${group}}`, 2)).toBe(formatQuantity(doubled));
      expect(doubled.value * (convertUnit(1, doubled.unit, parsed.quantity.unit) ?? Number.NaN)).toBeCloseTo(parsed.quantity.value * 2, 9);
    }
    // 1.802 g x2 = 3.604 g; 0.8 mg x0.5 = 0.4 mg = 400 µg; 435 mL x4 = 1740 mL = 1.74 L; 12.31 mg x100 = 1231 mg = 1.231 g
    expect(scaleText('{1.802 g}', 2)).toBe('3.604 g');
    expect(scaleText('{0.8 mg}', 0.5)).toBe(`400 ${MICRO}g`);
    expect(scaleText('{435 mL}', 4)).toBe('1.74 L');
    expect(scaleText('{12.31 mg}', 100)).toBe('1.231 g');
  });

  it('never throws on odd input', () => {
    const odd = [
      '', '{', '}', '{}', '}{', '{{{{', '}}}}', '{{}}', '{ {5 mL} }', '{5 mL', '5 mL}', '{5}', '{-}', '{.}', '{,}', '{1,}', '{1e}',
      '{1e999 mL}', '{−5 mL}', '{5 mL}{5 mL}', '{5\nmL}', '{5\tmL}', '{5\u00a0mL}', '{5\u202fmL}', '{٥ mL}', '{５ mL}', '{5 ㎖}',
      '{constructor}', '{5 constructor}', '{5 __proto__}', '{5 toString}', '{NaN mL}', '{Infinity g}', '{0 mL}', '{0.0 g}',
      '{000 mL}', '{1.2.3 mL}', '{1-2-3 mL}', '{- mL}', '{5 mL/}', '{5 /mL}', '{5 %%}', '{5 x 10^ mL}', '{5 x 10^9999 mL}',
      '{😀 mL}', '{5 😀}', '\u0000{5 mL}\u0000', '$& $1 {5 mL} $$', '{$&}', `{5 ${GREEK_MU}}`, '{5 µ}', '{5 mL} '.repeat(2000),
      '{'.repeat(20000), `{${'9'.repeat(400)} mL}`, `{${'1,000'.repeat(200)} mL}`, `{0.${'0'.repeat(400)}1 g}`,
    ];
    for (const text of odd) {
      for (const factor of [0.5, 1, 3, Number.NaN, -1, 1e308, 1e-308]) {
        expect(() => scaleText(text, factor)).not.toThrow();
        expect(typeof scaleText(text, factor)).toBe('string');
        // Nothing computed may leak: these words appear only where the author typed them.
        if (!/NaN|Infinity/.test(text)) expect(scaleText(text, factor)).not.toMatch(/NaN|Infinity|undefined|\?/);
      }
    }
    expect(scaleText('$& $1 {5 mL} $$', 2)).toBe('$& $1 10 mL $$');
    // Numbers a double cannot hold are not quantities, and a factor that overflows scales nothing.
    expect(scaleText('{1e999 mL}', 2)).toBe('{1e999 mL}');
    expect(scaleText(`{0.${'0'.repeat(400)}1 g}`, 2)).toBe(`{0.${'0'.repeat(400)}1 g}`);
    expect(scaleText('{5 mL} {2-3 mL}', 1e308)).toBe('5 mL 2-3 mL');
    expect(scaleText('{5 mL}', 1e-308)).toBe('5 × 10^-302 nL');
    for (const notText of [undefined, null, 42, {}, []]) {
      expect(() => scaleText(notText as unknown as string, 2)).not.toThrow();
    }
    expect(scaleText(undefined as unknown as string, 2)).toBe('');
  });

  it('never throws on random text, and only ever changes what is inside braces', () => {
    const next = generator(562);
    const pieces = [
      '{', '}', '{', '}', ' ', '5', '0', '1', '.', ',', '-', '–', 'm', 'L', 'g', 'u', MICRO, GREEK_MU, 'M', 'x', '×', '%', '/', '^',
      'e', 'U', '°', 'C', 'to', 'drops', 'é', '\n',
    ];
    for (let i = 0; i < 3000; i++) {
      let text = '';
      const length = Math.floor(next() * 24);
      for (let j = 0; j < length; j++) text += pieces[Math.floor(next() * pieces.length)];
      const factor = [0.5, 2, 1, 1 / 3][i % 4];
      const scaled = scaleText(text, factor);
      expect(scaled).not.toMatch(/NaN|Infinity|undefined/);
      // Whatever sits outside the braces survives, in order.
      const outside = text.split(/\{[^{}]*\}/);
      let from = 0;
      for (const part of outside) {
        const at = scaled.indexOf(part, from);
        expect(at).toBeGreaterThanOrEqual(0);
        from = at + part.length;
      }
    }
  });
});

describe('readableQuantity and convertUnit', () => {
  it('moves concentrations along their own ladder', () => {
    expect(readableQuantity(q(0.1, 'mg/mL'))).toEqual(q(100, `${MICRO}g/mL`));
    expect(readableQuantity(q(0.00507279, 'M'))).toEqual(q(5.07279, 'mM'));
    expect(readableQuantity(q(0.5, 'g/L'))).toEqual(q(0.5, 'g/L')); // not on a ladder: left alone
    expect(readableQuantity(q(0.5, 'U'))).toEqual(q(0.5, 'U'));
  });

  it('converts by exact powers of ten within a kind only', () => {
    expect(convertUnit(1500, 'uL', 'mL')).toBe(1.5);
    expect(convertUnit(0.25, 'mL', 'uL')).toBe(250);
    expect(convertUnit(1, '% w/v', 'mg/mL')).toBe(10);
    expect(convertUnit(1, 'ng/uL', 'ug/mL')).toBe(1);
    expect(convertUnit(1, 'mL', 'mg')).toBeUndefined();
    expect(convertUnit(1, '°C', 'K')).toBeUndefined();
    expect(convertUnit(1, 'mL', 'banana')).toBeUndefined();
  });
});

describe('dilution', () => {
  it('solves the stock volume: 200 mM to 5 mM in 10 mL', () => {
    // V1 = C2·V2 / C1 = 5 × 10 / 200 = 0.25 mL = 250 µL; diluent = 10 − 0.25 = 9.75 mL; 200 / 5 = 40-fold
    const r = solveDilution({ stockConc: q(200, 'mM'), finalConc: q(5, 'mM'), finalVolume: q(10, 'mL') });
    expect(r.solvedFor).toBe('stockVolume');
    expect(r.stockVolume).toEqual(q(250, `${MICRO}L`));
    expect(r.diluentVolume).toEqual(q(9.75, 'mL'));
    expect(r.factor).toBe(40);
    expect(run('dilution', { stockConc: { value: 200 }, finalConc: { value: 5 }, finalVolume: { value: 10 } })).toEqual([
      `Stock: 250 ${MICRO}L of 200 mM`, 'Diluent: 9.75 mL', 'Final: 10 mL at 5 mM', 'Dilution: 40-fold',
    ]);
  });

  it('solves the final volume: 50 mL of 10x makes 500 mL of 1x', () => {
    // V2 = C1·V1 / C2 = 10 × 50 / 1 = 500 mL; diluent = 450 mL
    const r = solveDilution({ stockConc: q(10, 'x'), stockVolume: q(50, 'mL'), finalConc: q(1, 'x') });
    expect(r.finalVolume).toEqual(q(500, 'mL'));
    expect(r.diluentVolume).toEqual(q(450, 'mL'));
    expect(run('dilution', { stockConc: { value: 10, unit: 'x' }, stockVolume: { value: 50, unit: 'mL' }, finalConc: { value: 1, unit: 'X' } }))
      .toEqual(['Stock: 50 mL of 10x', 'Diluent: 450 mL', 'Final: 500 mL at 1x', 'Dilution: 10-fold']);
  });

  it('solves the final concentration: 1 mL of 1 mg/mL PDL + 9 mL water = 100 µg/mL', () => {
    // C2 = C1·V1 / V2 = 1 mg/mL × 1 mL / 10 mL = 0.1 mg/mL = 100 µg/mL
    const r = solveDilution({ stockConc: q(1, 'mg/mL'), stockVolume: q(1, 'mL'), finalVolume: q(10, 'mL') });
    expect(r.finalConc).toEqual(q(100, `${MICRO}g/mL`));
    expect(r.diluentVolume).toEqual(q(9, 'mL'));
    expect(run('dilution', { stockConc: { value: 1, unit: 'mg/mL' }, stockVolume: { value: 1, unit: 'mL' }, finalVolume: { value: 10 } }))
      .toEqual(['Stock: 1 mL of 1 mg/mL', 'Diluent: 9 mL', `Final: 10 mL at 100 ${MICRO}g/mL`, 'Dilution: 10-fold']);
    // The bottle-coating batch: 3 mL of 1 mg/mL + 27 mL water, same 100 µg/mL.
    expect(solveDilution({ stockConc: q(1, 'mg/mL'), stockVolume: q(3, 'mL'), finalVolume: q(30, 'mL') }).finalConc).toEqual(q(100, `${MICRO}g/mL`));
  });

  it('solves the stock concentration', () => {
    // C1 = C2·V2 / V1 = 5 mM × 10 mL / 0.25 mL = 200 mM
    const r = solveDilution({ stockVolume: q(250, 'uL'), finalConc: q(5, 'mM'), finalVolume: q(10, 'mL') });
    expect(r.solvedFor).toBe('stockConc');
    expect(r.stockConc).toEqual(q(200, 'mM'));
    // 5 mM × 500 mL / 1 mL = 2500 mM = 2.5 M
    expect(solveDilution({ stockVolume: q(1, 'mL'), finalConc: q(5, 'mM'), finalVolume: q(500, 'mL') }).stockConc).toEqual(q(2.5, 'M'));
  });

  it('reproduces the HEPES note: 14 mL of 352 mM stock B in 500 mL DS is 9.86 mM', () => {
    // 351.99 mM × 14 mL / 500 mL = 9.85572 mM
    const r = solveDilution({ stockConc: q(351.99, 'mM'), stockVolume: q(14, 'mL'), finalVolume: q(500, 'mL') });
    expect(r.finalConc.unit).toBe('mM');
    expect(r.finalConc.value).toBeCloseTo(9.85572, 5);
    expect(formatQuantity(r.finalConc)).toBe('9.856 mM');
  });

  it('works across units of the same kind', () => {
    // 1 M -> 250 µM is 4000-fold; 2 L / 4000 = 0.5 mL = 500 µL
    expect(solveDilution({ stockConc: q(1, 'M'), finalConc: q(250, 'uM'), finalVolume: q(2, 'L') }).stockVolume).toEqual(q(500, `${MICRO}L`));
    // 4% w/v = 40 mg/mL -> 1 mg/mL is 40-fold; 40 mL / 40 = 1 mL
    expect(solveDilution({ stockConc: q(4, '% w/v'), finalConc: q(1, 'mg/mL'), finalVolume: q(40, 'mL') }).stockVolume).toEqual(q(1, 'mL'));
    // 95% -> 70% in 100 mL: 70 × 100 / 95 = 73.684 mL, diluent 26.316 mL
    expect(run('dilution', { stockConc: { value: 95, unit: '%' }, finalConc: { value: 70, unit: '%' }, finalVolume: { value: 100 } }))
      .toEqual(['Stock: 73.68 mL of 95%', 'Diluent: 26.32 mL', 'Final: 100 mL at 70%', 'Dilution: 1.357-fold']);
    // An enzyme stock: 32.4 U/mL -> 10 U/mL in 5 mL: 10 × 5 / 32.4 = 1.5432 mL
    const enzyme = solveDilution({ stockConc: q(32.4, 'U/mL'), finalConc: q(10, 'U/mL'), finalVolume: q(5, 'mL') });
    expect(enzyme.stockVolume.unit).toBe('mL');
    expect(enzyme.stockVolume.value).toBeCloseTo(1.54321, 5);
  });

  it('mixes molar and mass per volume only with a molecular weight', () => {
    const input = { stockConc: q(1, 'mg/mL'), finalConc: q(50, 'uM'), finalVolume: q(10, 'mL') };
    expect(() => solveDilution(input)).toThrow(CalcError);
    expect(() => solveDilution(input)).toThrow(/molecular weight/);
    // APV, MW 197.13: 50 µM = 50e-6 mol/L × 197.13 g/mol = 0.0098565 g/L; V1 = 10 mL × 0.0098565 / 1 = 0.098565 mL
    const r = solveDilution({ ...input, mw: 197.13 });
    expect(r.stockVolume.unit).toBe(`${MICRO}L`);
    expect(r.stockVolume.value).toBeCloseTo(98.565, 6);
    expect(run('dilution', { stockConc: { value: 1, unit: 'mg/mL' }, finalConc: { value: 50, unit: 'uM' }, finalVolume: { value: 10 }, mw: { value: 197.13 } }))
      .toEqual([`Stock: 98.57 ${MICRO}L of 1 mg/mL`, 'Diluent: 9.901 mL', `Final: 10 mL at 50 ${MICRO}M`, 'Dilution: 101.5-fold', 'MW: 197.13 g/mol']);
  });

  it('refuses to combine different kinds of concentration', () => {
    const final = { finalVolume: q(10, 'mL') };
    for (const [stock, target] of [
      ['%', 'mg/mL'], ['% w/v', '% v/v'], ['x', 'mM'], ['mM', '%'], ['U/mL', 'mg/mL'], ['%', '% w/v'], ['x', '%'],
    ]) {
      expect(() => solveDilution({ stockConc: q(10, stock), finalConc: q(1, target), ...final, mw: 100 })).toThrow(CalcError);
    }
    expect(() => solveDilution({ stockConc: q(10, '%'), finalConc: q(1, 'mg/mL'), ...final })).toThrow(/different kinds/);
  });

  it('refuses a final concentration above the stock', () => {
    expect(() => solveDilution({ stockConc: q(5, 'mM'), finalConc: q(200, 'mM'), finalVolume: q(10, 'mL') })).toThrow(/above the stock/);
    expect(() => solveDilution({ stockConc: q(5, 'mM'), finalConc: q(1, 'M'), stockVolume: q(10, 'mL') })).toThrow(CalcError);
    // 1 mg/mL of MW 100 is 10 mM, so 20 mM is above it.
    expect(() => solveDilution({ stockConc: q(1, 'mg/mL'), finalConc: q(20, 'mM'), finalVolume: q(1, 'mL'), mw: 100 })).toThrow(/above the stock/);
    expect(() => solveDilution({ stockConc: q(5, 'mM'), stockVolume: q(20, 'mL'), finalVolume: q(10, 'mL') })).toThrow(/larger than the final volume/);
    expect(() => solveDilution({ finalConc: q(5, 'mM'), stockVolume: q(20, 'mL'), finalVolume: q(10, 'mL') })).toThrow(CalcError);
  });

  it('allows no dilution at all, with zero diluent', () => {
    const r = solveDilution({ stockConc: q(5, 'mM'), finalConc: q(5, 'mM'), finalVolume: q(10, 'mL') });
    expect(r.stockVolume).toEqual(q(10, 'mL'));
    expect(r.diluentVolume).toEqual(q(0, 'mL'));
    // 0.3 / 0.1 is not exactly 3 in binary; the diluent must still be exactly zero.
    expect(solveDilution({ stockConc: q(0.1, 'mM'), finalConc: q(0.1, 'mM'), stockVolume: q(0.3, 'mL') }).diluentVolume.value).toBe(0);
  });

  it('refuses zero, negative, NaN and infinite input, and wrong units', () => {
    const good = { stockConc: q(200, 'mM'), finalConc: q(5, 'mM'), finalVolume: q(10, 'mL') };
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => solveDilution({ ...good, stockConc: q(bad, 'mM') })).toThrow(CalcError);
      expect(() => solveDilution({ ...good, finalConc: q(bad, 'mM') })).toThrow(CalcError);
      expect(() => solveDilution({ ...good, finalVolume: q(bad, 'mL') })).toThrow(CalcError);
      expect(() => solveDilution({ ...good, finalConc: q(1, 'mg/mL'), mw: bad })).toThrow(CalcError);
    }
    expect(() => solveDilution({ ...good, finalVolume: q(10, 'mg') })).toThrow(/must be a volume/);
    expect(() => solveDilution({ ...good, stockConc: q(200, 'mL') })).toThrow(/must be a concentration/);
    expect(() => solveDilution({ ...good, stockConc: q(200, 'banana') })).toThrow(/Unknown unit "banana"/);
    expect(() => solveDilution({ ...good, stockConc: q('200' as unknown as number, 'mM') })).toThrow(/not a number/);
    // A product too large for a double is an error, not Infinity.
    expect(() => solveDilution({ stockConc: q(1e300, 'M'), stockVolume: q(1e300, 'L'), finalConc: q(1e-300, 'M') })).toThrow(CalcError);
  });

  it('needs exactly one unknown, unless told which', () => {
    expect(() => solveDilution({ stockConc: q(200, 'mM'), finalConc: q(5, 'mM') })).toThrow(/all but one/);
    const all = { stockConc: q(200, 'mM'), stockVolume: q(1, 'mL'), finalConc: q(5, 'mM'), finalVolume: q(10, 'mL') };
    expect(() => solveDilution(all)).toThrow(/Leave one value empty/);
    // Naming the unknown ignores what is still in that box.
    expect(solveDilution(all, 'stockVolume').stockVolume).toEqual(q(250, `${MICRO}L`));
    expect(run('dilution', { stockConc: { value: 200 }, stockVolume: { value: 999 }, finalConc: { value: 5 }, finalVolume: { value: 10 } }, 'stockVolume')[0])
      .toBe(`Stock: 250 ${MICRO}L of 200 mM`);
    expect(() => run('dilution', { stockConc: { value: 200 } }, 'banana')).toThrow(/Cannot solve for "banana"/);
    expect(() => run('dilution', { stockConc: { value: 200 }, finalConc: { value: 5 } }, 'stockVolume')).toThrow(/Enter the final volume/);
  });
});

describe('molarity', () => {
  it('APV: 10 mg in 10 mL, MW 197.13, is about 5.07 mM', () => {
    // 0.010 g / 197.13 g/mol = 5.07279e-5 mol; / 0.010 L = 5.07279e-3 M = 5.073 mM
    const r = solveMolarity({ mass: q(10, 'mg'), volume: q(10, 'mL'), mw: 197.13 });
    expect(r.solvedFor).toBe('concentration');
    expect(r.concentration.unit).toBe('mM');
    expect(r.concentration.value).toBeCloseTo(5.07279, 5);
    expect(r.massConcentration).toEqual(q(1, 'mg/mL'));
    expect(run('molarity', { mass: { value: 10 }, volume: { value: 10 }, mw: { value: 197.13 } })).toEqual([
      'Concentration: 5.073 mM', 'From: 10 mg in 10 mL', 'MW: 197.13 g/mol', 'Same as: 1 mg/mL', `Amount: 50.73 ${MICRO}mol`,
    ]);
  });

  it('HEPES: 20.97 g in 250 mL, MW 238.30, is about 352 mM', () => {
    // 20.97 / 238.30 = 0.0879983 mol; / 0.250 L = 0.351993 M = 352.0 mM
    const r = solveMolarity({ mass: q(20.97, 'g'), volume: q(250, 'mL'), mw: 238.30 });
    expect(r.concentration.unit).toBe('mM');
    expect(r.concentration.value).toBeCloseTo(351.993, 3);
    expect(formatQuantity(r.concentration)).toBe('352 mM');
    // The paper's misprinted MW of 283.3 would have given 296 mM: 20.97 / 283.3 / 0.25 = 0.29608 M.
    expect(formatQuantity(solveMolarity({ mass: q(20.97, 'g'), volume: q(250, 'mL'), mw: 283.3 }).concentration)).toBe('296.1 mM');
  });

  it('glucose: 1 M in 10 mL, MW 180.16, needs 1.802 g', () => {
    // 1 mol/L × 0.010 L × 180.16 g/mol = 1.8016 g
    const r = solveMolarity({ concentration: q(1, 'M'), volume: q(10, 'mL'), mw: 180.16 });
    expect(r.solvedFor).toBe('mass');
    expect(r.mass.unit).toBe('g');
    expect(r.mass.value).toBeCloseTo(1.8016, 10);
    expect(r.amount).toEqual(q(10, 'mmol'));
    expect(run('molarity', { concentration: { value: 1, unit: 'M' }, volume: { value: 10 }, mw: { value: 180.16 } }))
      .toEqual(['Weigh: 1.802 g', 'For: 10 mL at 1 M', 'MW: 180.16 g/mol', 'Amount: 10 mmol']);
    // And back: 1.802 g to 10 mL is 1.802 / 180.16 / 0.010 = 1.00022 M, which is 1 M to four figures.
    expect(formatQuantity(solveMolarity({ mass: q(1.802, 'g'), volume: q(10, 'mL'), mw: 180.16 }).concentration)).toBe('1 M');
  });

  it('solves the volume', () => {
    // 1.802 g / 180.16 g/mol = 0.0100022 mol; / 1 M = 10.0022 mL
    const r = solveMolarity({ mass: q(1.802, 'g'), concentration: q(1, 'M'), mw: 180.16 });
    expect(r.volume.unit).toBe('mL');
    expect(r.volume.value).toBeCloseTo(10.0022, 4);
    expect(run('molarity', { mass: { value: 1.802, unit: 'g' }, concentration: { value: 1, unit: 'M' }, mw: { value: 180.16 } }))
      .toEqual(['Volume: 10 mL', 'From: 1.802 g at 1 M', 'MW: 180.16 g/mol', 'Amount: 10 mmol']);
  });

  it('needs no molecular weight for a mass-per-volume concentration', () => {
    // 100 µg/mL × 30 mL = 3000 µg = 3 mg
    expect(solveMolarity({ concentration: q(100, 'ug/mL'), volume: q(30, 'mL') }).mass).toEqual(q(3, 'mg'));
    // 10 mg in 10 mL = 1 mg/mL
    expect(solveMolarity({ mass: q(10, 'mg'), volume: q(10, 'mL') }).concentration).toEqual(q(1, 'mg/mL'));
    expect(run('molarity', { concentration: { value: 100, unit: 'ug/mL' }, volume: { value: 30 } }))
      .toEqual(['Weigh: 3 mg', `For: 30 mL at 100 ${MICRO}g/mL`]);
  });

  it('takes the molecular weight in kDa', () => {
    // An antibody: 1 mg in 1 mL, 150 kDa = 150000 g/mol: 1 g/L / 150000 = 6.6667e-6 M = 6.667 µM
    expect(run('molarity', { mass: { value: 1 }, volume: { value: 1 }, mw: { value: 150, unit: 'kDa' } })[0]).toBe(`Concentration: 6.667 ${MICRO}M`);
  });

  it('refuses a molar concentration without MW, and impossible input', () => {
    expect(() => solveMolarity({ concentration: q(1, 'M'), volume: q(10, 'mL') })).toThrow(/molecular weight/);
    expect(() => solveMolarity({ mass: q(1, 'g'), concentration: q(1, 'M') })).toThrow(CalcError);
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => solveMolarity({ mass: q(bad, 'mg'), volume: q(10, 'mL'), mw: 100 })).toThrow(CalcError);
      expect(() => solveMolarity({ mass: q(10, 'mg'), volume: q(bad, 'mL'), mw: 100 })).toThrow(CalcError);
      expect(() => solveMolarity({ mass: q(10, 'mg'), volume: q(10, 'mL'), mw: bad })).toThrow(CalcError);
      expect(() => solveMolarity({ concentration: q(bad, 'mM'), volume: q(10, 'mL'), mw: 100 })).toThrow(CalcError);
    }
    expect(() => solveMolarity({ mass: q(10, 'mL'), volume: q(10, 'mL'), mw: 100 })).toThrow(/must be a mass/);
    expect(() => solveMolarity({ mass: q(10, 'mg'), concentration: q(5, '%'), mw: 100 })).toThrow(CalcError);
    expect(() => solveMolarity({ mass: q(10, 'mg') })).toThrow(/all but one/);
    expect(() => run('molarity', { mass: { value: 10 }, volume: { value: 10 }, mw: { value: 100, unit: 'mg' } })).toThrow(/g\/mol or kDa/);
  });
});

describe('convert', () => {
  it.each([
    [1, 'kg', 'g', 1000], [20.97, 'g', 'mg', 20970], [0.8, 'mg', 'ug', 800], [250, 'ng', 'ug', 0.25], [5, 'pg', 'ng', 0.005],
    [1.5, 'L', 'mL', 1500], [250, 'uL', 'mL', 0.25], [1543, 'uL', 'mL', 1.543], [2, 'uL', 'nL', 2000],
    [0.352, 'M', 'mM', 352], [5, 'mM', 'uM', 5000], [50, 'nM', 'pM', 50000], [250, 'uM', 'mM', 0.25],
    [1, 'mg/mL', 'ug/mL', 1000], [1, 'mg/mL', 'g/L', 1], [1, 'mg/mL', 'ug/uL', 1], [100, 'ug/mL', 'ng/uL', 100],
    [100, 'ug/mL', 'mg/mL', 0.1], [50, 'ng/mL', 'ug/mL', 0.05],
    [1, '% w/v', 'mg/mL', 10], [4, '% w/v', 'g/L', 40], [5, 'mg/mL', '% w/v', 0.5], // 1% w/v = 1 g/100 mL = 10 mg/mL
    [35, 'mm', 'cm', 3.5], [0.2, 'um', 'nm', 200], [1, 'm', 'cm', 100], [10, 'cm', 'mm', 100],
    [10, 'mmol', 'umol', 10000], [90, 'min', 'h', 1.5], [2, 'h', 's', 7200],
  ])('%d %s -> %s = %d', (value, from, to, expected) => {
    const result = convert(q(value, from), to);
    expect(result.unit).toBe(normalizeUnit(to));
    expect(result.value).toBeCloseTo(expected, 9);
  });

  it('converts temperatures', () => {
    expect(convert(q(37, '°C'), '°F').value).toBeCloseTo(98.6, 9); // 37 × 9/5 + 32
    expect(convert(q(98.6, '°F'), '°C').value).toBeCloseTo(37, 9);
    expect(convert(q(37, '°C'), 'K').value).toBeCloseTo(310.15, 9); // 37 + 273.15
    expect(convert(q(-40, '°C'), '°F').value).toBeCloseTo(-40, 9);
    expect(convert(q(-80, 'C'), '°F').value).toBeCloseTo(-112, 9); // -80 × 1.8 + 32
    expect(() => convert(q(-80, 'C'), 'F')).toThrow(/Unknown unit "F"/); // F alone is not accepted as Fahrenheit
    expect(convert(q(0, 'K'), '°C').value).toBeCloseTo(-273.15, 9);
    expect(convert(q(4, '°C'), '°C')).toEqual(q(4, '°C'));
    expect(() => convert(q(-300, '°C'), 'K')).toThrow(/absolute zero/);
    expect(() => convert(q(-1, 'K'), '°C')).toThrow(CalcError);
  });

  it('crosses molar and mass with a molecular weight', () => {
    // 5 mg/mL APV / 197.13 g/mol = 0.0253640 mol/L = 25.364 mM
    expect(convert(q(5, 'mg/mL'), 'mM', 197.13).value).toBeCloseTo(25.3640, 3);
    // 0.5 mM glucose × 180.16 g/mol = 0.09008 g/L = 90.08 µg/mL
    expect(convert(q(0.5, 'mM'), 'ug/mL', 180.16).value).toBeCloseTo(90.08, 9);
    // 1 M NaCl = 58.44 g/L = 5.844% w/v
    expect(convert(q(1, 'M'), '% w/v', 58.44).value).toBeCloseTo(5.844, 9);
    // 58.44 g NaCl = 1 mol; 10 mmol glucose = 1.8016 g
    expect(convert(q(58.44, 'g'), 'mol', 58.44).value).toBeCloseTo(1, 12);
    expect(convert(q(10, 'mmol'), 'g', 180.16).value).toBeCloseTo(1.8016, 9);
    expect(() => convert(q(5, 'mg/mL'), 'mM')).toThrow(/molecular weight/);
    expect(() => convert(q(5, 'mg/mL'), 'mM', 0)).toThrow(CalcError);
    expect(() => convert(q(5, 'mg/mL'), 'mM', Number.NaN)).toThrow(CalcError);
  });

  it('refuses conversions that are not physically valid', () => {
    expect(() => convert(q(1, 'mL'), 'mg')).toThrow(/Cannot convert mL to mg/);
    expect(() => convert(q(1, 'mL'), 'mg', 100)).toThrow(CalcError); // a MW is not a density
    expect(() => convert(q(5, '%'), 'mg/mL')).toThrow(/no stated basis/);
    expect(() => convert(q(5, '% v/v'), 'mg/mL')).toThrow(CalcError);
    expect(() => convert(q(5, 'mM'), 'mg')).toThrow(CalcError);
    expect(() => convert(q(5, 'cm'), 'mL')).toThrow(CalcError);
    expect(() => convert(q(5, '°C'), 'mL')).toThrow(CalcError);
    expect(() => convert(q(5, 'banana'), 'mL')).toThrow(/Unknown unit "banana"/);
    expect(() => convert(q(5, 'mL'), 'banana')).toThrow(/Unknown unit "banana"/);
    expect(() => convert(q(5, 'mL'), '')).toThrow(CalcError);
    expect(() => convert(q(-5, 'mL'), 'L')).toThrow(/negative/);
    expect(() => convert(q(Number.NaN, 'mL'), 'L')).toThrow(/not a number/);
    expect(() => convert(q(Number.POSITIVE_INFINITY, 'mL'), 'L')).toThrow(CalcError);
    expect(convert(q(0, 'mL'), 'L')).toEqual(q(0, 'L'));
  });

  it('shows one unit or every matching unit on the form', () => {
    expect(run('convert', { value: { value: 20.97, unit: 'g' }, to: { value: 0, unit: 'mg' } })).toEqual(['Result: 20970 mg', 'From: 20.97 g']);
    // A conversion is exact: six typed figures stay six.
    expect(run('convert', { value: { value: 123456, unit: 'ug' }, to: { value: Number.NaN, unit: 'mg' } })[0]).toBe('Result: 123.456 mg');
    expect(run('convert', { value: { value: 5, unit: 'mg/ml' } })).toEqual([
      'Value: 5 mg/mL', 'Equals: 5 g/L', `Equals: 5000 ${MICRO}g/mL`, `Equals: 5000 ng/${MICRO}L`, `Equals: 5 ${MICRO}g/${MICRO}L`, 'Equals: 0.5% w/v',
    ]);
    expect(run('convert', { value: { value: 5, unit: 'mg/mL' }, to: { value: 0, unit: 'mM' }, mw: { value: 197.13 } }))
      .toEqual(['Result: 25.36 mM', 'From: 5 mg/mL', 'MW: 197.13 g/mol']);
    expect(run('convert', { value: { value: 37, unit: '°C' } })).toEqual(['Value: 37 °C', 'Equals: 98.6 °F', 'Equals: 310.15 K']);
    expect(run('convert', { value: { value: 100, unit: '°F' }, to: { value: 0, unit: '°C' } })[0]).toBe('Result: 37.78 °C'); // 68 × 5/9 = 37.777...
    // 1 g is a million µg: units that need a power of ten are left out of the list.
    expect(run('convert', { value: { value: 1, unit: 'g' } })).toEqual(['Value: 1 g', 'Equals: 0.001 kg', 'Equals: 1000 mg']);
    expect(() => run('convert', {})).toThrow(/Enter the value/);
    expect(() => run('convert', { value: { value: 5, unit: 'U/mL' } })).toThrow(CalcError);
  });
});

describe('centrifuge', () => {
  it('1500 rpm at 10 cm is about 252 x g', () => {
    // 1.118e-5 × 10 × 1500² = 1.118e-5 × 10 × 2 250 000 = 251.55
    expect(rcfFromRpm(1500, 10)).toBeCloseTo(251.55, 9);
    expect(run('centrifuge', { rpm: { value: 1500 }, radius: { value: 10 } })).toEqual([
      'RCF: 252 x g', 'From: 1500 rpm at r = 10 cm', 'Formula: 1.118 × 10^-5 × r(cm) × rpm²',
    ]);
  });

  it('gives the speed for a wanted RCF', () => {
    // rpm = sqrt(252 / (1.118e-5 × 10)) = sqrt(2 254 025.04) = 1501.34
    expect(rpmFromRcf(252, 10)).toBeCloseTo(1501.34, 2);
    expect(run('centrifuge', { rcf: { value: 252 }, radius: { value: 100, unit: 'mm' } })).toEqual([
      'Speed: 1501 rpm', 'For: 252 x g at r = 10 cm', 'Formula: 1.118 × 10^-5 × r(cm) × rpm²',
    ]);
    // 300 x g at 15 cm: sqrt(300 / 1.677e-4) = sqrt(1 788 908.8) = 1337.5
    expect(run('centrifuge', { rcf: { value: 300 }, radius: { value: 15 } }, 'rpm')[0]).toBe('Speed: 1338 rpm');
  });

  it('handles a microcentrifuge and goes there and back', () => {
    // 13 000 rpm at 8.4 cm: 1.118e-5 × 8.4 × 1.69e8 = 15 871.1, shown to four figures
    expect(rcfFromRpm(13000, 8.4)).toBeCloseTo(15871.128, 3);
    expect(run('centrifuge', { rpm: { value: 13000 }, radius: { value: 8.4 } })[0]).toBe('RCF: 15870 x g');
    for (const rpm of [200, 1500, 4000, 13000, 100000]) {
      expect(rpmFromRcf(rcfFromRpm(rpm, 7.3), 7.3)).toBeCloseTo(rpm, 6);
    }
  });

  it('refuses impossible input', () => {
    for (const bad of [0, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => rcfFromRpm(bad, 10)).toThrow(CalcError);
      expect(() => rcfFromRpm(1500, bad)).toThrow(CalcError);
      expect(() => rpmFromRcf(bad, 10)).toThrow(CalcError);
      expect(() => rpmFromRcf(300, bad)).toThrow(CalcError);
    }
    expect(() => run('centrifuge', { rpm: { value: 1500 } })).toThrow(/rotor radius/);
    expect(() => run('centrifuge', { radius: { value: 10 } })).toThrow(/all but one/);
    expect(() => run('centrifuge', { rpm: { value: 1500 }, rcf: { value: 252 }, radius: { value: 10 } })).toThrow(/Leave one value empty/);
    expect(() => run('centrifuge', { rpm: { value: 1500 }, radius: { value: 10, unit: 'mL' } })).toThrow(/must be a length/);
  });
});

describe('cell counting', () => {
  it('turns hemocytometer counts into cells per mL', () => {
    // (52 + 48 + 61 + 55) / 4 = 54 per 0.1 µL; × 2 (trypan blue) × 10 000 = 1 080 000 per mL
    expect(cellsPerMl([52, 48, 61, 55], 2)).toBe(1080000);
    expect(cellsPerMl([100])).toBe(1000000); // 100 per 0.1 µL, undiluted
    expect(cellsPerMl([0, 0, 0, 0])).toBe(0);
    expect(cellsPerMl([10, 11], 1)).toBeCloseTo(105000, 6);
  });

  it('gives the volume for a cell number and the cells in a volume', () => {
    // 500 000 cells / 1 080 000 per mL = 0.46296 mL = 463 µL
    const volume = volumeForCells(500000, 1080000);
    expect(volume.unit).toBe(`${MICRO}L`);
    expect(volume.value).toBeCloseTo(462.963, 3);
    // 1 080 000 per mL × 0.1 mL = 108 000 per well; × 4 mL = 4 320 000 in the tube
    expect(cellsInVolume(1080000, q(100, 'uL'))).toBeCloseTo(108000, 6);
    expect(cellsInVolume(1080000, q(4, 'mL'))).toBeCloseTo(4320000, 6);
  });

  it('shows the working on the form', () => {
    expect(run('cells', {
      sq1: { value: 52 }, sq2: { value: 48 }, sq3: { value: 61 }, sq4: { value: 55 },
      dilution: { value: 2 }, target: { value: 500000 }, volume: { value: 100 }, suspension: { value: 4 },
    })).toEqual([
      'Density: 1.08 × 10^6 cells/mL', 'Mean: 54 per square (4 squares)', 'Working: 54 × 2 × 10^4 per mL',
      `Volume needed: 463 ${MICRO}L for 5 × 10^5 cells`, `Cells per well: 1.08 × 10^5 in 100 ${MICRO}L`, 'Total cells: 4.32 × 10^6 in 4 mL',
    ]);
  });

  it('warns about a thin count and about a tube that is too small', () => {
    // 12 + 9 = 21 cells: mean 10.5 × 10^4 = 105 000 per mL, with a counting error near 20%
    expect(run('cells', { sq1: { value: 12 }, sq2: { value: 9 } })).toEqual([
      'Density: 1.05 × 10^5 cells/mL', 'Mean: 10.5 per square (2 squares)', 'Working: 10.5 × 1 × 10^4 per mL', 'Low count: 21 cells, aim for 100+',
    ]);
    // 2 000 000 cells / 1 000 000 per mL = 2 mL, but the tube holds 1 mL.
    expect(run('cells', { sq1: { value: 100 }, target: { value: 2e6 }, suspension: { value: 1 } })).toContain('Not enough: need 2 mL, have 1 mL');
  });

  it('refuses impossible input', () => {
    expect(() => cellsPerMl([])).toThrow(/at least one/);
    expect(() => cellsPerMl([10, -1])).toThrow(/negative/);
    expect(() => cellsPerMl([10, Number.NaN])).toThrow(CalcError);
    expect(() => cellsPerMl([10, Number.POSITIVE_INFINITY])).toThrow(CalcError);
    expect(() => cellsPerMl([10], 0.5)).toThrow(/at least 1/);
    expect(() => cellsPerMl([10], 0)).toThrow(CalcError);
    expect(() => cellsPerMl([10], Number.NaN)).toThrow(CalcError);
    expect(() => volumeForCells(1e5, 0)).toThrow(/No cells were counted/);
    expect(() => volumeForCells(0, 1e6)).toThrow(CalcError);
    expect(() => volumeForCells(-5, 1e6)).toThrow(CalcError);
    expect(() => cellsInVolume(1e6, q(0, 'mL'))).toThrow(CalcError);
    expect(() => cellsInVolume(1e6, q(1, 'mg'))).toThrow(/must be a volume/);
    expect(() => run('cells', {})).toThrow(/at least one/);
    expect(() => run('cells', { sq1: { value: 0 }, target: { value: 1e5 } })).toThrow(/No cells were counted/);
  });
});

describe('enzyme units', () => {
  it('papain: 50 U from a 32.4 U/mL lot is 1.543 mL (1543 µL)', () => {
    // 50 U / 32.4 U/mL = 1.54321 mL = 1543.21 µL
    const r = enzymeAmount({ units: q(50, 'U'), activity: q(32.4, 'U/mL') });
    expect(r.volume!.unit).toBe('mL');
    expect(r.volume!.value).toBeCloseTo(1.54321, 5);
    expect(r.mass).toBeUndefined();
    expect(run('enzyme', { units: { value: 50 }, activity: { value: 32.4 } })).toEqual([
      'Pipette: 1.543 mL', `Same as: 1543 ${MICRO}L`, 'Working: 50 U ÷ 32.4 U/mL',
    ]);
  });

  it('handles other ways a lot is labelled', () => {
    // 5 U at 0.5 U/µL = 10 µL
    expect(enzymeAmount({ units: q(5, 'U'), activity: q(0.5, 'U/uL') }).volume).toEqual(q(10, `${MICRO}L`));
    // 500 mU = 0.5 U at 10 U/mL = 0.05 mL = 50 µL
    expect(enzymeAmount({ units: q(500, 'mU'), activity: q(10, 'U/mL') }).volume).toEqual(q(50, `${MICRO}L`));
    // A powder: 50 U at 20 U/mg = 2.5 mg, no volume without a stock concentration
    const powder = enzymeAmount({ units: q(50, 'U'), activity: q(20, 'U/mg') });
    expect(powder.mass).toEqual(q(2.5, 'mg'));
    expect(powder.volume).toBeUndefined();
    expect(run('enzyme', { units: { value: 50 }, activity: { value: 20, unit: 'U/mg' } })).toEqual(['Weigh: 2.5 mg', 'Working: 50 U ÷ 20 U/mg']);
    // The powder at 10 mg/mL: 20 U/mg × 10 mg/mL = 200 U/mL; 50 / 200 = 0.25 mL = 250 µL
    const dissolved = enzymeAmount({ units: q(50, 'U'), activity: q(20, 'U/mg'), stockConc: q(10, 'mg/mL') });
    expect(dissolved.volume).toEqual(q(250, `${MICRO}L`));
    expect(dissolved.activityPerMl).toEqual(q(200, 'U/mL'));
    expect(run('enzyme', { units: { value: 50 }, activity: { value: 20, unit: 'U/mg' }, stock: { value: 10 } })).toEqual([
      `Pipette: 250 ${MICRO}L`, 'Stock activity: 200 U/mL', 'Enzyme mass: 2.5 mg', 'Working: 50 U ÷ 200 U/mL',
    ]);
  });

  it('refuses impossible input', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => enzymeAmount({ units: q(bad, 'U'), activity: q(32.4, 'U/mL') })).toThrow(CalcError);
      expect(() => enzymeAmount({ units: q(50, 'U'), activity: q(bad, 'U/mL') })).toThrow(CalcError);
      expect(() => enzymeAmount({ units: q(50, 'U'), activity: q(20, 'U/mg'), stockConc: q(bad, 'mg/mL') })).toThrow(CalcError);
    }
    expect(() => enzymeAmount({ units: q(50, 'mg'), activity: q(32.4, 'U/mL') })).toThrow(/enzyme units/);
    expect(() => enzymeAmount({ units: q(50, 'U'), activity: q(32.4, 'mg/mL') })).toThrow(/U\/mL or U\/mg/);
    expect(() => enzymeAmount({ units: q(50, 'U'), activity: q(20, 'U/mg'), stockConc: q(10, 'mM') })).toThrow(CalcError);
    expect(() => run('enzyme', { units: { value: 50 } })).toThrow(/lot activity/);
    expect(() => run('enzyme', { activity: { value: 32.4 } })).toThrow(/units needed/);
  });
});

describe('percent solutions', () => {
  it('gives grams for % w/v', () => {
    // 4% w/v = 4 g per 100 mL
    expect(percentSolution(q(4, '% w/v'), q(100, 'mL')).solute).toEqual(q(4, 'g'));
    // 0.9 g per 100 mL × 500 mL = 4.5 g
    expect(percentSolution(q(0.9, '% w/v'), q(500, 'mL')).solute).toEqual(q(4.5, 'g'));
    // 0.1 g per 100 mL × 10 mL = 0.01 g = 10 mg
    expect(percentSolution(q(0.1, '%w/v'), q(10, 'mL')).solute).toEqual(q(10, 'mg'));
    // 4 g per 100 mL × 1 L = 40 g
    expect(percentSolution(q(4, '% w/v'), q(1, 'L')).solute).toEqual(q(40, 'g'));
    expect(run('percent', { percent: { value: 4 }, volume: { value: 100 } })).toEqual([
      'Weigh: 4 g', 'Bring to: 100 mL', 'Working: 4% w/v = 4 g per 100 mL',
    ]);
  });

  it('gives mL for % v/v', () => {
    // 70 mL per 100 mL × 500 mL = 350 mL, leaving about 150 mL
    const r = percentSolution(q(70, '% v/v'), q(500, 'mL'));
    expect(r.solute).toEqual(q(350, 'mL'));
    expect(r.diluentVolume).toEqual(q(150, 'mL'));
    // 0.1 mL per 100 mL × 50 mL = 0.05 mL = 50 µL of Triton
    expect(percentSolution(q(0.1, '% v/v'), q(50, 'mL')).solute).toEqual(q(50, `${MICRO}L`));
    expect(percentSolution(q(100, '% v/v'), q(50, 'mL')).diluentVolume).toEqual(q(0, 'mL'));
    expect(run('percent', { percent: { value: 70, unit: '% v/v' }, volume: { value: 500 } })).toEqual([
      'Measure: 350 mL', 'Bring to: 500 mL', 'Diluent: about 150 mL', 'Working: 70% v/v = 70 mL per 100 mL',
    ]);
  });

  it('refuses impossible input', () => {
    expect(() => percentSolution(q(4, '%'), q(100, 'mL'))).toThrow(/w\/v .* or % v\/v/);
    expect(() => percentSolution(q(4, '% w/w'), q(100, 'mL'))).toThrow(CalcError);
    expect(() => percentSolution(q(4, 'mM'), q(100, 'mL'))).toThrow(CalcError);
    expect(() => percentSolution(q(101, '% v/v'), q(100, 'mL'))).toThrow(/above 100%/);
    for (const bad of [0, -4, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => percentSolution(q(bad, '% w/v'), q(100, 'mL'))).toThrow(CalcError);
      expect(() => percentSolution(q(4, '% w/v'), q(bad, 'mL'))).toThrow(CalcError);
    }
    expect(() => percentSolution(q(4, '% w/v'), q(100, 'g'))).toThrow(/must be a volume/);
    expect(() => run('percent', { volume: { value: 100 } })).toThrow(/percentage/);
  });
});

describe('CALCULATORS registry', () => {
  it('lists the calculators in the order the phone shows them', () => {
    expect(CALCULATORS.map((c) => c.id)).toEqual(['dilution', 'molarity', 'convert', 'centrifuge', 'cells', 'enzyme', 'percent']);
  });

  it('describes every field well enough to build a form', () => {
    for (const calculator of CALCULATORS) {
      expect(calculator.title).not.toBe('');
      expect(calculator.description).not.toBe('');
      const keys = calculator.fields.map((f) => f.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const field of calculator.fields) {
        expect(field.label).not.toBe('');
        for (const unit of field.unitChoices ?? []) expect(normalizeUnit(unit)).toBe(unit); // canonical spellings only
        if (field.defaultUnit !== undefined) expect(field.unitChoices).toContain(field.defaultUnit);
      }
      for (const option of calculator.solveFor ?? []) expect(keys).toContain(option.key);
    }
  });

  it('uses the default unit of a field when the form sends none', () => {
    // Defaults: stock mM, stock volume µL, final mM, final volume mL.
    expect(run('dilution', { stockConc: { value: 200 }, finalConc: { value: 5 }, finalVolume: { value: 10, unit: '' } })[0])
      .toBe(`Stock: 250 ${MICRO}L of 200 mM`);
    expect(run('dilution', { stockConc: { value: 200, unit: 'mmol/L' }, finalConc: { value: 5000, unit: 'uM' }, finalVolume: { value: 0.01, unit: 'l' } })[0])
      .toBe(`Stock: 250 ${MICRO}L of 200 mM`);
  });

  it('throws CalcError, a real Error with a readable message, for unusable form input', () => {
    const error = (() => {
      try {
        run('dilution', { stockConc: { value: Number.NaN }, finalConc: { value: 5 }, finalVolume: { value: 10 } });
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(CalcError);
    expect(error).toBeInstanceOf(Error);
    expect((error as CalcError).name).toBe('CalcError');
    expect((error as CalcError).message).toBe('The stock concentration is not a number.');
    for (const calculator of CALCULATORS) {
      expect(() => calculator.compute({})).toThrow(CalcError);
      expect(() => calculator.compute(undefined as unknown as Record<string, undefined>)).toThrow(CalcError);
      const zeros = Object.fromEntries(calculator.fields.map((f) => [f.key, { value: 0 }]));
      expect(() => calculator.compute(zeros, calculator.solveFor?.[0].key)).toThrow(CalcError);
      const junk = Object.fromEntries(calculator.fields.map((f) => [f.key, { value: Number.NaN, unit: 'banana' }]));
      expect(() => calculator.compute(junk, calculator.solveFor?.[0].key)).toThrow(CalcError);
    }
  });

  it('treats a missing value as an empty box, and NaN as a typing error', () => {
    const empty = { value: undefined as unknown as number };
    expect(run('dilution', { stockConc: { value: 200 }, stockVolume: empty, finalConc: { value: 5 }, finalVolume: { value: 10 } })[0])
      .toBe(`Stock: 250 ${MICRO}L of 200 mM`);
    expect(() => run('dilution', { stockConc: { value: 200 }, stockVolume: { value: Number.NaN }, finalConc: { value: 5 }, finalVolume: { value: 10 } }))
      .toThrow(/Leave one value empty/);
  });

  it('writes lines the glasses font can draw', () => {
    const lines = [
      ...run('dilution', { stockConc: { value: 1, unit: 'mg/mL' }, finalConc: { value: 50, unit: 'uM' }, finalVolume: { value: 10 }, mw: { value: 197.13 } }),
      ...run('molarity', { mass: { value: 10 }, volume: { value: 10 }, mw: { value: 197.13 } }),
      ...run('convert', { value: { value: 37, unit: '°C' } }),
      ...run('convert', { value: { value: 5, unit: 'mg/mL' }, mw: { value: 197.13 } }),
      ...run('centrifuge', { rpm: { value: 1500 }, radius: { value: 10 } }),
      ...run('cells', { sq1: { value: 12 }, sq2: { value: 9 }, target: { value: 1e5 }, volume: { value: 100 }, suspension: { value: 0.5 } }),
      ...run('enzyme', { units: { value: 50 }, activity: { value: 32.4 } }),
      ...run('percent', { percent: { value: 70, unit: '% v/v' }, volume: { value: 500 } }),
      formatNumber(1.5e-7), scaleText(`{300–500 ${MICRO}L} and {1.5 × 10^6 cells}`, 2),
    ];
    for (const text of lines) {
      // The font has no micro sign; glassesText swaps in Greek mu. Nothing else may change, and nothing may become "?".
      expect(glassesText(text)).toBe(text.replaceAll(MICRO, GREEK_MU));
    }
  });

  // Bench-sized numbers (three digits, 0.001 to 10 000), then absurd ones (eight digits, 1e-30 to 1e30).
  it.each([
    [-3, 4, 3, 1000],
    [-30, 30, 8, 300],
  ])('keeps every line within 40 characters and free of NaN: 1e%i to 1e%i, %i digits', (low, high, digits, atLeast) => {
    const next = generator(197);
    const number = () => Number((10 ** (low + next() * (high - low))).toPrecision(digits));
    const pick = <T>(items: T[]): T => items[Math.floor(next() * items.length)];
    let computed = 0;
    for (let i = 0; i < 4000; i++) {
      const calculator = CALCULATORS[i % CALCULATORS.length];
      const solveFor = calculator.solveFor ? pick(calculator.solveFor).key : undefined;
      const input: Record<string, { value: number; unit?: string }> = {};
      for (const field of calculator.fields) {
        if (field.key === solveFor || (field.optional && next() < 0.5)) continue;
        input[field.key] = { value: number(), unit: field.unitChoices ? pick(field.unitChoices) : undefined };
      }
      let lines;
      try {
        lines = calculator.compute(input, solveFor);
      } catch (e) {
        expect(e).toBeInstanceOf(CalcError); // random units often do not go together; that must be the only failure
        expect((e as CalcError).message).not.toMatch(/NaN|Infinity|undefined/);
        continue;
      }
      computed += 1;
      expect(lines.length).toBeGreaterThan(0);
      for (const { label, value } of lines) {
        const text = `${label}: ${value}`;
        expect(text, `${calculator.id} ${JSON.stringify(input)}`).not.toMatch(/NaN|Infinity|undefined|\?|e[+-]\d/);
        expect(text.length, `${calculator.id}: ${text}`).toBeLessThanOrEqual(40);
        expect(label.length).toBeGreaterThan(0);
      }
    }
    expect(computed).toBeGreaterThan(atLeast);
  });
});
