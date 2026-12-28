import { describe, expect, it } from 'vitest';
import { activeRun, initialState, normalize, openProtocol, reduceGesture, SCALE_CHOICES, screenItems, setScale } from '../src/core/app';
import { ingredientAmount, ingredientText, parseProtocol, protocolFromSource, resolveStep } from '../src/core/parse';
import { applyTemplate, NEURON_CULTURE_PLAN } from '../src/core/schedule';
import type { AppState, Protocol, Run } from '../src/core/types';
import { builtinProtocols } from '../src/data/builtins';
import { RECIPES_562 } from '../src/data/recipes562';
import { STARTER_PROTOCOLS } from '../src/data/starter';
import { buildPage } from '../src/glasses/layout';
import { glassesText, textWidth } from '../src/glasses/text';

const T0 = 1_700_000_000_000;
const texts = (source: string) => parseProtocol(source).steps.map((s) => s.text);
const recipe = (builtin: string) => parseProtocol(RECIPES_562.find((r) => r.builtin === builtin)!.source);

/** Opens a built-in on the glasses, at a batch scale, and starts its run. */
function started(builtin: string, scale = 1, protocols: Protocol[] = builtinProtocols(T0)): AppState {
  const menu = openProtocol(setScale(normalize(initialState(protocols)), builtin, scale), builtin);
  const index = screenItems(menu, T0).findIndex((item) => item.label === '▶ Start');
  return reduceGesture(menu, { type: 'select', index }, T0);
}

/** Taps once a second, until `until` holds or the taps run out. */
function tapUntil(state: AppState, id: string, until: (run: Run) => boolean, taps = 40): AppState {
  let current = state;
  for (let i = 1; i <= taps && !until(activeRun(current, id)!); i++) current = reduceGesture(current, { type: 'tap' }, T0 + i * 1000);
  return current;
}

const boxText = (state: AppState, name: string) => {
  const box = buildPage(state, T0).boxes.find((b) => b.name === name);
  return box?.type === 'text' ? box.content : undefined;
};

describe('content-1: steps written before "Ingredients:" are done before the ingredients', () => {
  const SOURCE = '# X\n1. STOP: confirm the amounts first.\n   ! Page 4 prints mL.\nIngredients:\n- 5 mL DS\n- 7 µL NaOH 0.1 N\n2. Combine {5 mL} DS.';

  it('puts a stop that stands above the list ahead of the ingredient steps', () => {
    const p = parseProtocol(SOURCE);
    expect(p.steps.map((s) => s.text)).toEqual(['STOP: confirm the amounts first.', '5 mL DS', '7 µL NaOH 0.1 N', 'Combine {5 mL} DS.']);
    expect(p.steps[0]).toMatchObject({ hold: true, warnings: ['Page 4 prints mL.'] });
    expect(p.steps[0].ingredient).toBeUndefined();
    expect(p.steps.map((s) => s.section)).toEqual([undefined, 'Ingredients', 'Ingredients', undefined]);
    expect(p.ingredients.map((i) => i.name)).toEqual(['DS', 'NaOH 0.1 N']);
  });

  it('keeps the old order when every step stands below the list', () => {
    expect(texts('# X\nMakes: 10 mL\nIngredients:\n- 5 mL DS\n- 7 µL NaOH 0.1 N\n1. Combine.\n2. Filter.')).toEqual(['5 mL DS', '7 µL NaOH 0.1 N', 'Combine.', 'Filter.']);
  });

  it('keeps all ingredients together at the first list when a recipe has two lists', () => {
    expect(texts('# X\n1. Check the lot.\nIngredients:\n- 5 mL DS\n2. Mix.\nIngredients:\n- 1 mL APV stock\n3. Filter.')).toEqual(['Check the lot.', '5 mL DS', '1 mL APV stock', 'Mix.', 'Filter.']);
  });

  it('numbers fill-in blanks in the order the steps are done', () => {
    const p = parseProtocol('# X\n1. STOP: lot is ____ U/mL.\nIngredients:\n- ____ µL papain\n2. Record ____.');
    expect(p.steps.map((s) => [s.blankStart, s.blankCount])).toEqual([[0, 1], [1, 1], [2, 1]]);
  });

  it.each(['recipe562-t1', 'recipe562-bottle-enzyme'])('%s opens on its stop point, before any ingredient', (builtin) => {
    const p = recipe(builtin);
    expect(p.steps[0].hold).toBe(true);
    expect(p.steps[0].text).toMatch(/^STOP: /);
    expect(p.steps[0].ingredient).toBeUndefined();
    // Nothing is ticked off as added before the stop: every ingredient row comes after it.
    expect(p.steps.findIndex((step) => step.ingredient !== undefined)).toBeGreaterThan(0);
  });

  it.each(['recipe562-t1', 'recipe562-bottle-enzyme'])('%s: the run confirms the stop before the first ingredient can be ticked off', (builtin) => {
    const begin = started(builtin);
    const protocol = begin.protocols.find((p) => p.id === builtin)!;
    // The stop is on the first screen: in the status line, or (when the step runs over several screens) in its text.
    expect(`${boxText(begin, 'status')} ${boxText(begin, 'body')}`).toMatch(/STOP/);
    const end = tapUntil(begin, builtin, (run) => run.events.some((e) => e.kind === 'step-done' && protocol.steps[e.step].ingredient !== undefined));
    const events = activeRun(end, builtin)!.events;
    const firstAdded = events.findIndex((e) => e.kind === 'step-done' && protocol.steps[e.step].ingredient !== undefined);
    const confirmed = events.findIndex((e) => e.kind === 'stop-confirmed');
    expect(firstAdded).toBeGreaterThan(-1);
    expect(confirmed).toBeGreaterThan(-1);
    expect(confirmed).toBeLessThan(firstAdded);
  });

  it('shows the T1 lot calculation before the ingredient rows, so the papain volume is known when its row is ticked', () => {
    const steps = recipe('recipe562-t1').steps;
    const firstIngredient = steps.findIndex((s) => s.ingredient !== undefined);
    expect(steps[0].hold).toBe(true);
    expect(steps.findIndex((s) => s.text.startsWith('Calculate papain volume'))).toBe(firstIngredient - 1);
  });
});

