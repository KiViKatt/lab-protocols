import { describe, expect, it } from 'vitest';
import { parseProtocol, type ParsedProtocol } from '../src/core/parse';
import { JOVE_562 } from '../src/data/jove562';
import { RECIPES_562 } from '../src/data/recipes562';
import { STARTER_PROTOCOLS } from '../src/data/starter';
import snapshot from './__fixtures__/builtins-parse.json';

/** Everything about a parsed protocol that reaches the glasses, in a form that compares as plain JSON. */
function fingerprint(p: ParsedProtocol) {
  return {
    title: p.title,
    materials: p.materials,
    ingredients: p.ingredients,
    makes: p.makes ?? null,
    steps: p.steps.map((s) => ({
      text: s.text,
      body: s.body,
      warnings: s.warnings,
      notes: s.notes,
      timer: s.timer ?? null,
      count: s.count ?? null,
      hold: s.hold ?? false,
      section: s.section ?? null,
      ingredient: s.ingredient ?? null,
      blankStart: s.blankStart,
      blankCount: s.blankCount,
    })),
  };
}

// The fixture was generated once from the parser as it was before the parser fixes below,
// so any change in how a shipped protocol reads on the glasses fails here. The one edit
// made to it by hand since is the HotSHOT neutralization buffer line (see the last test).
// The recipes were added to it later, from the parser as it stood before the second round
// of fixes (the "second round" tests below); the first round had not changed how they read.
// A card step's "code" is left out: it repeats the start of the step's text.
// Three recipes were changed on purpose afterwards and their entries regenerated (the tests
// in content-fixes.test.ts say why): recipe562-t1 and recipe562-bottle-enzyme have their stop
// point above the ingredient list, so it is step 1; the bottle enzyme's two inferred amounts
// carry "confirm vs SOP" in the note column under shorter names, and its stop quotes them in
// braces; recipe562-mem-serum has one shorter ingredient name. No amount changed.
describe('built-in protocols parse exactly as before', () => {
  const expected = snapshot as Record<string, unknown>;
  const builtins = [...JOVE_562, ...RECIPES_562, ...STARTER_PROTOCOLS];

  it('covers every built-in source', () => {
    expect(builtins.map((b) => b.builtin).sort()).toEqual(Object.keys(expected).sort());
  });
  it('covers all 27 shipped built-ins, the 18 recipes among them', () => {
    expect(builtins).toHaveLength(27);
    expect(RECIPES_562).toHaveLength(18);
    for (const recipe of RECIPES_562) expect(expected).toHaveProperty(recipe.builtin);
  });

  it.each(builtins.map((b) => [b.builtin, b.source]))('%s', (builtin, source) => {
    // Through JSON so that a missing key and an undefined value compare the same way as in the fixture.
    expect(JSON.parse(JSON.stringify(fingerprint(parseProtocol(source))))).toEqual(expected[builtin]);
  });
});

const texts = (p: ParsedProtocol) => p.steps.map((s) => s.text);

describe('fallback title', () => {
  it('takes the first unmarked line when there is no "# Title"', () => {
    const p = parseProtocol('Quick stain\nRinse slides\nStain for 5 min');
    expect(p.title).toBe('Quick stain');
    expect(texts(p)).toEqual(['Rinse slides', 'Stain for 5 min']);
  });
  it('keeps a warning on its step instead of making it the title', () => {
    const p = parseProtocol('1. Add PFA\n! Toxic, use fume hood\n2. Spin 5 min');
    expect(p.title).toBe('Untitled protocol');
    expect(p.steps[0]).toMatchObject({ text: 'Add PFA', warnings: ['Toxic, use fume hood'] });
    expect(p.steps).toHaveLength(2);
  });
  it('keeps an indented note on its step instead of making it the title', () => {
    const p = parseProtocol('1. Wash cells\n   keep on ice\n2. Spin');
    expect(p.title).toBe('Untitled protocol');
    expect(p.steps[0]).toMatchObject({ text: 'Wash cells', notes: ['keep on ice'] });
  });
  it('keeps an unmarked last step a step', () => {
    const p = parseProtocol('- Wash cells\n- Spin\nMount coverslips');
    expect(p.title).toBe('Untitled protocol');
    expect(texts(p)).toEqual(['Wash cells', 'Spin', 'Mount coverslips']);
  });
  it('does not take the first material of an untitled protocol', () => {
    const p = parseProtocol('Materials:\nPBS\nPFA\n1. Fix');
    expect(p.title).toBe('Untitled protocol');
    expect(p.materials).toEqual(['PBS', 'PFA']);
    expect(texts(p)).toEqual(['Fix']);
  });
  it('never takes a line that starts with "!" or ">"', () => {
    expect(parseProtocol('! Read the SDS first\n1. Add PFA').title).toBe('Untitled protocol');
    expect(parseProtocol('> draft\n1. Add PFA').title).toBe('Untitled protocol');
  });
});

