import { describe, expect, it } from 'vitest';
import {
  activeRun, addNote, filledCount, initialState, lastUsedValues, libraryOf, normalize, reduceGesture, runLog, saveProtocol, screenItems,
  sectionsOf, setValue, tick, withBuiltins,
} from '../src/core/app';
import { formatTimer } from '../src/core/duration';
import { blankTotal, fillStep, parseProtocol, protocolFromSource } from '../src/core/parse';
import { JOVE_562 } from '../src/data/jove562';
import type { AppState, Gesture } from '../src/core/types';
import { builtinProtocols, FIRST_RELEASE_BUILTINS } from '../src/data/builtins';
import { buildPage } from '../src/glasses/layout';
import { BODY_LINES, INNER_W, stepPages } from '../src/glasses/pages';
import { bridgeCall, BridgeTimeout } from '../src/glasses/queue';
import { lineCount } from '../src/glasses/text';

const T0 = 1_700_000_000_000;

const play = (state: AppState, gestures: (Gesture['type'] | Gesture)[], now = T0): AppState =>
  gestures.reduce<AppState>((s, g) => reduceGesture(s, typeof g === 'string' ? ({ type: g } as Gesture) : g, now), state);
const textOf = (state: AppState, name: string, now = T0) => {
  const box = buildPage(state, now).boxes.find((b) => b.name === name);
  return box?.type === 'text' ? box.content : undefined;
};
const labels = (state: AppState, now = T0) => screenItems(state, now).map((i) => i.label);
const pick = (state: AppState, label: string | RegExp, now = T0): AppState => {
  const index = labels(state, now).findIndex((l) => (typeof label === 'string' ? l === label : label.test(l)));
  if (index < 0) throw new Error(`no row ${String(label)} in ${JSON.stringify(labels(state, now))}`);
  return play(state, [{ type: 'select', index }], now);
};
/** A protocol opened from its menu with "Start". */
const start = (source: string): AppState => {
  const state = normalize(initialState([protocolFromSource(source, T0, { id: 'p' })]));
  return pick({ ...state, screen: { kind: 'menu', protocolId: 'p' } }, '▶ Start');
};
const logOf = (state: AppState, id = 'p') => runLog(state.protocols.find((p) => p.id === id)!, state.runs[id], (t) => String((t - T0) / 1000), state.values[id]);

/** As exported from the glasses' notes: a code, two spaces, a title, the card's lines, a blank line. */
const DOTTED = `15.2  DIGEST / 30 MIN
Move cortex into enzyme.
Incubate at 37 C for 30 min.
Set timer. Record end time.

16.1  AFTER 30 MIN DIGEST
Transfer tissue to 10 mL DS.
Let settle for 1 min.
Move tissue to T2 next.

16.2  T2 / HIGH 1 OF 2
Transfer tissue to T2.
Swirl gently.
Let settle for 2-3 min.
Next is T3 HIGH.

11.1  STOP / VERIFY CYSTEINE
SOP stock ____ mg/mL
Use ____ uL for ____ mg.
Hold T1 if unconfirmed.

01.2  DS STOCK A / SALTS
80.0 g NaCl + 4.0 g KCl
0.24 g Na2HPO4, anhydrous
0.30 g KH2PO4, anhydrous
`;

const GROUPED = `08 Day 0 checks
01  STOP / T1 L-CYSTEINE
JoVE recipes conflict.
Verify stock, mg and uL by SOP
before mixing or collecting.

02  CHECK 15 mm PLAN
Fill in 11 and 19 per SOP.


34 Bottle tissue
02  BOTTLE DIGEST
Pipette off DS.
37 C, CO2-free for 30 min.

03  BOTTLES / WASH 1
Move tissue to DS tube 1.
JoVE used 1500 rpm for 30 sec.
`;