describe('content-3 / glass-6: the caution on the two inferred amounts is readable on the glasses row', () => {
  // src/glasses/layout.ts, ingredientPage: 576 px less the amount column (170, or 130 beside a
  // note column of 150), less 4 px padding on each side.
  const NAME_W = 398;
  const NAME_W_WITH_NOTES = 288;
  const NOTE_W = 142;
  const AMOUNT_W = 162;
  const AMOUNT_W_WITH_NOTES = 122;
  const recipes = [...RECIPES_562, ...STARTER_PROTOCOLS].map(({ builtin, source }) => ({ builtin, parsed: parseProtocol(source) })).filter((r) => r.parsed.ingredients.length);

  it('keeps both inferred amounts, with the caution in the note column', () => {
    const p = recipe('recipe562-bottle-enzyme');
    expect(p.ingredients).toEqual([
      { name: 'L-cysteine', amount: { value: 0.8, unit: 'mg' }, amountText: '0.8 mg' },
      { name: 'DS, to dissolve the cysteine', amount: { value: 150, unit: 'µL' }, amountText: '150 µL', note: 'confirm vs SOP' },
      { name: 'DS', amount: { value: 5, unit: 'mL' }, amountText: '5 mL' },
      { name: 'papain', amount: { value: 50, unit: 'U' }, amountText: '50 U' },
      { name: 'NaOH 0.1 N', amount: { value: 7, unit: 'µL' }, amountText: '7 µL', note: 'confirm vs SOP' },
    ]);
  });

  it('measures every built-in ingredient name, note and amount inside its column', () => {
    expect(recipes).toHaveLength(18);
    const cut: string[] = [];
    for (const { builtin, parsed } of recipes) {
      const withNotes = parsed.ingredients.some((i) => i.note);
      for (const ingredient of parsed.ingredients) {
        // "▶" is the widest of the three row marks.
        for (const mark of ['▶', '■', '□']) {
          if (textWidth(glassesText(`${mark} ${ingredient.name}`)) > (withNotes ? NAME_W_WITH_NOTES : NAME_W)) cut.push(`${builtin}: name "${ingredient.name}"`);
        }
        if (textWidth(glassesText(ingredient.note ?? '')) > NOTE_W) cut.push(`${builtin}: note "${ingredient.note}"`);
        for (const scale of SCALE_CHOICES) {
          const amount = ingredientAmount(ingredient, scale) || '—';
          if (textWidth(glassesText(amount)) > (withNotes ? AMOUNT_W_WITH_NOTES : AMOUNT_W)) cut.push(`${builtin}: amount "${amount}" at ×${scale}`);
        }
      }
    }
    expect(cut).toEqual([]);
  });

  it.each(recipes.map((r) => r.builtin))('%s: the glasses table shows every row whole', (builtin) => {
    const begin = started(builtin);
    const protocol = begin.protocols.find((p) => p.id === builtin)!;
    const table = tapUntil(begin, builtin, (run) => protocol.steps[run.stepIndex].ingredient !== undefined);
    const names = protocol.ingredients.map((i) => glassesText(i.name));
    expect((boxText(table, 'body') ?? '').split('\n').map((row) => row.slice(2))).toEqual(names);
    const notes = boxText(table, 'note');
    if (protocol.ingredients.some((i) => i.note)) expect(notes?.split('\n').map((row) => row.trim())).toEqual(protocol.ingredients.map((i) => glassesText(i.note ?? '')));
    else expect(notes).toBeUndefined();
  });

  it('shows "confirm vs SOP" beside 150 μL and 7 μL on the bottle enzyme table', () => {
    const begin = started('recipe562-bottle-enzyme');
    const protocol = begin.protocols.find((p) => p.id === 'recipe562-bottle-enzyme')!;
    const table = tapUntil(begin, protocol.id, (run) => protocol.steps[run.stepIndex].ingredient !== undefined);
    expect(boxText(table, 'body')).toBe('▶ L-cysteine\n□ DS, to dissolve the cysteine\n□ DS\n□ papain\n□ NaOH 0.1 N');
    expect(boxText(table, 'amount')).toBe('0.8 mg\n150 μL\n5 mL\n50 U\n7 μL');
    expect(boxText(table, 'note')).toBe(' \nconfirm vs SOP\n \n \nconfirm vs SOP');
  });
});

