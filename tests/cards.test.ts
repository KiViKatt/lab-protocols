import { describe, expect, it } from 'vitest';
import {
  activeRun, addNote, filledCount, initialState, normalize, reduceGesture, runLog, saveProtocol, screenItems, sectionsOf,
  setValue, tick, withBuiltins,
} from '../src/core/app';
import { formatTimer } from '../src/core/duration';
import { blankTotal, fillStep, parseProtocol, protocolFromSource } from '../src/core/parse';
import type { AppState, Gesture } from '../src/core/types';
import { builtinProtocols, FIRST_RELEASE_BUILTINS } from '../src/data/builtins';
import { buildPage } from '../src/glasses/layout';
import { BODY_LINES, INNER_W, stepPages } from '../src/glasses/pages';
import { bridgeCall, BridgeTimeout } from '../src/glasses/queue';
import { lineCount } from '../src/glasses/text';
import { decode, encode } from '../src/storage';

const T0 = 1_700_000_000_000;

const play = (state: AppState, gestures: (Gesture['type'] | Gesture)[], now = T0): AppState =>
  gestures.reduce<AppState>((s, g) => reduceGesture(s, typeof g === 'string' ? ({ type: g } as Gesture) : g, now), state);
const textOf = (state: AppState, name: string, now = T0) => {
  const box = buildPage(state, now).boxes.find((b) => b.name === name);
  return box?.type === 'text' ? box.content : undefined;
};
const start = (source: string): AppState =>
  play(initialState([protocolFromSource(source, T0, { id: 'p' })]), [{ type: 'select', index: 0 }, { type: 'select', index: 0 }]);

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
    const marked = builtins.slice(0, 5).flatMap((p) =>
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
    for (const protocol of builtins.slice(0, 5)) {
      for (const step of protocol.steps) {
        const pages = stepPages(step);
        expect(pages, step.text).toHaveLength(1);
        expect(lineCount(pages[0], INNER_W), step.text).toBeLessThanOrEqual(BODY_LINES);
        expect(pages[0], step.text).not.toContain('?');
      }
    }
    expect(stepPages(byId('jove562-day0').steps.find((s) => s.text.startsWith('12.1'))!)[0]).toContain('300 μL BSA/TI stock');
  });

  it('offers new built-ins to an existing library once, and never brings back deleted ones', () => {
    const old = normalize({ ...initialState([protocolFromSource('# Mine\n1. Step', T0, { id: 'mine' })]), builtins: FIRST_RELEASE_BUILTINS });
    const upgraded = withBuiltins(old, builtins);
    expect(upgraded.protocols.map((p) => p.id)).toEqual(['jove562-plan', 'jove562-glass', 'jove562-day0', 'jove562-feeds', 'jove562-cnbm', 'mine']);
    const trimmed = { ...upgraded, protocols: upgraded.protocols.filter((p) => p.id !== 'jove562-feeds') };
    expect(withBuiltins(trimmed, builtins)).toBe(trimmed);
  });

  it('survives being saved and loaded, including a library saved by the first release', () => {
    let s = play(normalize(initialState(builtins)), [{ type: 'select', index: 2 }, { type: 'select', index: 0 }]);
    s = setValue(s, 'jove562-day0', 0, '8');
    const back = decode(encode(s))!;
    expect(back.protocols.map((p) => p.steps.length)).toEqual(s.protocols.map((p) => p.steps.length));
    expect(back.values).toEqual(s.values);
    expect(back.screen).toEqual(s.screen);
    expect(normalize(back).runs['jove562-day0'].stepIndex).toBe(0);

    const v1 = JSON.stringify({ version: 1, protocols: [{ id: 'x-1', title: 'X', source: '# X\n1. Wait 5 min', updatedAt: 1 }], runs: {}, screen: { kind: 'library', page: 0 } });
    const loaded = decode(v1)!;
    expect(loaded.builtins).toEqual(FIRST_RELEASE_BUILTINS);
    expect(loaded.protocols[0].steps[0]).toMatchObject({ body: [], blankCount: 0, timer: { seconds: 300, rounds: 1 } });
    expect(withBuiltins(normalize(loaded), builtins).protocols).toHaveLength(6);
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
    expect(runLog(s.protocols[0], activeRun(s, 'p')!, () => 't')).toContain('Done: 1. Rinse with sterile water [counted 5/5]');
  });

  it('can be reset from the menu', () => {
    let s = play(start('# T\n1. Rinse [x3]\n2. Dry'), ['tap', 'tap', 'double']);
    const reset = screenItems(s).findIndex((i) => i.label === 'Reset count');
    s = play(s, [{ type: 'select', index: reset }, { type: 'select', index: 0 }]);
    expect(textOf(s, 'status')).toBe('□□□ 0/3 · tap after each');
  });
});