describe('note-card formats', () => {
  it('reads dotted cards: title, lines kept as written, timer found in the lines', () => {
    const p = parseProtocol(DOTTED);
    expect(p.title).toBe('Untitled protocol');
    expect(p.steps.map((s) => s.text)).toEqual([
      '15.2 DIGEST / 30 MIN', '16.1 AFTER 30 MIN DIGEST', '16.2 T2 / HIGH 1 OF 2', '11.1 STOP / VERIFY CYSTEINE', '01.2 DS STOCK A / SALTS',
    ]);
    expect(p.steps[0].body).toEqual(['Move cortex into enzyme.', 'Incubate at 37 C for 30 min.', 'Set timer. Record end time.']);
    expect(p.steps[0].timer).toEqual({ seconds: 1800, rounds: 1 });
    expect(p.steps[1].timer).toEqual({ seconds: 60, rounds: 1 });
    expect(p.steps[2].timer).toEqual({ seconds: 120, rounds: 1, maxSeconds: 180 });
    expect(p.steps[3]).toMatchObject({ hold: true, blankStart: 0, blankCount: 3 });
    expect(p.steps[3].timer).toBeUndefined();
    // "80.0 g NaCl" starts with digits and a dot but is a line of the card, not a new card.
    expect(p.steps[4].body).toHaveLength(3);
  });

  it('reads grouped cards: the group becomes the section and part of the code', () => {
    const p = parseProtocol(`# Neurons\n${GROUPED}`);
    expect(p.title).toBe('Neurons');
    expect(p.steps.map((s) => [s.section, s.text])).toEqual([
      ['08 Day 0 checks', '08.1 STOP / T1 L-CYSTEINE'],
      ['08 Day 0 checks', '08.2 CHECK 15 mm PLAN'],
      ['34 Bottle tissue', '34.2 BOTTLE DIGEST'],
      ['34 Bottle tissue', '34.3 BOTTLES / WASH 1'],
    ]);
    // "37 C, CO2-free for 30 min." is followed by a blank line, so it is not mistaken for a group heading.
    expect(p.steps[2].body).toEqual(['Pipette off DS.', '37 C, CO2-free for 30 min.']);
    expect(p.steps[2].timer).toEqual({ seconds: 1800, rounds: 1 });
  });

  it('mixes cards with tags, warnings, notes and ordinary steps', () => {
    const p = parseProtocol('# Mix\n## Part A\n09.1  RINSE [x5]\nAspirate after each rinse.\n! Keep sterile\n> Count aloud\n\n1. Then an ordinary step for 5 min\n   a note');
    expect(p.steps[0]).toMatchObject({ text: '09.1 RINSE', count: 5, body: ['Aspirate after each rinse.'], warnings: ['Keep sterile'], notes: ['Count aloud'], section: 'Part A' });
    expect(p.steps[1]).toMatchObject({ text: 'Then an ordinary step for 5 min', notes: ['a note'], body: [] });
    expect(p.steps[1].timer).toEqual({ seconds: 300, rounds: 1 });
  });
});