describe('materials and ingredient headings', () => {
  it('leaves a step that starts with "Buffer" a step', () => {
    const p = parseProtocol('Quick stain\nRinse slides\nBuffer rinse for 5 min\nStain for 5 min\nMount');
    expect(p.materials).toEqual([]);
    expect(texts(p)).toEqual(['Rinse slides', 'Buffer rinse for 5 min', 'Stain for 5 min', 'Mount']);
    expect(p.steps[1].timer).toEqual({ seconds: 300, rounds: 1 });
  });
  it('leaves a short step that starts with a heading word a step', () => {
    const p = parseProtocol('Quick stain\nRinse slides\nBuffer exchange\nSolution change\nEquipment check\nMount');
    expect(p.materials).toEqual([]);
    expect(texts(p)).toEqual(['Rinse slides', 'Buffer exchange', 'Solution change', 'Equipment check', 'Mount']);
  });
  it('reads "## Solutions for day 0" as a section, with its bulleted steps', () => {
    const p = parseProtocol('# T\n## Solutions for day 0\n- Thaw aliquots\n- Warm medium for 10 min');
    expect(p.materials).toEqual([]);
    expect(texts(p)).toEqual(['Thaw aliquots', 'Warm medium for 10 min']);
    expect(p.steps[0].section).toBe('Solutions for day 0');
  });
  it('still reads the usual headings, plain or "##", with or without a colon', () => {
    const p = parseProtocol(
      '# T\nMaterials\n- PBS\nReagents, buffers and equipment\n- Tris\nYou will need:\n- Tips\nSolutions for day 0:\n- DS\n'
      + '## Equipment\n- Shaker\n## Reagents needed\n- PFA\n## Buffers (make fresh):\n- TBS\n## Day 1\n1. Wash',
    );
    expect(p.materials).toEqual(['PBS', 'Tris', 'Tips', 'DS', 'Shaker', 'PFA', 'TBS']);
    expect(p.steps).toHaveLength(1);
    expect(p.steps[0]).toMatchObject({ text: 'Wash', section: 'Day 1' });
  });
  it('ends a materials block at a "Steps:" line, so bulleted steps can follow', () => {
    const p = parseProtocol('# T\nMaterials:\n- PBS\n\nSteps:\n- Aspirate medium\n- Add trypsin for 5 min');
    expect(p.materials).toEqual(['PBS']);
    expect(texts(p)).toEqual(['Aspirate medium', 'Add trypsin for 5 min']);
  });
  it('keeps a materials list that is grouped with blank lines together', () => {
    const p = parseProtocol('# T\nMaterials:\n- PBS\n\n- Trypsin\n1. Wash');
    expect(p.materials).toEqual(['PBS', 'Trypsin']);
    expect(texts(p)).toEqual(['Wash']);
  });
  it('applies the same rule to the ingredient heading', () => {
    const recipe = parseProtocol('# R\nIngredients\n- 5 g NaCl\n1. Mix');
    expect(recipe.ingredients.map((i) => i.name)).toEqual(['NaCl']);
    const notRecipe = parseProtocol('# P\nComponents of the kit are thawed on ice\n1. Mix');
    expect(notRecipe.ingredients).toEqual([]);
    expect(texts(notRecipe)).toEqual(['Components of the kit are thawed on ice', 'Mix']);
  });
  it('reads "Makes:" in the header only, so a "Yield:" line among the steps stays visible', () => {
    const p = parseProtocol('# R\nMakes: 500 mL\nIngredients:\n- 5 g NaCl\n1. Mix\nYield: 2 mg protein\n2. Store');
    expect(p.makes).toEqual({ text: '500 mL', amount: { value: 500, unit: 'mL' } });
    expect(texts(p)).toEqual(['5 g NaCl', 'Mix', 'Yield: 2 mg protein', 'Store']);
    const late = parseProtocol('# P\n1. Purify\nYield: 2 mg protein');
    expect(late.makes).toBeUndefined();
    expect(texts(late)).toEqual(['Purify', 'Yield: 2 mg protein']);
  });
});