describe('stop points', () => {
  const SRC = '# T\n1. STOP: verify the stock is ____ mg/mL\n2. Mix\n3. Finish';

  it('needs two taps and cannot be swiped past', () => {
    let s = start(SRC);
    expect(textOf(s, 'status')).toBe('▲ STOP · tap twice to confirm · 1 blank open');
    s = play(s, ['down']);
    expect(activeRun(s, 'p')!.stepIndex).toBe(0);
    expect(textOf(s, 'status')).toBe('▲ Confirm this STOP before moving on');
    s = play(s, ['tap']);
    expect(textOf(s, 'status')).toBe('▲ STOP · tap again to confirm');
    expect(activeRun(s, 'p')!.done[0]).toBeUndefined();
    s = play(s, ['tap']);
    expect(activeRun(s, 'p')).toMatchObject({ stepIndex: 1, done: { 0: T0 } });
    // Once confirmed it no longer blocks.
    s = play(s, ['up', 'down']);
    expect(activeRun(s, 'p')!.stepIndex).toBe(1);
  });

  it('forgets a first tap if the user moves away', () => {
    let s = play(start(SRC), ['tap', 'double', { type: 'select', index: 0 }]);
    expect(textOf(s, 'status')).toBe('▲ STOP · tap twice to confirm · 1 blank open');
    s = play(s, ['tap']);
    expect(activeRun(s, 'p')!.done[0]).toBeUndefined();
  });

  it('can still be bypassed deliberately through the step list', () => {
    let s = play(start(SRC), ['double', { type: 'select', index: 1 }, { type: 'select', index: 2 }]);
    expect(activeRun(s, 'p')!.stepIndex).toBe(2);
  });
});

describe('fill-in values', () => {
  const SRC = '# T\n11.1  STOP / VERIFY CYSTEINE\nSOP stock ____ mg/mL\nUse ____ uL for ____ mg.\n\n11.2  PAPAIN\nLot ____ U/mL.\n';

  it('shows values on the glasses and records them in the log', () => {
    let s = start(SRC);
    expect(textOf(s, 'body')).toBe('11.1 STOP / VERIFY CYSTEINE\nSOP stock ____ mg/mL\nUse ____ uL for ____ mg.');
    s = setValue(setValue(setValue(s, 'p', 0, '8'), 'p', 1, '100'), 'p', 2, ' 0.8 ');
    expect(filledCount(s, s.protocols[0])).toBe(3);
    expect(textOf(s, 'body')).toBe('11.1 STOP / VERIFY CYSTEINE\nSOP stock 8 mg/mL\nUse 100 uL for 0.8 mg.');
    expect(textOf(s, 'status')).toBe('▲ STOP · tap twice to confirm');
    s = play(s, ['tap', 'tap']);
    expect(textOf(s, 'status')).toBe('▲ 1 value not filled in (phone)');
    const logText = runLog(s.protocols[0], activeRun(s, 'p')!, () => 't');
    expect(logText).toContain('Done: 11.1 STOP / VERIFY CYSTEINE [stop point confirmed; SOP stock 8 mg/mL; Use 100 uL for 0.8 mg.]');
  });

  it('numbers blanks across the protocol and drops values when the blanks change', () => {
    let s = setValue(start(SRC), 'p', 3, '32');
    expect(fillStep(s.protocols[0].steps[1], s.values.p).body).toEqual(['Lot 32 U/mL.']);
    s = saveProtocol(s, protocolFromSource(`${SRC}Extra ____ line\n`, T0 + 1, { id: 'p' }));
    expect(s.values.p).toBeUndefined();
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
    expect(textOf(s, 'status', T0 + 200_000)).toBe('▲ Past the 3 min limit · +1:20 · tap to continue');
    expect(tick(s, T0 + 300_000).state).toBe(s);
    s = play(s, ['tap'], T0 + 205_000);
    const logText = runLog(s.protocols[0], activeRun(s, 'p')!, (t) => String((t - T0) / 1000));
    expect(logText).toContain('180  Past the upper time limit: 1. Let settle for 2-3 min.');
    expect(logText).toContain('205  Done: 1. Let settle for 2-3 min. [3:25 after timer start]');
  });

  it('does not nag about the limit once the step is checked off in time', () => {
    let s = play(start('# T\n1. Let settle for 2-3 min.\n2. Next'), ['tap']);
    s = tick(s, T0 + 120_000).state;
    s = play(s, ['tap'], T0 + 150_000);
    expect(tick(s, T0 + 400_000).finished).toHaveLength(0);
  });
});