describe('built-in neuron culture protocols', () => {
  const builtins = builtinProtocols(T0);
  const byId = (id: string) => builtins.find((p) => p.builtin === id)!;
  const neurons = builtins.filter((p) => p.builtin!.startsWith('jove562-'));

  it('ships the five JoVE 562 protocols first, with every card', () => {
    expect(builtins.slice(0, 5).map((p) => [p.title, p.steps.length])).toEqual([
      ['Neurons · Plan + reagents', 22],
      ['Neurons · Day -1 glass', 8],
      ['Neurons · Day 0 isolation', 45],
      ['Neurons · Feeding', 6],
      ['Neurons · Conditioned medium', 26],
    ]);
    expect(byId('jove562-plan').materials).toHaveLength(22);
  });

  it('has timers, the tally and stop points exactly where the cards call for them', () => {
    const marked = neurons.flatMap((p) =>
      p.steps.flatMap((s) => {
        const code = s.text.slice(0, 4);
        const marks = [s.timer ? formatTimer(s.timer) : '', s.count ? `x${s.count}` : '', s.hold ? 'stop' : ''].filter(Boolean);
        return marks.length ? [`${code} ${marks.join(' ')}`] : [];
      }),
    );
    expect(marked).toEqual([
      '08.1 stop', '09.1 x5', '11.1 stop', '15.2 30 min', '16.1 1 min', '16.2 2–3 min', '16.3 2–3 min',
      '17.1 2–3 min', '17.2 2–3 min', '17.3 2–3 min', '19.1 stop', '19.3 1 h',
      '32.2 4 × 1 min', '33.1 stop', '34.2 30 min',
    ]);
  });

  it('has the fill-in blanks of cards 11.1, 11.2 and 19.1', () => {
    const day0 = byId('jove562-day0');
    expect(blankTotal(day0)).toBe(8);
    expect(day0.steps.filter((s) => s.blankCount).map((s) => [s.text.slice(0, 4), s.blankCount])).toEqual([['11.1', 3], ['11.2', 2], ['19.1', 3]]);
  });

  it('fits every card on one glasses screen, in characters the glasses can draw', () => {
    for (const protocol of neurons) {
      for (const step of protocol.steps) {
        const pages = stepPages(step);
        expect(pages, step.text).toHaveLength(1);
        expect(lineCount(pages[0], INNER_W), step.text).toBeLessThanOrEqual(BODY_LINES);
        expect(pages[0], step.text).not.toContain('?');
      }
    }
    expect(stepPages(byId('jove562-day0').steps.find((s) => s.text.startsWith('12.1'))!)[0]).toContain('300 μL BSA/TI stock');
  });

  it('ships the checklist recipes as recipes, listed apart from the protocols', () => {
    const state = normalize(initialState(builtins));
    expect(libraryOf(state, 'protocol')).toHaveLength(9);
    const recipes = libraryOf(state, 'recipe');
    expect(recipes).toHaveLength(18);
    expect(recipes.every((r) => r.builtin!.startsWith('recipe562-'))).toBe(true);
    const ds = byId('recipe562-ds');
    expect(ds.makes).toEqual({ text: '500 mL', amount: { value: 500, unit: 'mL' } });
    expect(ds.ingredients.map((i) => [i.amountText ?? '', i.name])).toEqual([
      ['400 mL', 'ultrapure water to start'], ['25 mL', 'DS stock A'], ['14 mL', 'DS stock B'], ['3.0 g', 'D-glucose'], ['7.5 g', 'sucrose'],
      ['', 'NaOH 1 N, to adjust to pH 7.4'],
    ]);
    // The unresolved L-cysteine amount stays unresolved: no number, and a stop point in front of the mixing.
    const t1 = byId('recipe562-t1');
    expect(t1.ingredients.find((i) => /cysteine/i.test(i.name))?.amount).toBeUndefined();
    expect(t1.steps.find((s) => !s.ingredient)).toMatchObject({ hold: true });
  });

  it('offers new built-ins to an existing library once, and never brings back deleted ones', () => {
    const old = normalize({ ...initialState([protocolFromSource('# Mine\n1. Step', T0, { id: 'mine' })]), builtins: FIRST_RELEASE_BUILTINS });
    const upgraded = withBuiltins(old, builtins);
    expect(upgraded.protocols.slice(0, 5).map((p) => p.id)).toEqual(['jove562-plan', 'jove562-glass', 'jove562-day0', 'jove562-feeds', 'jove562-cnbm']);
    expect(upgraded.protocols[upgraded.protocols.length - 1].id).toBe('mine');
    const trimmed = { ...upgraded, protocols: upgraded.protocols.filter((p) => p.id !== 'jove562-feeds') };
    expect(withBuiltins(trimmed, builtins)).toBe(trimmed);
  });

  it('brings a corrected built-in to a library that never edited it, but not while it is running or after an edit', () => {
    const shipped = JOVE_562.find((p) => p.builtin === 'jove562-day0')!.source;
    const wrong = shipped.replace('Add 7 µL of 0.1 N NaOH.', 'Add 70 µL of 0.1 N NaOH.');
    expect(wrong).not.toBe(shipped);
    const stale = (source: string, builtin?: string) =>
      normalize({ ...initialState([protocolFromSource(source, 1, { id: 'jove562-day0', builtin })]), builtins: builtins.map((p) => p.builtin!) });
    const card = (state: AppState) => state.protocols[0].steps.find((s) => s.text.startsWith('11.3'))!.body.join(' ');

    expect(card(withBuiltins(stale(wrong, 'jove562-day0'), builtins))).toContain('Add 7 µL of 0.1 N NaOH.');
    // An edited copy has lost its built-in mark and is the user's own.
    expect(card(withBuiltins(stale(wrong), builtins))).toContain('Add 70 µL');
    // During a run nothing moves under the user's hands; the correction lands once the run is over.
    const running = pick({ ...stale(wrong, 'jove562-day0'), screen: { kind: 'menu', protocolId: 'jove562-day0' } }, '▶ Start');
    expect(card(withBuiltins(running, builtins))).toContain('Add 70 µL');
  });
});