describe('bracket tags', () => {
  const step = (line: string) => parseProtocol(`# T\n1. ${line}`).steps[0];

  it('leaves a tritium label in the text and times the step from its words', () => {
    const s = step('Add [3H]thymidine and incubate 2 h');
    expect(s.text).toBe('Add [3H]thymidine and incubate 2 h');
    expect(s.timer).toEqual({ seconds: 7200, rounds: 1 });
  });
  it('leaves a sulfur-35 label in the text', () => {
    const s = step('Add [35S]GTP for 10 min');
    expect(s.text).toBe('Add [35S]GTP for 10 min');
    expect(s.timer).toEqual({ seconds: 600, rounds: 1 });
  });
  it('leaves a molarity in the text and sets no timer', () => {
    const s = step('Leave [1 M] NaCl');
    expect(s.text).toBe('Leave [1 M] NaCl');
    expect(s.timer).toBeUndefined();
  });
  it('leaves a ten-fold concentrate in the text: no tally, and the written time is the timer', () => {
    const s = step('Add 5 uL [10X] buffer, incubate 10 min');
    expect(s.text).toBe('Add 5 uL [10X] buffer, incubate 10 min');
    expect(s.count).toBeUndefined();
    expect(s.timer).toEqual({ seconds: 600, rounds: 1 });
    expect(step('Dilute in [5x] loading dye').count).toBeUndefined();
  });
  it('does not cut a bracket that is attached to a word, even if it reads as a tag', () => {
    expect(step('Mix lot[5m]a well')).toMatchObject({ text: 'Mix lot[5m]a well' });
    // [stop] is the exception since the second round: see 'reads [stop] and [hold] whatever touches them'.
    expect(step('Rinse well[x3]')).toMatchObject({ text: 'Rinse well[x3]' });
    expect(step('Rinse well[x3]').count).toBeUndefined();
    expect(step('Add [5m]ethyl ester').timer).toBeUndefined();
  });
  it('still reads tags that stand alone, also before punctuation and next to each other', () => {
    expect(step('Spin [45s] hard')).toMatchObject({ text: 'Spin hard', timer: { seconds: 45, rounds: 1 } });
    expect(step('Rinse the wells [x5]')).toMatchObject({ text: 'Rinse the wells', count: 5 });
    expect(step('Spin [5m][stop]')).toMatchObject({ text: 'Spin', timer: { seconds: 300, rounds: 1 }, hold: true });
    expect(step('Digest [30m], then wash').timer).toEqual({ seconds: 1800, rounds: 1 });
    expect(step('Use within 30 min [-]').timer).toBeUndefined();
    expect(step('DIGEST / 30 MIN [30 MIN]')).toMatchObject({ text: 'DIGEST / 30 MIN', timer: { seconds: 1800, rounds: 1 } });
  });
});

