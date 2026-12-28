import { describe, expect, it, vi } from 'vitest';
import { CALCULATORS, type CalcResultLine, type Calculator } from '../src/core/calc';
import type { AppState } from '../src/core/types';
import { BODY_LINES, INNER_W } from '../src/glasses/pages';
import { glassesText, lineCount } from '../src/glasses/text';
import {
  buildInput, commaNote, containsToken, convertTargets, fitGlassesLine, fitsGlassesLine, givenLine, glassesLines,
  GLASSES_MAX_CHARS, GLASSES_MAX_LINES, initialFormState, layoutFields, lineText, noteMatches, parseNumberInput, resultText,
  runCalculator, settledWithin, unitGroups, unitOnlySource, unseenInputs, visibleFields, type CalcFormState,
} from '../src/phone/views/calc';

const MICRO = '\u00b5';

function calculator(id: string): Calculator {
  const found = CALCULATORS.find((c) => c.id === id);
  if (!found) throw new Error(`no calculator ${id}`);
  return found;
}

/** A form as the phone would hold it after typing `text` and choosing `unit`. */
function formOf(id: string, text: Record<string, string> = {}, unit: Record<string, string> = {}, solveFor?: string): CalcFormState {
  const form = initialFormState(calculator(id));
  Object.assign(form.text, text);
  Object.assign(form.unit, unit);
  if (solveFor !== undefined) form.solveFor = solveFor;
  return form;
}

function linesOf(id: string, form: CalcFormState): CalcResultLine[] {
  const outcome = runCalculator(calculator(id), form);
  if (!outcome.ok) throw new Error(`${id}: ${outcome.message}`);
  return outcome.lines;
}

/** What "Show on glasses" would send for a form. */
function glasses(id: string, text: Record<string, string>, unit: Record<string, string> = {}, solveFor?: string): string[] {
  const form = formOf(id, text, unit, solveFor);
  return glassesLines(calculator(id), form, linesOf(id, form));
}