describe('tally steps', () => {
  it('counts one tap per repetition, then checks off', () => {
    let s = start('# T\n1. Rinse with sterile water [x5]\n2. Dry');
    expect(textOf(s, 'status')).toBe('□□□□□ 0/5 · tap after each');
    s = play(s, ['tap', 'tap', 'tap']);
    expect(textOf(s, 'status')).toBe('■■■□□ 3/5 · tap after each');
    expect(activeRun(s, 'p')!.stepIndex).toBe(0);
    s = play(s, ['tap', 'tap']);
    expect(textOf(s, 'status')).toBe('■■■■■ 5/5 · tap to continue');
    s = play(s, ['tap']);
    expect(activeRun(s, 'p')).toMatchObject({ stepIndex: 1, done: { 0: T0 } });
    expect(logOf(s)).toContain('Done: 1. Rinse with sterile water [counted 5/5]');
  });

  it('can take one count back, or be reset', () => {
    let s = play(start('# T\n1. Rinse [x3]\n2. Dry'), ['tap', 'tap', 'double']);
    s = pick(s, 'Undo last check-off');
    expect(textOf(s, 'status')).toBe('■□□ 1/3 · tap after each');
    s = pick(play(s, ['tap', 'double']), 'Reset count');
    s = pick(s, /^▶ Resume/);
    expect(textOf(s, 'status')).toBe('□□□ 0/3 · tap after each');
  });
});

describe('stop points', () => {
  const SRC = '# T\n1. STOP: verify the stock is ____ mg/mL\n2. Mix\n3. Finish';

  it('needs two taps and cannot be swiped past', () => {
    let s = start(SRC);
    expect(textOf(s, 'status')).toBe('▲ STOP · tap to confirm · 1 blank open');
    s = play(s, ['down']);
    expect(activeRun(s, 'p')!.stepIndex).toBe(0);
    expect(textOf(s, 'status')).toBe('▲ STOP · confirm it first (tap)');
    s = play(s, ['tap']);
    expect(textOf(s, 'status')).toBe('▲ STOP · tap once more to confirm');
    expect(activeRun(s, 'p')!.done[0]).toBeUndefined();
    s = play(s, ['tap'], T0 + 1500);
    expect(activeRun(s, 'p')).toMatchObject({ stepIndex: 1, done: { 0: T0 + 1500 }, held: { 0: T0 + 1500 } });
    expect(logOf(s)).toContain('1.5  Stop point confirmed (1 value left blank): 1. STOP: verify the stock is ____ mg/mL');
    // Once confirmed it no longer blocks.
    s = play(s, ['up', 'down']);
    expect(activeRun(s, 'p')!.stepIndex).toBe(1);
  });

  it('forgets a first tap after ten seconds, or if the user moves away', () => {
    let s = play(start(SRC), ['tap'], T0);
    expect(textOf(s, 'status', T0 + 11_000)).toBe('▲ STOP · tap to confirm · 1 blank open');
    s = play(s, ['tap'], T0 + 11_000); // too late: this is a first tap again
    expect(activeRun(s, 'p')!.done[0]).toBeUndefined();
    s = pick(play(s, ['double'], T0 + 12_000), /^▶ Resume/, T0 + 12_000);
    s = play(s, ['tap'], T0 + 12_500);
    expect(activeRun(s, 'p')!.done[0]).toBeUndefined();
  });

  it('holds on a stop point that also has a timer: confirm first, then the timer, and no way past by tapping', () => {
    let s = start('# T\n1. STOP: verify the lot, then digest for 30 min\n2. Wash\n3. End');
    expect(textOf(s, 'status')).toBe('▲ STOP · tap to confirm');
    s = play(s, ['tap', 'tap'], T0);
    expect(activeRun(s, 'p')).toMatchObject({ stepIndex: 0, held: { 0: T0 }, timers: {} });
    expect(textOf(s, 'status')).toBe('● Timer 30 min · tap to start');
    s = play(s, ['tap', 'tap', 'tap'], T0 + 1000);
    expect(activeRun(s, 'p')).toMatchObject({ stepIndex: 0, done: {} });
    expect(activeRun(s, 'p')!.timers[0].status).toBe('running');
  });

  it('can still be bypassed deliberately through the step list', () => {
    let s = pick(play(start(SRC), ['double']), 'Jump to step…');
    s = pick(s, '□ 3. Finish');
    expect(activeRun(s, 'p')!.stepIndex).toBe(2);
  });
});