describe('content-4: the bottle enzyme stop names the amounts of this batch', () => {
  const stop = recipe('recipe562-bottle-enzyme').steps[0];

  it('reads as the card does at scale 1', () => {
    expect(resolveStep(stop, undefined, 1).text).toBe('STOP: bottles only. Check JoVE p4 unit errors: 150 µL DS and 7 µL NaOH are inferred. Confirm both against SOP before use.');
  });

  it('quotes 300 µL and 14 µL at ×2, the amounts the table and the next steps show', () => {
    const p = recipe('recipe562-bottle-enzyme');
    expect(resolveStep(stop, undefined, 2).text).toBe('STOP: bottles only. Check JoVE p4 unit errors: 300 µL DS and 14 µL NaOH are inferred. Confirm both against SOP before use.');
    expect(p.ingredients.map((i) => ingredientAmount(i, 2))).toEqual(['1.6 mg', '300 µL', '10 mL', '100 U', '14 µL']);
    expect(resolveStep(p.steps.find((s) => s.text.startsWith('After confirming'))!, undefined, 2).text).toContain('in 300 µL DS');
  });

  it('quotes 37.5 µL and 1.75 µL at ×0.25', () => {
    expect(resolveStep(stop, undefined, 0.25).text).toContain('37.5 µL DS and 1.75 µL NaOH are inferred');
  });

  it('never scales what page 4 of the paper prints', () => {
    expect(resolveStep(stop, undefined, 2).warnings).toEqual([
      'Unit correction inferred: page 4 prints 150 mL and 7 mL. Those amounts cannot fit the stated tubes. µL is inferred from tube capacity and the neuronal recipe.',
    ]);
  });
});