describe('note cards', () => {
  it('keeps column-aligned amounts in the card they belong to', () => {
    const p = parseProtocol('# T\n\n01.2  DS STOCK A / SALTS\n80.0  g NaCl\n4.0  g KCl\n0.24 g Na2HPO4\n\n01.3  NEXT\nline');
    expect(texts(p)).toEqual(['01.2 DS STOCK A / SALTS', '01.3 NEXT']);
    expect(p.steps[0].body).toEqual(['80.0  g NaCl', '4.0  g KCl', '0.24 g Na2HPO4']);
  });
  it('keeps "80.0 g NaCl + 4.0 g KCl" a body line, as on the DS stock A card', () => {
    const p = parseProtocol('# T\n\n01.2  DS STOCK A / SALTS\n80.0 g NaCl + 4.0 g KCl\n0.24 g Na2HPO4, anhydrous');
    expect(p.steps).toHaveLength(1);
    expect(p.steps[0].body).toEqual(['80.0 g NaCl + 4.0 g KCl', '0.24 g Na2HPO4, anhydrous']);
    expect(p.steps[0].timer).toBeUndefined();
  });
  it('keeps a body line that starts with two digits and two spaces in its grouped card', () => {
    const p = parseProtocol('# T\n\n08 Day 0 checks\n01  PLATE\n24  wells at 37 C for 30 min\n\n02  NEXT\nline');
    expect(texts(p)).toEqual(['08.1 PLATE', '08.2 NEXT']);
    expect(p.steps[0].body).toEqual(['24  wells at 37 C for 30 min']);
    expect(p.steps[0].timer).toEqual({ seconds: 1800, rounds: 1 });
    expect(p.steps[1].timer).toBeUndefined();
  });
  it('reads a group heading that is followed by a blank line', () => {
    const p = parseProtocol('# T\n\n08 Day 0 checks\n\n01  STOP / T1\nJoVE recipes conflict.\n\n\n02  CHECK PLAN\nFill in.\n');
    expect(texts(p)).toEqual(['08.1 STOP / T1', '08.2 CHECK PLAN']);
    expect(p.steps[0]).toMatchObject({ hold: true, section: '08 Day 0 checks', body: ['JoVE recipes conflict.'] });
    expect(p.steps[1].section).toBe('08 Day 0 checks');
  });
  it('reads grouped cards the way the glasses notes are written, group line straight above the first card', () => {
    const p = parseProtocol('00 Plan the run\n01  MOUSE CORTEX\nOne plate.\n\n02  MEDIUM\nNeed it on day 1.\n\n\n01 Water\n01  WATER CHECK\nUse clean water.');
    expect(texts(p)).toEqual(['00.1 MOUSE CORTEX', '00.2 MEDIUM', '01.1 WATER CHECK']);
    expect(p.steps.map((s) => s.section)).toEqual(['00 Plan the run', '00 Plan the run', '01 Water']);
  });
  it('starts numbered steps after the blank line that ends a card', () => {
    const p = parseProtocol('# T\n\n15.2  DIGEST / 30 MIN\nMove cortex into enzyme.\n\n1. Wash 5 min\n2. Spin');
    expect(texts(p)).toEqual(['15.2 DIGEST / 30 MIN', 'Wash 5 min', 'Spin']);
    expect(p.steps[0].body).toEqual(['Move cortex into enzyme.']);
    expect(p.steps[0].timer).toBeUndefined();
    expect(p.steps[1].timer).toEqual({ seconds: 300, rounds: 1 });
  });
  it('keeps numbered sub-lines inside a card when no blank line separates them', () => {
    const p = parseProtocol('# T\n\n12.1  HIGH / MIX ONCE\n1. 3 mL DS\n2. 300 µL BSA/TI stock\n\n12.2  NEXT\nline');
    expect(texts(p)).toEqual(['12.1 HIGH / MIX ONCE', '12.2 NEXT']);
    expect(p.steps[0].body).toEqual(['1. 3 mL DS', '2. 300 µL BSA/TI stock']);
  });
  it('starts a card straight after a plain step or a heading, without a blank line', () => {
    const p = parseProtocol('# T\n1. Wash\n08.1  CARD\nbody\n## Next\n09.1  OTHER\nbody');
    expect(texts(p)).toEqual(['Wash', '08.1 CARD', '09.1 OTHER']);
    expect(p.steps[2].section).toBe('Next');
  });
});