describe('fill-in values', () => {
  const SRC = '# T\n11.1  STOP / VERIFY CYSTEINE\nSOP stock ____ mg/mL\nUse ____ uL for ____ mg.\n\n11.2  PAPAIN\nLot ____ U/mL.\n';
  const fresh = () => normalize(initialState([protocolFromSource(SRC, T0, { id: 'p' })]));

  it('says on the glasses that values are missing before the run is started', () => {
    const menu: AppState = { ...fresh(), screen: { kind: 'menu', protocolId: 'p' } };
    expect(labels(menu)[0]).toBe('▲ 4 values to fill in (phone)');
    const told = pick(menu, /values to fill in/);
    expect(textOf(told, 'body')).toContain('4 values still blank.');
    expect(labels({ ...setValue(setValue(setValue(setValue(menu, 'p', 0, '8'), 'p', 1, '100'), 'p', 2, '0.8'), 'p', 3, '32'), screen: menu.screen })[0]).toBe('▶ Start');
  });

  it('shows values on the glasses and records them in the log', () => {
    let s = start(SRC);
    expect(textOf(s, 'body')).toBe('11.1 STOP / VERIFY CYSTEINE\nSOP stock ____ mg/mL\nUse ____ uL for ____ mg.');
    s = setValue(setValue(setValue(s, 'p', 0, '8'), 'p', 1, '100'), 'p', 2, ' 0.8 ');
    expect(filledCount(s, s.protocols[0])).toBe(3);
    expect(textOf(s, 'body')).toBe('11.1 STOP / VERIFY CYSTEINE\nSOP stock 8 mg/mL\nUse 100 uL for 0.8 mg.');
    expect(textOf(s, 'status')).toBe('▲ STOP · tap to confirm');
    s = play(s, ['tap', 'tap']);
    expect(textOf(s, 'status')).toBe('▲ 1 value not filled in · tap when done');
    const logText = logOf(s);
    expect(logText).toContain('Values:\n  SOP stock 8 mg/mL\n  Use 100 uL for 0.8 mg.\n  Lot ____ U/mL.');
    expect(logText).toContain('Stop point confirmed: 11.1 STOP / VERIFY CYSTEINE');
    expect(logText).toContain('Done: 11.1 STOP / VERIFY CYSTEINE [SOP stock 8 mg/mL; Use 100 uL for 0.8 mg.]');
  });

  it('keeps the values with the finished run and starts the next prep blank', () => {
    let s = setValue(setValue(start(SRC), 'p', 0, '8'), 'p', 3, '32');
    s = play(s, ['tap', 'tap', 'tap', 'tap'], T0 + 5000); // confirm, check off 11.1, check off 11.2, finish
    expect(s.screen.kind).toBe('finished');
    expect(s.values.p).toBeUndefined();
    expect(s.runs.p.values).toEqual(['8', '', '', '32']);
    expect(logOf(s)).toContain('  Lot 32 U/mL.');
    expect(lastUsedValues(s, 'p')).toEqual(['8', '', '', '32']);
    expect(filledCount(s, s.protocols[0])).toBe(0);
  });

  it('follows blanks through an edit instead of landing in the wrong ones', () => {
    let s = setValue(setValue(start(SRC), 'p', 0, '8'), 'p', 3, '32');
    expect(fillStep(s.protocols[0].steps[1], s.values.p).body).toEqual(['Lot 32 U/mL.']);
    // The two cards swap places: each value has to stay with its own line.
    const swapped = '# T\n11.2  PAPAIN\nLot ____ U/mL.\n\n11.1  STOP / VERIFY CYSTEINE\nSOP stock ____ mg/mL\nUse ____ uL for ____ mg.\n';
    s = saveProtocol(s, protocolFromSource(swapped, T0 + 1, { id: 'p' }));
    expect(s.values.p).toEqual(['32', '8', '', '']);
    // A blank whose line was reworded has no value to inherit.
    s = saveProtocol(s, protocolFromSource(swapped.replace('Lot ____ U/mL.', 'Activity ____ U/mL.'), T0 + 2, { id: 'p' }));
    expect(s.values.p).toEqual(['', '8', '', '']);
  });
});