/** Small deterministic generator, so a failing fuzz case can be reproduced. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

describe('parseNumberInput', () => {
  it.each([
    ['0.5', 0.5], ['0,5', 0.5], [' 0,5 ', 0.5], ['12', 12], ['12.', 12], ['12,', 12], ['.5', 0.5], [',5', 0.5],
    ['007', 7], ['0', 0], ['0,0', 0], ['0.000', 0], ['3.0', 3], ['58,44', 58.44], ['1234567', 1234567],
    ['-20', -20], ['\u221220', -20], ['+5', 5], ['-0,5', -0.5],
    ['1e6', 1e6], ['1E6', 1e6], ['2.5e-3', 0.0025], ['2,5e-3', 0.0025], ['2 x 10^5', 2e5], ['2\u00d710^5', 2e5], ['2*10^-3', 0.002],
    ['12 000', 12000], ['12\u00a0000', 12000],
    ['1,234.5', 1234.5], ['1.234,5', 1234.5], ['1,234,567', 1234567], ['1.234.567', 1234567], ['12,345,678.9', 12345678.9],
    ['\u0660\u066b\u0665', 0.5], ['\u06f1\u06f2', 12],
  ])('%j is %j', (typed, value) => expect(parseNumberInput(typed)).toBe(value));

  it('reads one comma as a decimal comma, also where an American would mean thousands', () => {
    expect(parseNumberInput('1,234')).toBe(1.234);
    expect(parseNumberInput('1,000')).toBe(1);
    expect(parseNumberInput('1.234')).toBe(1.234);
  });

  it.each(['', '   ', '-', '+', '.', ',', '\u2212'])('%j is an empty box, not an error', (typed) => {
    expect(parseNumberInput(typed)).toBeUndefined();
  });

  it.each([
    'abc', '5 mL', '1/2', '1,2,3', '1..2', '1.2.3', '1,23,456', '12,34.5', '1.234,5,6', '1e', 'e5', '1e5.5', '--5', '5-', '0x10',
    'Infinity', 'NaN', '1e400', '1e-400', '10^5', 'x10^5', '1,5,', '٠abc',
  ])('%j is not a number', (typed) => expect(parseNumberInput(typed)).toBeNaN());

  it('never returns Infinity or negative zero', () => {
    expect(Object.is(parseNumberInput('-0'), 0)).toBe(true);
    expect(Object.is(parseNumberInput('-0,00'), 0)).toBe(true);
    for (const typed of ['9'.repeat(400), '1e308', '1e309', '-1e309']) {
      const value = parseNumberInput(typed);
      expect(value === undefined || Number.isNaN(value) || Number.isFinite(value)).toBe(true);
    }
  });

  it('does not throw on anything', () => {
    for (const typed of [undefined, null, 5, {}, []] as unknown as string[]) expect(parseNumberInput(typed)).toBeUndefined();
    const next = generator(11);
    const alphabet = '0123456789.,-+eEx×^ *abc';
    for (let i = 0; i < 3000; i++) {
      let typed = '';
      for (let n = Math.floor(next() * 9); n > 0; n--) typed += alphabet[Math.floor(next() * alphabet.length)];
      const value = parseNumberInput(typed);
      expect(value === undefined || Number.isNaN(value) || Number.isFinite(value), typed).toBe(true);
    }
  });
});

describe('commaNote', () => {
  it('says how an ambiguous comma was read', () => {
    expect(commaNote('1,234')).toBe('Read as 1.234: the comma is a decimal point.');
    expect(commaNote('1,000')).toBe('Read as 1: the comma is a decimal point.');
    expect(commaNote(' 12,500 ')).toBe('Read as 12.5: the comma is a decimal point.');
  });

  it.each(['0,5', '0,500', '1,5', '1,2345', '1,234.5', '1,234,567', '1.234', 'abc', '', '1234'])('has nothing to say about %j', (typed) => {
    expect(commaNote(typed)).toBeUndefined();
  });
});

describe('the form behind a calculator', () => {
  it('starts every calculator with its default units and its first "solve for"', () => {
    for (const c of CALCULATORS) {
      const form = initialFormState(c);
      expect(form.text).toEqual({});
      expect(form.solveFor).toBe(c.solveFor?.[0]?.key);
      for (const field of c.fields) {
        if (!field.unitChoices?.length) expect(form.unit[field.key]).toBeUndefined();
        else if (unitOnlySource(c, field) !== undefined) expect(form.unit[field.key]).toBe('');
        else expect(field.unitChoices).toContain(form.unit[field.key]);
      }
    }
    expect(initialFormState(calculator('dilution')).unit).toMatchObject({ stockConc: 'mM', stockVolume: `${MICRO}L`, finalVolume: 'mL' });
  });

  it('gives no box to the value being solved for', () => {
    const c = calculator('dilution');
    expect(visibleFields(c, formOf('dilution')).map((f) => f.key)).toEqual(['stockConc', 'finalConc', 'finalVolume', 'mw']);
    expect(visibleFields(c, formOf('dilution', {}, {}, 'finalConc')).map((f) => f.key)).toEqual(['stockConc', 'stockVolume', 'finalVolume', 'mw']);
    expect(visibleFields(calculator('cells'), formOf('cells'))).toHaveLength(calculator('cells').fields.length);
  });

  it('turns typed text into the registry input: empty left out, garbage as NaN, old text of the solved box ignored', () => {
    const form = formOf('dilution', { stockConc: '0,5', stockVolume: '999', finalConc: 'abc', finalVolume: ' ' }, { stockConc: 'M' });
    const input = buildInput(calculator('dilution'), form);
    expect(input.stockConc).toEqual({ value: 0.5, unit: 'M' });
    expect(input.stockVolume).toBeUndefined();
    expect(input.finalConc?.value).toBeNaN();
    expect(input.finalVolume).toBeUndefined();
    expect(input.mw).toBeUndefined();
  });

  it('passes "Convert to" as a unit only', () => {
    const c = calculator('convert');
    expect(buildInput(c, formOf('convert', { value: '1' })).to).toBeUndefined();
    expect(buildInput(c, formOf('convert', { value: '1', to: '5' }, { to: 'g/L' })).to).toEqual({ value: 1, unit: 'g/L' });
  });

  it('lays the hemocytometer squares out as one row and everything else as single fields', () => {
    const items = layoutFields(calculator('cells').fields);
    expect(items[0]).toMatchObject({ kind: 'series', name: 'Squares' });
    expect(items[0].kind === 'series' && items[0].fields.map((f) => f.key)).toEqual(['sq1', 'sq2', 'sq3', 'sq4', 'sq5']);
    expect(items[0].kind === 'series' && items[0].hint).toContain('large square');
    expect(items.slice(1).every((item) => item.kind === 'field')).toBe(true);
    for (const c of CALCULATORS.filter((x) => x.id !== 'cells')) {
      expect(layoutFields(c.fields).every((item) => item.kind === 'field')).toBe(true);
    }
    // Every field appears exactly once, in order.
    for (const c of CALCULATORS) {
      const keys = layoutFields(c.fields).flatMap((item) => (item.kind === 'series' ? item.fields : [item.field]).map((f) => f.key));
      expect(keys).toEqual(c.fields.map((f) => f.key));
    }
  });

  it('groups a long unit list by what it measures, and leaves a short one flat', () => {
    const groups = unitGroups(calculator('convert').fields[0].unitChoices!);
    expect(groups?.map((g) => g.title)).toEqual(['Mass', 'Volume', 'Molar', 'Mass per volume', 'Amount', 'Length', 'Temperature']);
    expect(groups?.flatMap((g) => g.units)).toEqual(calculator('convert').fields[0].unitChoices);
    expect(unitGroups([`${MICRO}L`, 'mL', 'L'])).toBeUndefined();
    expect(unitGroups(['g/mol', 'kDa'])).toBeUndefined();
  });

  it('offers only the units the converter can reach', () => {
    const all = calculator('convert').fields[0].unitChoices!;
    expect(convertTargets(all, 'mL')).toEqual(['L', `${MICRO}L`, 'nL']);
    expect(convertTargets(all, '°C')).toEqual(['°F', 'K']);
    const fromMolar = convertTargets(all, 'mM');
    expect(fromMolar).toContain('mg/mL');
    expect(fromMolar).toContain(`${MICRO}M`);
    expect(fromMolar).not.toContain('mM');
    expect(fromMolar).not.toContain('mg');
    expect(convertTargets(all, 'nonsense')).toEqual([]);
  });
});

describe('runCalculator', () => {
  it('computes from what was typed, decimal comma included', () => {
    const form = formOf('dilution', { stockConc: '100', finalConc: '2,5', finalVolume: '10' });
    expect(linesOf('dilution', form).map(lineText)).toEqual([
      `Stock: 250 ${MICRO}L of 100 mM`, 'Diluent: 9.75 mL', 'Final: 10 mL at 2.5 mM', 'Dilution: 40-fold',
    ]);
  });

  it('follows the "solve for" choice and ignores what the hidden box still holds', () => {
    const form = formOf('dilution', { stockConc: '100', stockVolume: '500', finalVolume: '10', finalConc: '77' }, {}, 'finalConc');
    expect(linesOf('dilution', form).map(lineText)).toContain('Final: 10 mL at 5 mM');
  });

  it('says calmly what is missing or impossible, and never throws', () => {
    expect(runCalculator(calculator('dilution'), formOf('dilution'))).toEqual({ ok: false, message: 'Enter the stock concentration.' });
    const above = runCalculator(calculator('dilution'), formOf('dilution', { stockConc: '1', finalConc: '5', finalVolume: '10' }));
    expect(above.ok).toBe(false);
    expect(!above.ok && above.message).toMatch(/above the stock/);
    const zero = runCalculator(calculator('percent'), formOf('percent', { percent: '0', volume: '100' }));
    expect(!zero.ok && zero.message).toMatch(/greater than zero/);
    for (const c of CALCULATORS) {
      const outcome = runCalculator(c, initialFormState(c));
      expect(outcome.ok).toBe(false);
      expect(!outcome.ok && outcome.message.length).toBeGreaterThan(5);
    }
  });

  it('names the box whose text is not a number before asking for an empty one', () => {
    const outcome = runCalculator(calculator('molarity'), formOf('molarity', { concentration: 'abc' }));
    expect(outcome).toEqual({ ok: false, message: 'Concentration: "abc" is not a number.' });
    const long = runCalculator(calculator('percent'), formOf('percent', { percent: '4', volume: 'five hundred millilitres' }));
    expect(!long.ok && long.message).toBe('Final volume: "five hundred..." is not a number.');
  });
});

describe('containsToken', () => {
  it('finds a value only where it stands on its own', () => {
    expect(containsToken('Final: 10 mL at 5 mM', '5 mM')).toBe(true);
    expect(containsToken('Final: 10 mL at 2.5 mM', '5 mM')).toBe(false);
    expect(containsToken('Final: 10 mL at 15 mM', '5 mM')).toBe(false);
    expect(containsToken('Final: 10 mL at 5 mM', '10 m')).toBe(false);
    expect(containsToken('Mean: 12.5 per square', '12')).toBe(false);
    expect(containsToken('From: 12000 rpm at r = 8.5 cm', '8.5 cm')).toBe(true);
    expect(containsToken('anything', '')).toBe(false);
  });

  it('takes a bare number followed by a word as a count of that word', () => {
    const none = () => false;
    expect(containsToken('Mean: 29 per square (2 squares)', '2')).toBe(true);
    expect(containsToken('Mean: 29 per square (2 squares)', '2', none)).toBe(false);
    expect(containsToken('Working: 29 × 2 × 10^4 per mL', '2', none)).toBe(true);
    expect(containsToken(`Cells per well: 2 × 10^4 in 100 ${MICRO}L`, '100', none)).toBe(false);
    expect(containsToken('For: 1 × 10^6 cells', '1 × 10^6', (word) => word === 'cells')).toBe(true);
  });
});

describe('unseenInputs', () => {
  const unseen = (id: string, text: Record<string, string>, unit: Record<string, string> = {}, solveFor?: string) => {
    const form = formOf(id, text, unit, solveFor);
    return unseenInputs(calculator(id), form, linesOf(id, form)).map((phrase) => phrase.text);
  };

  it('is empty when the result lines repeat every value', () => {
    expect(unseen('dilution', { stockConc: '100', finalConc: '5', finalVolume: '10' })).toEqual([]);
    expect(unseen('molarity', { concentration: '1', volume: '100', mw: '58.44' }, { concentration: 'M' })).toEqual([]);
    expect(unseen('percent', { percent: '4', volume: '500' })).toEqual([]);
    expect(unseen('centrifuge', { rcf: '300', radius: '8.5' }, {}, 'rpm')).toEqual([]);
    expect(unseen('convert', { value: '-20' }, { value: '°C', to: '°F' })).toEqual([]);
  });

  it('lists what was typed in another unit than the lines show', () => {
    expect(unseen('centrifuge', { rpm: '12000', radius: '85' }, { radius: 'mm' })).toEqual(['85 mm']);
    expect(unseen('molarity', { concentration: '1', volume: '100', mw: '58.44' }, { concentration: 'M', mw: 'kDa' })).toEqual(['58.44 kDa']);
  });

  it('lists values that only appear multiplied together', () => {
    expect(unseen('enzyme', { units: '50', activity: '50', stock: '10' }, { activity: 'U/mg' })).toEqual(['50 U/mg', '10 mg/mL']);
  });

  it('leaves out a value the calculation did not use', () => {
    expect(unseen('dilution', { stockConc: '100', finalConc: '5', finalVolume: '10', mw: '58.44' })).toEqual([]);
    expect(unseen('enzyme', { units: '50', activity: '5000', stock: '10' })).toEqual([]);
  });

  it('lists the single counts, and marks them as summed up by the mean line', () => {
    const form = formOf('cells', { sq1: '12', sq2: '9', sq3: '15', sq4: '11', dilution: '2' });
    expect(unseenInputs(calculator('cells'), form, linesOf('cells', form))).toEqual([{ text: 'Squares 12, 9, 15, 11', summarised: true }]);
    expect(unseen('cells', { sq1: '120' })).toEqual([]);
  });

  it('does not take "(2 squares)" for a dilution factor of 2', () => {
    const form = formOf('cells', { sq1: '30', sq2: '28', dilution: '2' });
    const lines = linesOf('cells', form);
    expect(lines.map(lineText)).toContain('Mean: 29 per square (2 squares)');
    const withoutWorking = lines.filter((line) => line.label !== 'Working');
    expect(unseenInputs(calculator('cells'), form, withoutWorking).map((p) => p.text)).toEqual(['Squares 30, 28', 'Dilution factor 2']);
    expect(unseenInputs(calculator('cells'), form, lines).map((p) => p.text)).toEqual(['Squares 30, 28']);
  });

  it('leaves out a value that only lines not shown depend on', () => {
    const form = formOf('cells', { sq1: '120', volume: '100', suspension: '5' });
    const lines = linesOf('cells', form);
    expect(lines.map((line) => line.label)).toEqual(['Density', 'Mean', 'Working', 'Cells per well', 'Total cells']);
    expect(unseenInputs(calculator('cells'), form, lines.slice(0, 3))).toEqual([]);
    expect(unseenInputs(calculator('cells'), form, lines.slice(0, 4))).toEqual([]);
  });
});

describe('givenLine', () => {
  it('joins the phrases on one line', () => {
    expect(givenLine([])).toBeUndefined();
    expect(givenLine(['85 mm'])).toBe('Given: 85 mm');
    expect(givenLine(['50 U/mg', '10 mg/mL'])).toBe('Given: 50 U/mg, 10 mg/mL');
  });

  it('ends in "..." when not everything fits in 40 characters', () => {
    expect(givenLine(['Squares 12, 9, 15, 11', 'Dilution factor 2', '85 mm'])).toBe('Given: Squares 12, 9, 15, 11, ...');
    expect(givenLine(['a', 'b', 'c'], 14)).toBe('Given: a, b, c');
    expect(givenLine(['a', 'b', 'c'], 13)).toBe('Given: a, ...');
    // The first value alone fills the line: it is cut rather than shown as if it were all.
    const crowded = givenLine(['Squares 112, 109, 115, 111, 120', 'Dilution factor 2'])!;
    expect(crowded).toBe('Given: Squares 112, 109, 115, 111...');
    const single = givenLine(['Squares 1112, 1109, 1115, 1111, 1120, 1300'])!;
    expect(single).toBe('Given: Squares 1112, 1109, 1115, 1111...');
    expect(givenLine(['Squares 1112, 1109, 1115, 1111, 1'])).toBe('Given: Squares 1112, 1109, 1115, 1111, 1');
    for (const line of [crowded, single]) expect(line.length).toBeLessThanOrEqual(40);
  });
});

describe('fitGlassesLine', () => {
  it('keeps a line that fits exactly as it is', () => {
    for (const text of ['Stock: 500 µL of 100 mM', 'Formula: 1.118 × 10^-5 × r(cm) × rpm²', 'x'.repeat(40)]) {
      expect(fitGlassesLine(text)).toBe(text);
    }
  });

  it('cuts at 40 characters and at the width of the display, whichever comes first', () => {
    const long = fitGlassesLine('a'.repeat(60));
    expect(long).toBe(`${'a'.repeat(37)}...`);
    const wide = fitGlassesLine('W'.repeat(40));
    expect(wide.endsWith('...')).toBe(true);
    expect(wide.length).toBeLessThan(40);
    expect(fitsGlassesLine(wide)).toBe(true);
    expect(fitsGlassesLine('W'.repeat(40))).toBe(false);
  });
});

describe('glassesLines', () => {
  it('sends a short result as it is: the lines already say what went in', () => {
    expect(glasses('dilution', { stockConc: '100', finalConc: '5', finalVolume: '10' })).toEqual([
      `Stock: 500 ${MICRO}L of 100 mM`, 'Diluent: 9.5 mL', 'Final: 10 mL at 5 mM', 'Dilution: 20-fold',
    ]);
    expect(glasses('molarity', { concentration: '1', volume: '100', mw: '58,44' }, { concentration: 'M' })).toEqual([
      'Weigh: 5.844 g', 'For: 100 mL at 1 M', 'MW: 58.44 g/mol', 'Amount: 100 mmol',
    ]);
    expect(glasses('convert', { value: '-20' }, { value: '°C', to: '°F' })).toEqual(['Result: -4 °F', 'From: -20 °C']);
  });

  it('starts with what was entered when the lines do not show it', () => {
    expect(glasses('centrifuge', { rpm: '12000', radius: '85' }, { radius: 'mm' })).toEqual([
      'Given: 85 mm', 'RCF: 13680 x g', 'From: 12000 rpm at r = 8.5 cm', 'Formula: 1.118 × 10^-5 × r(cm) × rpm²',
    ]);
    expect(glasses('enzyme', { units: '50', activity: '50', stock: '10' }, { activity: 'U/mg' })).toEqual([
      'Given: 50 U/mg, 10 mg/mL', `Pipette: 100 ${MICRO}L`, 'Stock activity: 500 U/mL', 'Enzyme mass: 1 mg', 'Working: 50 U ÷ 500 U/mL',
    ]);
  });

  it('lists the single counts where there is a line to spare, and not where it would cost an answer', () => {
    expect(glasses('cells', { sq1: '12', sq2: '9', sq3: '15', sq4: '11' })).toEqual([
      'Given: Squares 12, 9, 15, 11', 'Density: 1.175 × 10^5 cells/mL', 'Mean: 11.75 per square (4 squares)',
      'Working: 11.75 × 1 × 10^4 per mL', 'Low count: 47 cells, aim for 100+',
    ]);
    expect(glasses('cells', { sq1: '12', sq2: '9', sq3: '15', sq4: '11', dilution: '2', target: '1e6' })).toEqual([
      'Density: 2.35 × 10^5 cells/mL', 'Mean: 11.75 per square (4 squares)', 'Working: 11.75 × 2 × 10^4 per mL',
      'Low count: 47 cells, aim for 100+', 'Volume needed: 4.255 mL', 'For: 1 × 10^6 cells',
    ]);
  });

  it('cuts a long result from the end and says how much is left on the phone', () => {
    const lines = glasses('convert', { value: '0,5' });
    expect(lines).toEqual([
      'Value: 0.5 mg/mL', 'Equals: 0.5 g/L', `Equals: 500 ${MICRO}g/mL`, `Equals: 500 ng/${MICRO}L`, `Equals: 0.5 ${MICRO}g/${MICRO}L`,
      '+2 more on the phone',
    ]);
  });

  it('never cuts between an answer and the value it is for', () => {
    // "Volume needed: 4.255 mL" without "For: 1 × 10^6 cells" would be a number out of context.
    const lines = glasses('cells', { sq1: '12', sq2: '9', sq3: '15', sq4: '11', dilution: '2', target: '1e6', volume: '100', suspension: '5' });
    expect(lines).toHaveLength(6);
    expect(lines[lines.length - 1]).toBe('+4 more on the phone');
    expect(lines).toContain('Working: 11.75 × 2 × 10^4 per mL');
    expect(lines.some((line) => line.startsWith('Volume needed'))).toBe(false);
  });

  it('never leaves a warning behind on the phone', () => {
    const lines = glasses('cells', {
      sq1: '123', sq2: '145', sq3: '167', sq4: '189', sq5: '201', dilution: '2', target: '2,5e6', volume: '100', suspension: '0,5',
    });
    expect(lines).toEqual([
      'Given: Cells needed 2.5 × 10^6', 'Density: 3.3 × 10^6 cells/mL', 'Mean: 165 per square (5 squares)',
      'Working: 165 × 2 × 10^4 per mL', `Not enough: need 757.6 ${MICRO}L, have 0.5 mL`, '+4 more on the phone',
    ]);
  });

  it('keeps the dilution factor in sight when the working has to go', () => {
    // Ten result lines: with the working dropped, "× 2" would be gone from the display.
    const form = formOf('cells', { sq1: '30', sq2: '28', dilution: '2', target: '1e6', volume: '100', suspension: '1' });
    const all = linesOf('cells', form).map(lineText);
    const lines = glassesLines(calculator('cells'), form, linesOf('cells', form));
    expect(lines.length).toBeLessThanOrEqual(6);
    const shown = lines.join('\n');
    expect(shown.includes('× 2 ×') || shown.includes('Dilution factor 2')).toBe(true);
    expect(all.length).toBeGreaterThan(6);
  });

  it('always fits the display: at most six lines, 40 characters, one row each, for any input', () => {
    expect(GLASSES_MAX_LINES).toBe(BODY_LINES);
    const next = generator(7);
    const pick = <T>(items: T[]): T => items[Math.floor(next() * items.length)];
    let checked = 0;
    for (const [low, high, digits] of [[-2, 4, 3], [-6, 9, 6], [-12, 14, 8]] as const) {
      for (let i = 0; i < 2500; i++) {
        const c = CALCULATORS[i % CALCULATORS.length];
        const form = initialFormState(c);
        if (c.solveFor) form.solveFor = pick(c.solveFor).key;
        for (const field of c.fields) {
          if (field.unitChoices?.length && (unitOnlySource(c, field) === undefined || next() < 0.5)) form.unit[field.key] = pick(field.unitChoices);
          if (field.optional && next() < 0.4) continue;
          const value = Number((10 ** (low + next() * (high - low))).toPrecision(digits));
          form.text[field.key] = next() < 0.3 ? String(value).replace('.', ',') : String(value);
        }
        const outcome = runCalculator(c, form);
        if (!outcome.ok) continue;
        checked += 1;
        const lines = glassesLines(c, form, outcome.lines);
        const context = `${c.id} ${JSON.stringify(form)}\n${lines.join('\n')}`;
        expect(lines.length, context).toBeGreaterThan(0);
        expect(lines.length, context).toBeLessThanOrEqual(6);
        for (const line of lines) {
          expect(line.length, context).toBeLessThanOrEqual(GLASSES_MAX_CHARS);
          expect(lineCount(glassesText(line), INNER_W), context).toBe(1);
          expect(line, context).not.toMatch(/NaN|Infinity|undefined|null|\?/);
        }
        // The body as the glasses lay it out: six rows, no wrapping.
        expect(lineCount(lines.map((line) => glassesText(line)).join('\n'), INNER_W), context).toBeLessThanOrEqual(BODY_LINES);
        // The answer (first result line) is always there.
        expect(lines, context).toContain(lineText(outcome.lines[0]));
        // A warning about the result is never left on the phone.
        for (const line of outcome.lines) {
          if (line.label === 'Low count' || line.label === 'Not enough') expect(lines, context).toContain(lineText(line));
        }
        // No entered value that the lines sent depend on is missing, unless the "Given:" line says it was cut.
        const kept = outcome.lines.filter((line) => lines.includes(lineText(line)));
        const given = lines.find((line) => line.startsWith('Given: '));
        for (const phrase of unseenInputs(c, form, kept)) {
          if (phrase.summarised || given?.endsWith('...')) continue;
          expect(given, context).toContain(phrase.text);
        }
      }
    }
    expect(checked).toBeGreaterThan(1500);
  });
});

describe('resultText', () => {
  it('is the title, the values the lines do not show, and every line', () => {
    const dilution = formOf('dilution', { stockConc: '100', finalConc: '5', finalVolume: '10' });
    expect(resultText(calculator('dilution'), dilution, linesOf('dilution', dilution))).toBe(
      `Dilution\nStock: 500 ${MICRO}L of 100 mM\nDiluent: 9.5 mL\nFinal: 10 mL at 5 mM\nDilution: 20-fold`,
    );
    const cells = formOf('cells', { sq1: '12', sq2: '9', sq3: '15', sq4: '11', dilution: '2', target: '1e6', volume: '100', suspension: '5' });
    const text = resultText(calculator('cells'), cells, linesOf('cells', cells)).split('\n');
    expect(text.slice(0, 2)).toEqual(['Cell count', 'Given: Squares 12, 9, 15, 11']);
    expect(text).toHaveLength(2 + linesOf('cells', cells).length);
    expect(text[text.length - 1]).toBe('Total cells: 1.175 × 10^6 in 5 mL');
  });
});

describe('noteMatches', () => {
  it('is true only for the same title and the same lines', () => {
    const screen: AppState['screen'] = { kind: 'note', title: 'Dilution', lines: ['a', 'b'] };
    expect(noteMatches(screen, 'Dilution', ['a', 'b'])).toBe(true);
    expect(noteMatches(screen, 'Dilution', ['a'])).toBe(false);
    expect(noteMatches(screen, 'Dilution', ['a', 'c'])).toBe(false);
    expect(noteMatches(screen, 'Molarity', ['a', 'b'])).toBe(false);
    expect(noteMatches({ kind: 'home' }, 'Dilution', ['a', 'b'])).toBe(false);
  });
});

describe('settledWithin', () => {
  it('passes on what the work resolves to', async () => {
    await expect(settledWithin(Promise.resolve(true), 1000, false)).resolves.toBe(true);
  });

  it('gives the fallback when the work fails, without rejecting', async () => {
    await expect(settledWithin(Promise.reject(new Error('blocked')), 1000, false)).resolves.toBe(false);
  });

  it('gives the fallback when the work never answers, and ignores a late answer', async () => {
    vi.useFakeTimers();
    try {
      let late: (value: boolean) => void = () => {};
      const settled = vi.fn();
      void settledWithin(new Promise<boolean>((resolve) => { late = resolve; }), 1000, false).then(settled);
      await vi.advanceTimersByTimeAsync(999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toHaveBeenCalledWith(false);
      late(true);
      await vi.advanceTimersByTimeAsync(10);
      expect(settled).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