describe('lines from the neuron cards keep their meaning', () => {
  const card = (title: string, ...body: string[]) => parseProtocol(`# T\n\n${title}\n${body.join('\n')}`).steps[0];

  it('times a digest card from "Incubate at 37 °C for 30 min."', () => {
    expect(card('15.2  DIGEST / 30 MIN', 'Move cortex into enzyme.', 'Incubate at 37 °C for 30 min.').timer)
      .toEqual({ seconds: 1800, rounds: 1 });
  });
  it('reads "Let settle for 2-3 min." as a 2 to 3 min range', () => {
    expect(card('16.2  T2 / HIGH 1 OF 2', 'Swirl gently.', 'Let settle for 2-3 min.').timer)
      .toEqual({ seconds: 120, rounds: 1, maxSeconds: 180 });
  });
  it('reads "Set a timer for 1 hour." as 1 h', () => {
    expect(card('19.3  ATTACH / 60 MIN', 'Incubate at 37 °C, 5% CO2.', 'Set a timer for 1 hour.').timer)
      .toEqual({ seconds: 3600, rounds: 1 });
  });
  it('finds no timer in a title in capitals ("AFTER 30 MIN DIGEST")', () => {
    expect(card('16.1  AFTER 30 MIN DIGEST', 'Transfer tissue to 10 mL DS.').timer).toBeUndefined();
  });
  it('finds no timer in "Store at -20 °C up to 3 months."', () => {
    expect(card('03.1  POLY-D-LYSINE / PDL', '1 mg/mL in sterile water.', 'Store at -20 °C up to 3 months.').timer).toBeUndefined();
  });
  it('reads "JoVE used 1500 rpm for 30 sec." as 30 s unless the card says [-]', () => {
    const body = ['Spin per validated rotor SOP.', 'JoVE used 1500 rpm for 30 sec.'];
    expect(card('34.3  BOTTLES / WASH 1', ...body).timer).toEqual({ seconds: 30, rounds: 1 });
    expect(card('34.3  BOTTLES / WASH 1 [-]', ...body).timer).toBeUndefined();
    const shipped = parseProtocol(JOVE_562.find((b) => b.builtin === 'jove562-cnbm')!.source).steps.find((s) => s.text.startsWith('34.3'))!;
    expect(shipped.text).toBe('34.3 BOTTLES / WASH 1');
    expect(shipped.timer).toBeUndefined();
  });
});