describe('range timers', () => {
  it('signals at the minimum, keeps counting, and warns past the limit', () => {
    let s = play(start('# T\n1. Let settle for 2-3 min.\n2. Next'), ['tap']);
    expect(textOf(s, 'status', T0 + 30_000)).toBe('▶ 1:30 left · limit 3 min');
    let result = tick(s, T0 + 120_000);
    expect(result.finished).toHaveLength(1);
    s = result.state;
    expect(textOf(s, 'status', T0 + 135_000)).toBe('■ Minimum reached · 2:15 of 3:00 · tap to continue');
    expect(tick(s, T0 + 179_000).state).toBe(s);
    result = tick(s, T0 + 181_000);
    expect(result.finished[0].timer.over).toBe(true);
    s = result.state;
    // The overrun counts from the limit, not from the minimum.
    expect(textOf(s, 'status', T0 + 200_000)).toBe('▲ 3 min limit passed · +0:20 · tap to continue');
    expect(tick(s, T0 + 300_000).state).toBe(s);
    s = play(s, ['tap'], T0 + 205_000);
    const logText = logOf(s);
    expect(logText).toContain('0  Timer started (2–3 min): 1. Let settle for 2-3 min.');
    expect(logText).toContain('120  Timer finished (minimum reached): 1. Let settle for 2-3 min.');
    expect(logText).toContain('180  Past the upper time limit: 1. Let settle for 2-3 min.');
    expect(logText).toContain('205  Done: 1. Let settle for 2-3 min. [3:25 after timer start]');
  });

  it('does not raise the limit alarm for a step that was left in time', () => {
    // Checked off in time.
    let s = play(start('# T\n1. Let settle for 2-3 min.\n2. Next'), ['tap']);
    s = play(tick(s, T0 + 120_000).state, ['tap'], T0 + 150_000);
    expect(tick(s, T0 + 400_000).finished).toHaveLength(0);
    // Not tapped, but the next timed step was started: the first one is over.
    s = play(start('# T\n1. Let settle for 2-3 min.\n2. Let settle for 2-3 min.\n3. End'), ['tap']);
    s = play(tick(s, T0 + 120_000).state, ['down', 'tap'], T0 + 150_000);
    expect(activeRun(s, 'p')!.done[0]).toBe(T0 + 150_000);
    expect(tick(s, T0 + 185_000).finished).toHaveLength(0);
  });
});