describe('long protocols', () => {
  const day0 = builtinProtocols(T0).find((p) => p.builtin === 'jove562-day0')!;
  const open = () => play(normalize(initialState([day0])), [{ type: 'select', index: 0 }, { type: 'select', index: 0 }]);

  it('jumps by section first, then by card', () => {
    let s = play(open(), ['double', { type: 'select', index: 1 }]);
    expect(s.screen.kind).toBe('sections');
    expect(sectionsOf(day0)).toHaveLength(12);
    expect(screenItems(s)[0].label).toBe('▶ 08 Day 0 checks · 0/4');
    expect(screenItems(s)[7].label).toBe('□ 15 Digest 30 min · 0/4');
    s = play(s, [{ type: 'select', index: 7 }]);
    expect(screenItems(s).map((i) => i.label)).toEqual([
      '□ 15.1 FILTER T1', '□ 15.2 DIGEST / 30 MIN', '□ 15.3 DURING DIGESTION', '□ 15.4 LINE UP WASHES',
    ]);
    expect(play(s, ['double']).screen.kind).toBe('sections');
    s = play(s, [{ type: 'select', index: 1 }]);
    expect(textOf(s, 'body')).toBe('15.2 DIGEST / 30 MIN\nMove cortex into enzyme.\nIncubate at 37 °C for 30 min.\nSet timer. Record end time.');
    expect(textOf(s, 'head')).toBe('Neurons · Day 0 isolation · 15 Digest 30 min');
    expect(textOf(s, 'status')).toBe('● Timer 30 min · tap to start');
  });

  it('logs flags and typed notes against the current card', () => {
    let s = play(open(), [{ type: 'menu', id: 3 }], T0 + 5000);
    s = addNote(s, day0.id, '  pH strip read 7.3  ', T0 + 9000);
    const logText = runLog(day0, activeRun(s, day0.id)!, (t) => String((t - T0) / 1000));
    expect(logText).toContain('5  FLAGGED: 08.1 STOP / T1 L-CYSTEINE');
    expect(logText).toContain('9  Note at 08.1 STOP / T1 L-CYSTEINE: pH strip read 7.3');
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

describe('finishing a run', () => {
  it('refuses to finish while one of its timers is still counting', () => {
    let s = start('# T\n1. Incubate for 60 min.\n2. Flood the wells.');
    s = play(s, ['tap', 'tap']); // start the timer, look ahead to the last step
    expect(activeRun(s, 'p')!.stepIndex).toBe(1);
    s = play(s, ['tap'], T0 + 4000); // a stray touch
    expect(activeRun(s, 'p')).toBeDefined();
    expect(s.screen.kind).toBe('step');
    expect(textOf(s, 'status', T0 + 4000)).toBe('▲ A timer is still running · cannot finish yet');
    // The timer still alerts, and after it the run can be finished.
    const result = tick(s, T0 + 3_600_000);
    expect(result.finished).toHaveLength(1);
    s = play(result.state, ['tap'], T0 + 3_600_500);
    expect(s.screen.kind).toBe('finished');
  });

  it('does not let a tap carry the user past a stop point whose timer is running', () => {
    let s = start('# T\n1. STOP: verify the lot, then digest for 30 min\n2. Wash\n3. End');
    s = play(s, ['tap', 'tap']); // confirm the stop: its timer starts instead of the step being checked off
    s = play(s, ['tap', 'tap']);
    expect(activeRun(s, 'p')!.stepIndex).toBe(0);
  });
});