// Second round: problems that the fixes above introduced or left, found on re-checking them.
describe('cards written without blank lines between them', () => {
  it('starts the next grouped card in sequence: "02  STOP / CHECK TEMP" after card 01', () => {
    const p = parseProtocol('# T\n15 Digest\n01  PAPAIN IN [30m]\n02  STOP / CHECK TEMP\n03  WASH [x3]');
    expect(texts(p)).toEqual(['15.1 PAPAIN IN', '15.2 STOP / CHECK TEMP', '15.3 WASH']);
    expect(p.steps[0]).toMatchObject({ timer: { seconds: 1800, rounds: 1 }, body: [], section: '15 Digest' });
    expect(p.steps[1].hold).toBe(true);
    expect(p.steps[2].count).toBe(3);
  });
  it('starts the next dotted card in sequence: "01.1  THAW", "01.2  COUNT", "01.3  PLATE"', () => {
    const p = parseProtocol('01.1  THAW\n01.2  COUNT\nUse trypan blue.\n01.3  PLATE');
    expect(texts(p)).toEqual(['01.1 THAW', '01.2 COUNT', '01.3 PLATE']);
    expect(p.steps.map((s) => s.body)).toEqual([[], ['Use trypan blue.'], []]);
    expect(p.steps.map((s) => s.code)).toEqual(['01.1', '01.2', '01.3']);
  });
  it('starts a new group straight after a card body: "09 Next" then its card 01', () => {
    const p = parseProtocol('08 Coat\n01  COAT\ndo it\n09 Next\n01  X\ny');
    expect(texts(p)).toEqual(['08.1 COAT', '09.1 X']);
    expect(p.steps.map((s) => s.body)).toEqual([['do it'], ['y']]);
    expect(p.steps.map((s) => s.section)).toEqual(['08 Coat', '09 Next']);
  });
  it('keeps lines that are not the next code in the card, between cards that are', () => {
    const p = parseProtocol('# T\n\n01.2  DS STOCK A / SALTS\n80.0  g NaCl\n4.0  g KCl\n01.4  not next\n01.3  GLUCOSE\n1.4  g glucose\n01.3  again');
    expect(texts(p)).toEqual(['01.2 DS STOCK A / SALTS', '01.3 GLUCOSE']);
    expect(p.steps[0].body).toEqual(['80.0  g NaCl', '4.0  g KCl', '01.4  not next']);
    expect(p.steps[1].body).toEqual(['1.4  g glucose', '01.3  again']);
  });
  it('keeps "24 wells per plate" in its grouped card when the line after it is not a card 01', () => {
    const p = parseProtocol('# T\n08 Day 0 checks\n01  PLATE\n24 wells per plate\n30  min at 37 C\n02  NEXT\n10  mL DS');
    expect(texts(p)).toEqual(['08.1 PLATE', '08.2 NEXT']);
    expect(p.steps[0].body).toEqual(['24 wells per plate', '30  min at 37 C']);
    expect(p.steps[1].body).toEqual(['10  mL DS']);
  });
});

describe('materials and ingredient headings with a qualifier and no colon', () => {
  it('reads "Materials (per plate)" as a materials heading', () => {
    const p = parseProtocol('# T\n## Materials (per plate)\n- PBS\n- Trypsin\n## Steps\n1. Wash');
    expect(p.materials).toEqual(['PBS', 'Trypsin']);
    expect(texts(p)).toEqual(['Wash']);
  });
  it('reads "Ingredients (for 1 L)" as an ingredient heading, so the recipe scales', () => {
    const p = parseProtocol('# Recipe\nMakes: 1 L\n## Ingredients (for 1 L)\n- 5 g NaCl\n1. Mix');
    expect(p.ingredients).toEqual([{ name: 'NaCl', amount: { value: 5, unit: 'g' }, amountText: '5 g' }]);
    expect(texts(p)).toEqual(['5 g NaCl', 'Mix']);
  });
  it.each([
    ['Ingredients for 500 mL'],
    ['Components per reaction'],
    ['## Ingredients for 500 mL'],
  ])('reads %j as an ingredient heading', (heading) => {
    const p = parseProtocol(`# R\n${heading}\n- 5 g NaCl\n1. Mix`);
    expect(p.ingredients.map((i) => i.name)).toEqual(['NaCl']);
    expect(texts(p)).toEqual(['5 g NaCl', 'Mix']);
  });
  it.each([
    ['Materials for 6 wells'],
    ['Materials.'],
    ['Materials and reagents (per plate).'],
    ['Reagents per well'],
    ['## Equipment for the perfusion'],
  ])('reads %j as a materials heading', (heading) => {
    const p = parseProtocol(`# T\n${heading}\n- PBS\n- Trypsin\n1. Wash`);
    expect(p.materials).toEqual(['PBS', 'Trypsin']);
    expect(texts(p)).toEqual(['Wash']);
  });
  it.each([
    ['Buffer exchange'],
    ['Buffer rinse for 5 min'],
    ['Solution change'],
    ['Buffer for 5 min'],
    ['Buffer (5 min)'],
    ['Equipment for 30 min under UV'],
    ['Reagents for day 2 are thawed overnight on ice'],
    ['Solutions for day 0'],
    ['Solutions (day 0)'],
    ['Buffer (optional)'],
  ])('leaves %j a step', (line) => {
    const p = parseProtocol(`Quick stain\nRinse slides\n${line}\nMount`);
    expect(p.materials).toEqual([]);
    expect(texts(p)).toEqual(['Rinse slides', line, 'Mount']);
  });
  it('keeps "## Solutions (day 0)" a section with its bulleted steps, like "## Solutions for day 0"', () => {
    const p = parseProtocol('# T\n## Solutions (day 0)\n- Thaw aliquots\n- Warm medium for 10 min\n## Buffers.\n- TBS\n1. Wash');
    expect(texts(p)).toEqual(['Thaw aliquots', 'Warm medium for 10 min', 'Wash']);
    expect(p.steps[0].section).toBe('Solutions (day 0)');
    expect(p.materials).toEqual(['TBS']);
  });
});