describe('long protocols', () => {
  const day0 = builtinProtocols(T0).find((p) => p.builtin === 'jove562-day0')!;
  const open = () => pick({ ...normalize(initialState([day0])), screen: { kind: 'menu', protocolId: day0.id } }, '▶ Start');
  const filled = (state: AppState) => [0, 1, 2, 3, 4, 5, 6, 7].reduce((s, i) => setValue(s, day0.id, i, String(i + 1)), state);

  it('jumps by section first, then by card, opening on where the user is', () => {
    let s = pick(play(open(), ['double']), 'Jump to step…');
    expect(s.screen).toMatchObject({ kind: 'sections', from: 0 });
    expect(sectionsOf(day0)).toHaveLength(12);
    expect(labels(s)[0]).toBe('▶ 08 Day 0 checks · 0/4');
    s = pick(s, '□ 15 Digest 30 min · 0/4');
    expect(labels(s)).toEqual(['□ 15.1 FILTER T1', '□ 15.2 DIGEST / 30 MIN', '□ 15.3 DURING DIGESTION', '□ 15.4 LINE UP WASHES']);
    expect(play(s, ['double']).screen.kind).toBe('sections');
    s = pick(s, '□ 15.2 DIGEST / 30 MIN');
    expect(textOf(s, 'body')).toBe('15.2 DIGEST / 30 MIN\nMove cortex into enzyme.\nIncubate at 37 °C for 30 min.\nSet timer. Record end time.');
    expect(textOf(s, 'head')).toBe('Neurons · Day 0 isolation · 15 Digest 30 min');
    expect(textOf(s, 'status')).toBe('● Timer 30 min · tap to start');
    // From here the jump list opens on this section and this card, so getting back takes two taps.
    s = pick(play(s, ['double']), 'Jump to step…');
    expect(labels(s)[0]).toBe('▶ 15 Digest 30 min · 0/4');
    s = pick(s, '▶ 15 Digest 30 min · 0/4');
    expect(labels(s)[0]).toBe('▶ 15.2 DIGEST / 30 MIN');
    // The menu also knows where the work stands, whatever is being looked at.
    expect(labels(play(pick(s, '▶ 15.2 DIGEST / 30 MIN'), ['double']))).toContain('Next to do · 08.1 STOP / T1 L-CYSTEINE');
  });

  it('names timers by card code in the bottom line', () => {
    let s = pick(pick(pick(play(open(), ['double']), 'Jump to step…'), '□ 15 Digest 30 min · 0/4'), '□ 15.2 DIGEST / 30 MIN');
    s = play(s, ['tap', 'down']);
    const lines = new Set([0, 1, 2].map((i) => textOf(s, 'banner', T0 + 1000 + i * 4000)!.replace(/ \(\d\/\d\)$/, '').replace(/\d+:\d\d$/, '')));
    expect([...lines].sort()).toEqual(['Next: 15.4 LINE UP WASHES', '▶ 15.2 · ']);
  });

  it('logs a flag with its reason and typed notes against the current card', () => {
    let s = pick(play(open(), ['double']), 'Flag this step…', T0 + 4000);
    expect(labels(s)).toContain('Spilled or lost volume');
    s = pick(s, 'Spilled or lost volume', T0 + 5000);
    expect(s.screen.kind).toBe('step');
    s = addNote(s, day0.id, '  pH strip read 7.3  ', T0 + 9000);
    const logText = logOf(s, day0.id);
    expect(logText).toContain('5  FLAGGED (Spilled or lost volume): 08.1 STOP / T1 L-CYSTEINE');
    expect(logText).toContain('9  Note at 08.1 STOP / T1 L-CYSTEINE: pH strip read 7.3');
  });

  it('runs the whole day-0 protocol to the end, and the record lists what was skipped', () => {
    let s = filled(open());
    let now = T0;
    const tap = () => {
      now += 1000;
      s = play(tick(s, now).state, ['tap'], now);
    };
    let guard = 0;
    while (s.screen.kind === 'step' && guard++ < 400) {
      const run = activeRun(s, day0.id)!;
      const step = day0.steps[run.stepIndex];
      const timer = run.timers[run.stepIndex];
      if (step.text.startsWith('15.3')) {
        // Skip one card by swiping, as someone would who did it earlier.
        s = play(s, ['down'], now);
        continue;
      }
      if (step.timer && timer?.status === 'running') now = timer.endsAt!; // let the timer run out
      tap();
    }
    expect(s.screen.kind).toBe('finished');
    const run = s.runs[day0.id];
    expect(Object.keys(run.done)).toHaveLength(44);
    const logText = logOf(s, day0.id);
    expect(logText).toContain('44/45 steps checked off');
    expect(logText).toContain('Not checked off:\n  15.3 DURING DIGESTION');
    expect(logText).toContain('Done: 09.1 AFTER OVERNIGHT PDL [counted 5/5]');
    expect(logText).toMatch(/Done: 15\.2 DIGEST \/ 30 MIN \[30:01 after timer start\]/);
    expect(logText).toContain('Stop point confirmed: 19.1 STOP / CHECK 15 mm DOSE');
    // Timestamps never run backwards.
    const times = run.events.map((e) => e.t);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});

describe('glasses call queue', () => {
  it('runs calls strictly one after another, even when one fails', async () => {
    const order: string[] = [];
    const slow = bridgeCall(async () => {
      order.push('a-start');
      await new Promise((r) => setTimeout(r, 20));
      order.push('a-end');
      throw new Error('boom');
    });
    const fast = bridgeCall(async () => {
      order.push('b');
      return 2;
    });
    await expect(slow).rejects.toThrow('boom');
    await expect(fast).resolves.toBe(2);
    expect(order).toEqual(['a-start', 'a-end', 'b']);
  });

  it('gives up on a call that hangs and lets the next one through', async () => {
    const hung = bridgeCall(() => new Promise<never>(() => undefined), 20);
    const next = bridgeCall(async () => 'ok');
    await expect(hung).rejects.toBeInstanceOf(BridgeTimeout);
    await expect(next).resolves.toBe('ok');
  });
});