describe('glass-2: an ingredient that is only a count scales', () => {
  const SOURCE = '# Coat coverslips\nMakes: 1 plate\nIngredients:\n- 24 coverslips\n- 2 tablets\n- 12 mL PDL working solution\n1. Put {24 coverslips} into the wells.';

  it('reads "- 24 coverslips" and "- 2 tablets" as amounts', () => {
    const p = parseProtocol(SOURCE);
    expect(p.ingredients).toEqual([
      { name: '', amount: { value: 24, unit: 'coverslip' }, amountText: '24 coverslips' },
      { name: '', amount: { value: 2, unit: 'tablet' }, amountText: '2 tablets' },
      { name: 'PDL working solution', amount: { value: 12, unit: 'mL' }, amountText: '12 mL' },
    ]);
    expect(p.steps.slice(0, 3).map((s) => s.text)).toEqual(['24 coverslips', '2 tablets', '12 mL PDL working solution']);
  });

  it('reads 48 coverslips and 4 tablets at ×2, as the method step does', () => {
    const p = parseProtocol(SOURCE);
    expect(p.ingredients.map((i) => ingredientAmount(i, 2))).toEqual(['48 coverslips', '4 tablets', '24 mL']);
    expect(p.ingredients.map((i) => ingredientText(i, 2))).toEqual(['48 coverslips', '4 tablets', '24 mL PDL working solution']);
    expect(p.steps.map((s) => resolveStep(s, undefined, 2).text)).toEqual(['48 coverslips', '4 tablets', '24 mL PDL working solution', 'Put 48 coverslips into the wells.']);
  });

  it('reads 1 tablet at ×0.5, and never doubles the noun or leaves a space behind', () => {
    const p = parseProtocol(SOURCE);
    expect(ingredientText(p.ingredients[1], 0.5)).toBe('1 tablet');
    for (const scale of [0.5, 1, 2]) {
      for (const ingredient of p.ingredients) expect(ingredientText(ingredient, scale)).not.toMatch(/coverslips coverslips|tablets? tablets?|^\s|\s$/);
    }
  });

  it('shows 48 coverslips on the glasses table at ×2', () => {
    const protocol = protocolFromSource(SOURCE, T0, { id: 'coat' });
    const table = started('coat', 2, [protocol]);
    expect(boxText(table, 'amount')).toBe('48 coverslips\n4 tablets\n24 mL');
  });

  it('scales a volume or a mass that stands alone on its line, with its note', () => {
    const p = parseProtocol('# X\nIngredients:\n- 500 mL\n- 3.0 g | weigh first');
    expect(p.ingredients).toEqual([
      { name: '', amount: { value: 500, unit: 'mL' }, amountText: '500 mL' },
      { name: '', amount: { value: 3, unit: 'g' }, amountText: '3.0 g', note: 'weigh first' },
    ]);
    expect(p.ingredients.map((i) => ingredientText(i, 1))).toEqual(['500 mL', '3.0 g']);
    expect(p.ingredients.map((i) => ingredientText(i, 2))).toEqual(['1 L', '6 g']);
  });

  it('leaves a bare number and amounts that do not scale as names, exactly as written', () => {
    const p = parseProtocol('# X\nIngredients:\n- 12\n- 70%\n- 37 °C\n- 4 Nunc bottles\n- Ultrapure water');
    expect(p.ingredients).toEqual([{ name: '12' }, { name: '70%' }, { name: '37 °C' }, { name: '4 Nunc bottles' }, { name: 'Ultrapure water' }]);
    expect(p.ingredients.map((i) => ingredientText(i, 2))).toEqual(['12', '70%', '37 °C', '4 Nunc bottles', 'Ultrapure water']);
  });
});

describe('content-2: a plan item can open its protocol at a card', () => {
  const library = builtinProtocols(T0);
  const feeds = library.find((p) => p.builtin === 'jove562-feeds')!;
  const resolve = (builtin: string) => library.find((p) => p.builtin === builtin)?.id;
  const stepsOf = (id: string) => library.find((p) => p.id === id)?.steps;
  let n = 0;
  const makeId = () => `e${++n}`;

  it('the feeding cards are where the plan expects them', () => {
    expect(feeds.steps.map((s) => s.code)).toEqual(['20.1', '20.2', '20.3', '21.1', '21.2', '21.3']);
  });

  it('opens the six later feeds at card 21.1 EVERY 2-3 DAYS and the day 1 feed at card 20.1', () => {
    const events = applyTemplate(NEURON_CULTURE_PLAN, '2027-03-10', resolve, makeId, stepsOf);
    const later = events.filter((e) => e.title === 'Feed: replace 0.5 mL per well');
    expect(later.map((e) => e.date)).toEqual(['2027-03-13', '2027-03-16', '2027-03-19', '2027-03-22', '2027-03-25', '2027-03-28']);
    expect(later.map((e) => e.stepIndex)).toEqual([3, 3, 3, 3, 3, 3]);
    expect(later.every((e) => e.protocolId === feeds.id)).toBe(true);
    expect(feeds.steps[3].text).toBe('21.1 EVERY 2-3 DAYS');
    const dayOne = events.find((e) => e.title.startsWith('Day 1 feed'))!;
    expect(dayOne.stepIndex).toBe(0);
    expect(feeds.steps[0].text).toBe('20.1 NEXT DAY / 24 WELLS');
  });

  it('sets no step on the items that name no card', () => {
    const events = applyTemplate(NEURON_CULTURE_PLAN, '2027-03-10', resolve, makeId, stepsOf);
    expect(events.filter((e) => !/feed/i.test(e.title)).map((e) => 'stepIndex' in e)).toEqual([false, false, false, false]);
  });
});