describe('fallback title of text pasted with an indent', () => {
  it('takes the indented first line "    My protocol" as the title', () => {
    const p = parseProtocol('    My protocol\n    1. Wash\n    2. Spin');
    expect(p.title).toBe('My protocol');
    expect(texts(p)).toEqual(['Wash', 'Spin']);
  });
  it('takes a first line that starts with a tab as the title', () => {
    const p = parseProtocol('\tMy protocol\n\t1. Wash\n\t2. Spin');
    expect(p.title).toBe('My protocol');
    expect(texts(p)).toEqual(['Wash', 'Spin']);
  });
});

describe('tags that touch something', () => {
  const step = (line: string) => parseProtocol(`# T\n1. ${line}`).steps[0];
  const fiveMin = { seconds: 300, rounds: 1 };

  it('reads [stop] and [hold] whatever touches them: "[stop]Check water bath"', () => {
    expect(step('[stop]Check water bath')).toMatchObject({ text: 'Check water bath', hold: true });
    expect(step('Hold[stop]here')).toMatchObject({ text: 'Hold here', hold: true });
    expect(step('Check the lot([hold])')).toMatchObject({ text: 'Check the lot', hold: true });
    expect(step('Wait[HOLD].')).toMatchObject({ text: 'Wait.', hold: true });
  });
  it('reads a tag in parentheses: "Wash ([5m])"', () => {
    expect(step('Wash ([5m])')).toMatchObject({ text: 'Wash', timer: fiveMin });
    expect(step('Wash ([5m]) twice')).toMatchObject({ text: 'Wash twice', timer: fiveMin });
    expect(step('Rinse the wells ([x3])')).toMatchObject({ text: 'Rinse the wells', count: 3 });
  });
  it('reads a tag straight after another bracket: "Wash [optional][5m]"', () => {
    expect(step('Wash [optional][5m]')).toMatchObject({ text: 'Wash [optional]', timer: fiveMin });
    expect(step('Spin [5m][stop]')).toMatchObject({ text: 'Spin', timer: fiveMin, hold: true });
    // Both tags are cut out; a tally takes the place of the timer, as it always has.
    expect(step('Spin [5m][x3]')).toMatchObject({ text: 'Spin', count: 3 });
    expect(step('Spin [x3][5m]')).toMatchObject({ text: 'Spin', count: 3 });
  });
  it('still leaves a timer or tally tag that touches a word in the text', () => {
    expect(step('[5m]ethyl ester')).toMatchObject({ text: '[5m]ethyl ester' });
    expect(step('Add f(x)[5m]a').timer).toBeUndefined();
    expect(step('Add [3H]thymidine')).toMatchObject({ text: 'Add [3H]thymidine' });
  });
});

describe('HotSHOT starter', () => {
  it('says the neutralization buffer is pH 5 and is not to be adjusted', () => {
    const hotshot = parseProtocol(STARTER_PROTOCOLS.find((p) => p.builtin === 'starter-hotshot')!.source);
    expect(hotshot.materials).toContain('Neutralization buffer (40 mM Tris-HCl, pH 5; do not adjust)');
    expect(hotshot.materials.filter((m) => m.startsWith('Neutralization buffer'))).toHaveLength(1);
  });
});
