import { describe, expect, it } from 'vitest';
import {
  activeRun, addEvents, addNote, addQuickTimer, applyAct, countingTimer, discardRun, initialState, liveTimers, localDate, normalize,
  openEvent, reduceGesture, remainingSeconds, runLog, saveProtocol, screenItems, setValue, tick, withBuiltins,
} from '../src/core/app';
import { protocolFromSource } from '../src/core/parse';
import type { AppState, Gesture, Protocol, Run } from '../src/core/types';
import { builtinProtocols } from '../src/data/builtins';
import { buildPage } from '../src/glasses/layout';
import { stepPages } from '../src/glasses/pages';

/**
 * One scenario per finding of the third review (RUN-1 … RUN-15, content-2, content-5):
 * what a run does with timers, edits, values and damaged saves while someone is at the bench.
 */

const T0 = 1_700_000_000_000;
const SEC = 1000;
const MIN = 60_000;

const play = (state: AppState, gestures: (Gesture['type'] | Gesture)[], now = T0): AppState =>
  gestures.reduce<AppState>((s, g) => reduceGesture(s, typeof g === 'string' ? ({ type: g } as Gesture) : g, now), state);
/** A gesture the way the app applies it: the timers are brought up to the moment first. */
const at = (state: AppState, now: number, ...gestures: (Gesture['type'] | Gesture)[]): AppState => play(tick(state, now).state, gestures, now);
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
const stamp = (t: number) => `+${Math.round((t - T0) / 1000)}s`;
const proto = (state: AppState, id: string) => state.protocols.find((p) => p.id === id)!;
/** The record as the phone prints it: it hands over whatever values are typed for the protocol right now. */
const logOf = (state: AppState, id: string, run: Run = state.runs[id]) => runLog(proto(state, id), run, stamp, state.values[id]);
const builtin = (key: string): Protocol => builtinProtocols(T0).find((p) => p.builtin === key)!;
const library = (...protocols: Protocol[]) => normalize(initialState(protocols));
const startRun = (state: AppState, id: string, now = T0) => pick({ ...state, screen: { kind: 'menu', protocolId: id } }, /^▶ Start/, now);
const jumpTo = (state: AppState, index: number, now = T0) => applyAct(state, { t: 'jump', index }, now);
const fill = (state: AppState, id: string, values: string[]) => values.reduce((s, v, i) => setValue(s, id, i, v), state);
const restart = (state: AppState, now: number) =>
  pick(pick(play(state, ['double'], now), 'Restart from step 1', now), 'Yes, restart from step 1', now);
const count = (text: string, part: string) => text.split(part).length - 1;

/** Taps a run through to its end, one second per tap, waiting out every timer. */
function runToEnd(state: AppState, id: string, from = T0): { state: AppState; now: number } {
  let s = state;
  let now = from;
  let guard = 0;
  while (s.screen.kind === 'step' && guard++ < 600) {
    const run = activeRun(s, id)!;
    const timer = run.timers[run.stepIndex];
    if (timer?.status === 'running') now = Math.max(now, timer.endsAt!);
    now += SEC;
    s = at(s, now, 'tap');
  }
  return { state: s, now };
}

const PLAIN = `# Test protocol
1. Prepare buffers.
2. Incubate for 10 min.
3. Wash 3 × 5 min.
4. Mount.
`;
const BLANKS = '# Papain\n1. Thaw papain lot ____ U/mL.\n2. Use ____ µL.\n';
const DAY0_VALUES = ['25', '40', '1', '31.4', '1592', '50000', '80', '0.5'];
const day0 = builtin('jove562-day0');
const DAY0 = day0.id;

describe('RUN-1 a timer waiting between rounds', () => {
  it('does not block finishing the run, and is never called "still running"', () => {
    const cnbm = builtin('jove562-cnbm');
    let s = jumpTo(startRun(library(cnbm), cnbm.id), 8); // 32.2 COAT EACH FOR 1 MIN, 4 × 1 min
    s = at(s, T0, 'tap');
    s = tick(s, T0 + 61 * SEC).state;
    expect(activeRun(s, cnbm.id)!.timers[8]).toMatchObject({ status: 'roundDone', round: 0 });
    expect(countingTimer(activeRun(s, cnbm.id)!)).toBeUndefined();

    s = at(jumpTo(s, 25, T0 + 70 * SEC), T0 + 71 * SEC, 'tap'); // the last card, checked off
    expect(textOf(s, 'status', T0 + 71 * SEC)).toBe('■ Done · tap to finish the run');
    s = at(s, T0 + 72 * SEC, 'tap');
    expect(s.screen.kind).toBe('finished');
    expect(s.runs[cnbm.id].finishedAt).toBe(T0 + 72 * SEC);
    // The record still says the coating was not completed.
    expect(logOf(s, cnbm.id)).toContain('Not checked off:');
    expect(logOf(s, cnbm.id)).toContain('  32.2 COAT EACH FOR 1 MIN');
  });

  it('still blocks while a timer is really counting', () => {
    let s = at(startRun(library(protocolFromSource(PLAIN, T0, { id: 'p' })), 'p'), T0, 'down', 'tap', 'down', 'down', 'tap', 'tap');
    expect(s.screen).toMatchObject({ kind: 'step', blocked: 'timers' });
    expect(textOf(s, 'status')).toBe('▲ step 2 timer still running · cannot finish yet');
    s = at(s, T0 + 11 * MIN, 'tap');
    expect(s.screen.kind).toBe('finished');
  });
});

describe('RUN-2 saving a text that has no steps', () => {
  it('keeps the run in progress and the earlier run records, and they are back when the text is', () => {
    const full = protocolFromSource(PLAIN, T0, { id: 'p' });
    let { state: s, now } = runToEnd(startRun(library(full), 'p'), 'p');
    s = at(startRun(s, 'p', now + MIN), now + MIN, 'tap', 'tap'); // second run: step 1 done, 10 min timer counting
    const run = s.runs.p;
    const history = s.history.p;
    expect(history).toHaveLength(1);
    expect(run.timers[1].status).toBe('running');

    const emptied = saveProtocol(s, protocolFromSource('# Test protocol\n', now + 2 * MIN, { id: 'p' }));
    expect(proto(emptied, 'p').steps).toHaveLength(0);
    expect(emptied.runs.p).toEqual(run);
    expect(emptied.history.p).toEqual(history);
    // Nothing on the glasses can touch a run whose steps are gone, and nothing breaks on the way.
    expect(activeRun(emptied, 'p')).toBeUndefined();
    expect(() => buildPage(emptied, now + 2 * MIN)).not.toThrow();
    expect(() => buildPage({ ...emptied, screen: { kind: 'home' } }, now + 2 * MIN)).not.toThrow();
    expect(() => buildPage(applyAct(emptied, { t: 'timers' }, now + 2 * MIN), now + 2 * MIN)).not.toThrow();
    expect(applyAct({ ...emptied, screen: { kind: 'home' } }, { t: 'open', id: 'p' }, now + 2 * MIN).screen).toEqual({ kind: 'menu', protocolId: 'p' });
    expect(tick(emptied, now + 3 * MIN).state).toBe(emptied);
    // Reloading the save in that state loses nothing either.
    expect(normalize(JSON.parse(JSON.stringify(emptied)) as AppState).runs.p).toEqual(run);

    const restored = saveProtocol(emptied, protocolFromSource(PLAIN, now + 4 * MIN, { id: 'p' }));
    expect(activeRun(restored, 'p')).toMatchObject({ stepIndex: 1, done: run.done, timers: run.timers });
    expect(restored.history.p).toHaveLength(1);
    expect(logOf(restored, 'p', restored.history.p[0])).toBe(logOf(s, 'p', history[0]));
  });
});

describe('RUN-3 values typed for the next run', () => {
  const blanks = () => startRun(library(protocolFromSource(BLANKS, T0, { id: 'p' })), 'p');

  it('do not appear in the record of the run that finished before them', () => {
    let { state: s, now } = runToEnd(blanks(), 'p');
    expect(s.screen.kind).toBe('finished');
    const record = logOf(s, 'p');
    expect(record).toContain('Values:\n  Thaw papain lot ____ U/mL.\n  Use ____ µL.');

    s = fill(s, 'p', ['31.4', '1592']); // a week later, for the next prep
    expect(logOf(s, 'p')).toBe(record);
    // A note added afterwards names its step as the run saw it, too.
    const noted = addNote(s, 'p', 'pellet looked small', now + MIN);
    expect(logOf(noted, 'p')).toContain('Note at 2. Use ____ µL.: pellet looked small');

    s = startRun(s, 'p', now + 2 * MIN);
    expect(s.history.p[0].values?.some((v) => v.trim())).toBeFalsy();
    expect(logOf(s, 'p', s.history.p[0])).toBe(record);
    // The run in progress is the one that reads the live values.
    expect(logOf(s, 'p')).toContain('Values:\n  Thaw papain lot 31.4 U/mL.\n  Use 1592 µL.');
    expect(s.values.p).toEqual(['31.4', '1592']);
  });
});

describe('RUN-4 a finished or archived run carries its own record', () => {
  const finishedDay0 = () => runToEnd(startRun(fill(library(day0), DAY0, DAY0_VALUES), DAY0), DAY0);
  const withCardOnTop = (source: string) => source.replace('08.1  STOP / T1 L-CYSTEINE', '08.0  ROOM CHECK\nHood ____ on.\n\n08.1  STOP / T1 L-CYSTEINE');

  it('is not rewritten when a card is inserted into the protocol text afterwards', () => {
    const { state: done, now } = finishedDay0();
    const record = logOf(done, DAY0);
    expect(record).toContain('45/45 steps checked off');
    expect(record).toContain('  Lot 31.4 U/mL. Use 1592 µL.');
    expect(record).not.toContain('Not checked off');

    const edited = saveProtocol(done, protocolFromSource(withCardOnTop(day0.source), now + MIN, { id: DAY0 }));
    expect(proto(edited, DAY0).steps).toHaveLength(46);
    expect(logOf(edited, DAY0)).toBe(record);

    const again = startRun(edited, DAY0, now + 2 * MIN);
    expect(logOf(again, DAY0, again.history[DAY0][0])).toBe(record);
    // And once more, edited while it sits in the history.
    const back = saveProtocol(again, protocolFromSource(day0.source, now + 3 * MIN, { id: DAY0 }));
    expect(logOf(back, DAY0, back.history[DAY0][0])).toBe(record);
  });

  it('is not rewritten by values typed later or by an edit when the run was restarted half way', () => {
    let s = startRun(fill(library(day0), DAY0, DAY0_VALUES), DAY0);
    s = at(s, T0 + SEC, 'tap', 'tap', 'tap'); // 08.1 confirmed and checked off, 08.2 checked off
    s = restart(s, T0 + MIN);
    const archived = s.history[DAY0][0];
    expect(archived.values).toEqual(DAY0_VALUES);
    const record = logOf(s, DAY0, archived);
    expect(record).toContain('  Lot 31.4 U/mL. Use 1592 µL.');

    s = fill(s, DAY0, ['1', '2', '3', '4', '5', '6', '7', '8']);
    // The edit also renames the protocol: the record keeps the name it ran under.
    const renamed = withCardOnTop(day0.source).replace(`# ${day0.title}`, `# ${day0.title} (2027)`);
    s = saveProtocol(s, protocolFromSource(renamed, T0 + 2 * MIN, { id: DAY0 }));
    expect(proto(s, DAY0).title).toBe(`${day0.title} (2027)`);
    expect(logOf(s, DAY0, s.history[DAY0][0])).toBe(record);
  });

  it('keeps a record saved by an earlier build as it was when a built-in text is corrected', () => {
    // As an earlier build could have shipped it: without card 08.2.
    const older = day0.source.replace(/08\.2 {2}CHECK 15 mm PLAN\n[\s\S]*?\n\n/, '');
    const shippedThen = protocolFromSource(older, 1, { id: DAY0, builtin: 'jove562-day0' });
    expect(shippedThen.steps).toHaveLength(44);
    const start = normalize({ ...initialState([shippedThen]), builtins: builtinProtocols(T0).map((p) => p.builtin!) });
    const { state: done } = runToEnd(startRun(start, DAY0), DAY0);
    // That build stored neither a summary nor, with nothing filled in, the values.
    const { summary: _summary, values: _values, ...bare } = done.runs[DAY0] as Run & { summary?: unknown };
    const saved = normalize(JSON.parse(JSON.stringify({ ...done, runs: {}, history: { [DAY0]: [bare] }, screen: { kind: 'home' } })) as AppState);
    expect(logOf(saved, DAY0, saved.history[DAY0][0])).toContain('44/44 steps checked off');

    const upgraded = withBuiltins(saved, builtinProtocols(T0));
    expect(proto(upgraded, DAY0).steps).toHaveLength(45);
    const record = logOf(upgraded, DAY0, upgraded.history[DAY0][0]);
    expect(record).toContain('44/44 steps checked off');
    expect(record).not.toContain('Not checked off');
  });
});

describe('RUN-5 restarting or discarding a run', () => {
  const filled = () => startRun(fill(library(day0), DAY0, DAY0_VALUES), DAY0);

  it('"Restart from step 1" opens the blanks again; the archived run keeps its values', () => {
    let s = at(filled(), T0 + SEC, 'tap', 'tap');
    s = restart(s, T0 + 7 * 24 * 60 * MIN);
    expect(s.values[DAY0]).toBeUndefined();
    expect(s.history[DAY0][0].values).toEqual(DAY0_VALUES);
    const card112 = jumpTo(s, 12, T0 + 7 * 24 * 60 * MIN);
    expect(textOf(card112, 'body')).toContain('Lot ____ U/mL. Use ____ ');
    expect(textOf(jumpTo(s, 11, T0 + 7 * 24 * 60 * MIN), 'status')).toBe('▲ STOP · tap to confirm · 3 blanks open');
  });

  it('"Discard this run" opens the blanks again, but leaves values typed after a finished run alone', () => {
    const discarded = discardRun(at(filled(), T0 + SEC, 'tap', 'tap'), DAY0);
    expect(discarded.values[DAY0]).toBeUndefined();
    expect(labels({ ...discarded, screen: { kind: 'menu', protocolId: DAY0 } })[0]).toBe('▲ 8 values to fill in (phone)');

    const small = startRun(library(protocolFromSource(BLANKS, T0, { id: 'p' })), 'p');
    const next = fill(runToEnd(small, 'p').state, 'p', ['31.4', '1592']); // typed for the next prep
    expect(discardRun(next, 'p').values.p).toEqual(['31.4', '1592']);
  });
});

describe('RUN-6 an edit under a running timer or a check-off', () => {
  /** 15.1 checked off, the 30 min digest of 15.2 counting for 10 min. */
  const digesting = () => {
    let s = at(jumpTo(startRun(library(day0), DAY0), 27), T0, 'tap', 'tap');
    expect(activeRun(s, DAY0)).toMatchObject({ stepIndex: 28, done: { 27: T0 }, timers: { 28: { status: 'running', endsAt: T0 + 30 * MIN } } });
    s = tick(s, T0 + 10 * MIN).state;
    return s;
  };
  const edit = (state: AppState, from: string, to: string, now: number) => {
    const source = proto(state, DAY0).source;
    expect(source).toContain(from);
    return saveProtocol(state, protocolFromSource(source.replace(from, to), now, { id: DAY0 }));
  };

  it('a small wording fix keeps the timer counting and the step checked off', () => {
    let s = edit(digesting(), 'Move cortex into enzyme.', 'Move cortex into enzyme. Swirl once.', T0 + 10 * MIN);
    expect(activeRun(s, DAY0)!.timers[28]).toMatchObject({ status: 'running', endsAt: T0 + 30 * MIN });
    expect(textOf(s, 'status', T0 + 10 * MIN)).toContain('▶ 20:00 left');
    s = edit(s, 'Fit a 0.2 µm syringe filter.', 'Fit a 0.2 µm syringe filter (gently).', T0 + 11 * MIN);
    expect(activeRun(s, DAY0)!.done).toEqual({ 27: T0 });
    expect(logOf(s, DAY0)).not.toContain('dropped');
  });

  it('a timer whose step got a different length is dropped, and the record says so', () => {
    const s = edit(digesting(), '15.2  DIGEST / 30 MIN [30m]', '15.2  DIGEST / 20 MIN [20m]', T0 + 10 * MIN);
    expect(activeRun(s, DAY0)!.timers).toEqual({});
    expect(activeRun(s, DAY0)!.done).toEqual({ 27: T0 });
    expect(logOf(s, DAY0)).toContain('+600s  Protocol edited, timer dropped: 15.2 DIGEST / 30 MIN');
  });

  it('a step that was removed or replaced takes its check-off and timer with it, and the record says so', () => {
    const removed = edit(digesting(), '15.2  DIGEST / 30 MIN [30m]\nMove cortex into enzyme.\nIncubate at 37 °C for 30 min.\nSet timer. Record end time.\n\n', '', T0 + 10 * MIN);
    expect(activeRun(removed, DAY0)!.timers).toEqual({});
    expect(logOf(removed, DAY0)).toContain('+600s  Protocol edited, timer dropped: 15.2 DIGEST / 30 MIN');

    // A different card in the place of a checked-off one is not a reworded one: it has not been done.
    const replaced = edit(
      digesting(),
      '15.1  FILTER T1\nOnly use clear enzyme.\nFit a 0.2 µm syringe filter.\nFilter into the sterile\n35 mm enzyme dish.\n',
      '15.1  WEIGH TISSUE\nTare the dish.\nRecord the wet weight.\n',
      T0 + 10 * MIN,
    );
    expect(activeRun(replaced, DAY0)!.done).toEqual({});
    expect(activeRun(replaced, DAY0)!.timers[28]).toMatchObject({ status: 'running' });
    expect(logOf(replaced, DAY0)).toContain('+600s  Protocol edited, check-off dropped: 15.1 FILTER T1');
  });
});

describe('RUN-7 a timed step the wearer has moved on from', () => {
  it('is checked off when its timer ends, so no false "past time limit" follows', () => {
    let s = at(jumpTo(startRun(library(day0), DAY0), 32), T0, 'tap'); // 16.2 T2, 2–3 min
    s = at(s, T0 + 115 * SEC, 'tap', 'tap'); // while it counts a tap does nothing
    expect(activeRun(s, DAY0)).toMatchObject({ stepIndex: 32, done: {} });
    s = at(s, T0 + 116 * SEC, 'down', 'tap'); // tissue goes on to T3: its timer starts
    expect(activeRun(s, DAY0)!.timers[32].status).toBe('running'); // parallel timers stay

    const end = tick(s, T0 + 121 * SEC);
    expect(end.finished.map((ref) => ref.stepIndex)).toEqual([32]); // the alert at the minimum still sounds
    s = end.state;
    expect(activeRun(s, DAY0)!.done[32]).toBe(T0 + 120 * SEC);
    // Until it has been seen, the glasses keep saying that it ended.
    expect(liveTimers(s).filter((ref) => ref.timer.status !== 'running').map((ref) => ref.stepIndex)).toEqual([32]);

    expect(tick(s, T0 + 181 * SEC).finished).toEqual([]);
    expect(tick(s, T0 + 200 * SEC).state).toBe(s);
    s = at(s, T0 + 240 * SEC, 'tap'); // T3 checked off: the earlier line goes away
    expect(liveTimers(s)).toEqual([]);
    const record = logOf(s, DAY0);
    expect(record).toContain('+120s  Done: 16.2 T2 / HIGH 1 OF 2 [2:00 after timer start, checked off by moving on]');
    expect(record).not.toContain('Past the upper time limit');
  });

  it('does not bring back the timer of a step that a later tap checked off, as earlier versions saved it', () => {
    let s = at(startRun(library(protocolFromSource(PLAIN, T0, { id: 'p' })), 'p'), T0, 'down', 'tap', 'down'); // 10 min on step 2, looking at 3
    s = at(s, T0 + 11 * MIN, 'tap'); // washes started after it ended: step 2 is checked off by that tap
    const run = activeRun(s, 'p')!;
    expect(run.done[1]).toBe(T0 + 11 * MIN);
    const older: AppState = { ...s, runs: { p: { ...run, timers: { ...run.timers, 1: { ...run.timers[1], acked: false } } } } };
    expect(liveTimers(normalize(older)).map((ref) => ref.stepIndex)).toEqual([2]);
  });

  it('stays open when the wearer only looked ahead', () => {
    let s = at(jumpTo(startRun(library(day0), DAY0), 32), T0, 'tap', 'down', 'down');
    s = tick(s, T0 + 121 * SEC).state;
    expect(activeRun(s, DAY0)!.done).toEqual({});
    expect(tick(s, T0 + 181 * SEC).finished.map((ref) => ref.timer.over)).toEqual([true]);
  });
});

describe('RUN-8 undoing the check-off of a range-timed step', () => {
  it('does not log or announce a limit that passed while the step was checked off', () => {
    let s = at(jumpTo(startRun(library(day0), DAY0), 32), T0, 'tap');
    s = at(s, T0 + 150 * SEC, 'tap'); // checked off at 2:30, inside 2–3 min
    expect(activeRun(s, DAY0)!.done[32]).toBe(T0 + 150 * SEC);
    s = pick(play(tick(s, T0 + 750 * SEC).state, ['double'], T0 + 750 * SEC), 'Undo last check-off', T0 + 750 * SEC);
    expect(activeRun(s, DAY0)).toMatchObject({ stepIndex: 32, done: {} });
    expect(tick(s, T0 + 751 * SEC).finished).toEqual([]);
    const record = logOf(tick(s, T0 + 751 * SEC).state, DAY0);
    expect(record).not.toContain('Past the upper time limit');
    expect(record).toContain('+750s  Undone (check-off taken back): 16.2 T2 / HIGH 1 OF 2');
    // The card itself is honest about how long it has been.
    expect(textOf(s, 'status', T0 + 751 * SEC)).toContain('3 min limit passed');
  });
});

describe('RUN-9 "+1 min" on a range timer past its limit', () => {
  it('leaves one limit entry in the record', () => {
    let s = at(jumpTo(startRun(library(day0), DAY0), 32), T0, 'tap');
    s = tick(tick(s, T0 + 121 * SEC).state, T0 + 181 * SEC).state;
    s = at(s, T0 + 240 * SEC, { type: 'menu', id: 1 }); // Add 1 min to timer
    expect(activeRun(s, DAY0)!.timers[32]).toMatchObject({ status: 'running', endsAt: T0 + 300 * SEC });
    s = at(s, T0 + 301 * SEC);
    s = at(s, T0 + 302 * SEC, 'tap');
    expect(activeRun(s, DAY0)!.done[32]).toBe(T0 + 302 * SEC);
    const record = logOf(s, DAY0);
    expect(count(record, 'Past the upper time limit')).toBe(1);
    expect(record).toContain('+240s  Timer +1 min: 16.2 T2 / HIGH 1 OF 2');
  });
});

describe('RUN-10 a range timer that passed minimum and limit while the page slept', () => {
  it('gets both entries when the page wakes, in one pass', () => {
    let s = at(jumpTo(startRun(library(day0), DAY0), 32), T0, 'tap');
    const woke = tick(s, T0 + 240 * SEC);
    expect(woke.finished).toHaveLength(1);
    expect(woke.finished[0].timer.over).toBe(true);
    expect(textOf(woke.state, 'status', T0 + 240 * SEC)).toContain('3 min limit passed · +1:00');
    s = play(woke.state, ['tap'], T0 + 240 * SEC);
    const record = logOf(s, DAY0);
    expect(record).toContain('+120s  Timer finished (minimum reached): 16.2 T2 / HIGH 1 OF 2');
    expect(record).toContain('+180s  Past the upper time limit: 16.2 T2 / HIGH 1 OF 2');
    expect(record).toContain('+240s  Done: 16.2 T2 / HIGH 1 OF 2 [4:00 after timer start]');
  });
});

describe('RUN-11 and content-5 a step that takes several glasses pages', () => {
  const PFA = `# Fix
1. Add 4% PFA to every well and incubate for 10 min at room temperature on the orbital shaker, covered with foil, then continue.
   ! PFA is toxic: fume hood only, collect all waste in the labelled PFA container, never down the sink.
   ! Do not exceed 15 min or the epitope is lost and the experiment has to be repeated from the start.
2. Wash with PBS.
3. Mount.
`;
  const STOP = `# T1
1. STOP: resolve L-cysteine before completing tube 1. Confirm the amount with a validated lab SOP or the authors before making the enzyme mixture.
   ! The paper does not resolve which neuronal formulation is intended. Neuronal enzyme recipe on p 3: 0.8 mg in 100 µL, 8 mg/mL implied. Separate cysteine stock on p 4: 0.6 mg in 200 µL, 3 mg/mL implied.
   ! A 100-µL aliquot of the page 4 stock contains only 0.3 mg, not 0.8 mg.
   > Record the confirmed cysteine stock, addition and total cysteine, with the reference or approver. Hold T1 if unconfirmed.
2. Combine.
`;

  it('starts the timer only from the last page, so every warning has been on screen', () => {
    let s = startRun(library(protocolFromSource(PFA, T0, { id: 'p' })), 'p');
    const pages = stepPages(proto(s, 'p').steps[0]).length;
    expect(pages).toBeGreaterThan(1);
    for (let page = 1; page < pages; page++) {
      s = at(s, T0 + page * SEC, 'tap');
      expect(s.screen).toMatchObject({ kind: 'step', page });
      expect(activeRun(s, 'p')!.timers).toEqual({});
    }
    expect(textOf(s, 'body')).toContain('Do not exceed 15 min');
    s = at(s, T0 + 10 * SEC, 'tap');
    expect(activeRun(s, 'p')!.timers[0]).toMatchObject({ status: 'running', startedAt: T0 + 10 * SEC });
  });

  it('arms and confirms a stop point only on its last page', () => {
    let s = startRun(library(protocolFromSource(STOP, T0, { id: 'p' })), 'p');
    const pages = stepPages(proto(s, 'p').steps[0]).length;
    expect(pages).toBeGreaterThan(1);
    for (let page = 1; page < pages; page++) {
      s = at(s, T0 + page * SEC, 'tap');
      expect(s.screen).toMatchObject({ kind: 'step', page });
      expect(s.screen).not.toHaveProperty('armedAt');
      expect(activeRun(s, 'p')!.held).toEqual({});
    }
    expect(textOf(s, 'body')).toContain('Hold T1 if unconfirmed.');
    s = at(s, T0 + 10 * SEC, 'tap');
    expect(s.screen).toMatchObject({ kind: 'step', page: pages - 1, armedAt: T0 + 10 * SEC });
    expect(activeRun(s, 'p')!.held).toEqual({});
    s = at(s, T0 + 11 * SEC, 'tap');
    expect(activeRun(s, 'p')).toMatchObject({ stepIndex: 1, held: { 0: T0 + 11 * SEC }, done: { 0: T0 + 11 * SEC } });
  });
});

describe('RUN-12 "+1 min" while looking at a checked-off step that had a timer', () => {
  it('goes to the timer that is running', () => {
    let s = at(jumpTo(startRun(library(day0), DAY0), 31), T0, 'tap'); // 16.1, 1 min
    s = at(s, T0 + 61 * SEC, 'tap'); // checked off, on to 16.2
    s = at(s, T0 + 62 * SEC, 'tap'); // T2 counting
    s = at(s, T0 + 67 * SEC, 'up'); // back on 16.1
    expect(activeRun(s, DAY0)!.stepIndex).toBe(31);
    expect(labels(play(s, ['double'], T0 + 67 * SEC), T0 + 67 * SEC)).toContain('Timer +1 min (16.2)');
    s = at(s, T0 + 67 * SEC, { type: 'menu', id: 1 });
    expect(activeRun(s, DAY0)!.timers[32]).toMatchObject({ status: 'running', endsAt: T0 + 62 * SEC + 3 * MIN });
  });
});

describe('RUN-14 a saved session with one damaged field', () => {
  const today = localDate(T0);
  /** Two earlier runs, a third in progress with two timers, two free timers, two calendar entries. */
  const midRun = (): AppState => {
    let { state: s, now } = runToEnd(startRun(library(protocolFromSource(PLAIN, T0, { id: 'p' })), 'p'), 'p');
    ({ state: s, now } = runToEnd(startRun(s, 'p', now + MIN), 'p', now + MIN));
    s = at(startRun(s, 'p', now + MIN), now + MIN, 'tap', 'tap', 'down', 'tap'); // 1 done, timers on 2 and 3
    s = addQuickTimer(addQuickTimer(s, 'Ice', 300, now + MIN), 'Spin', 600, now + MIN);
    s = addEvents(s, [{ id: 'a', date: today, title: 'Feed cells', protocolId: 'p' }, { id: 'b', date: today, title: 'Order primers' }]);
    return s;
  };
  // Built once: free timers get a fresh id every time one is started.
  const SAVED = JSON.stringify(midRun());
  const NOW = T0 + 3 * 60 * MIN;
  /** Loads the damaged save and uses it the way a session would: every screen, a tick, a tap, the records. */
  const use = (damage: (state: any) => void): AppState => {
    const saved = JSON.parse(SAVED) as AppState;
    damage(saved);
    const s = normalize(saved);
    for (const screen of [s.screen, { kind: 'home' }, { kind: 'timers', page: 0 }, { kind: 'today', page: 0 }, { kind: 'menu', protocolId: 'p' }] as AppState['screen'][]) {
      buildPage({ ...s, screen }, NOW);
    }
    let live = tick(s, NOW).state;
    live = play(applyAct(live, { t: 'open', id: 'p' }, NOW), ['tap'], NOW);
    buildPage(live, NOW);
    for (const run of [live.runs.p, ...(live.history.p ?? [])]) runLog(proto(live, 'p'), run, stamp);
    return s;
  };
  const healthy = normalize(JSON.parse(SAVED) as AppState);

  it('starts from a save that is whole', () => {
    expect(use(() => undefined)).toEqual(healthy);
    expect(healthy.history.p).toHaveLength(2);
    expect(Object.keys(healthy.runs.p.timers)).toEqual(['1', '2']);
  });

  it.each(['x', ''])('falls back to the home screen for the unknown screen kind "%s"', (kind) => {
    const s = use((state) => { state.screen = { kind, protocolId: 'p' }; });
    expect(s.screen).toEqual({ kind: 'home' });
    expect(s.runs.p).toEqual(healthy.runs.p);
  });

  it.each([2.5, 'x', {}, null])('puts a run whose step index is %j back on a real step', (stepIndex) => {
    const s = use((state) => { state.runs.p.stepIndex = stepIndex; });
    expect(Number.isInteger(s.runs.p.stepIndex)).toBe(true);
    expect(s.runs.p.stepIndex).toBeGreaterThanOrEqual(0);
    expect(s.runs.p.stepIndex).toBeLessThan(4);
    expect(s.runs.p).toEqual({ ...healthy.runs.p, stepIndex: s.runs.p.stepIndex });
  });

  it('drops an empty calendar entry and keeps the others', () => {
    const s = use((state) => { state.events[0] = null; });
    expect(s.events).toEqual([healthy.events[1]]);
  });

  it('drops an empty free timer and keeps the others', () => {
    const s = use((state) => { state.quickTimers[0] = null; });
    expect(s.quickTimers).toEqual([healthy.quickTimers[1]]);
  });

  it('drops an empty earlier run and keeps the others', () => {
    const s = use((state) => { state.history.p[0] = null; });
    expect(s.history.p).toEqual([healthy.history.p[1]]);
    expect(s.runs.p).toEqual(healthy.runs.p);
  });

  it('drops an empty entry in the record of a run and keeps the rest', () => {
    const s = use((state) => { state.runs.p.events[1] = null; });
    expect(s.runs.p.events).toEqual(healthy.runs.p.events.filter((_e, i) => i !== 1));
    expect(s.runs.p.done).toEqual(healthy.runs.p.done);
  });

  it('drops an empty timer and keeps the other', () => {
    const s = use((state) => { state.runs.p.timers[1] = null; });
    expect(s.runs.p.timers).toEqual({ 2: healthy.runs.p.timers[2] });
  });

  it('drops a counting timer that has no end time, so the step can be timed again', () => {
    const s = use((state) => { state.runs.p.timers[2] = { status: 'running' }; });
    expect(s.runs.p.timers).toEqual({ 1: healthy.runs.p.timers[1] });
    const onStep = applyAct({ ...s, screen: { kind: 'step', protocolId: 'p', page: 0 } }, { t: 'jump', index: 2 }, NOW);
    expect(textOf(onStep, 'status', NOW)).toBe('● Timer 3 × 5 min · tap to start');
  });
});

describe('RUN-15 the phone clock set back during a run', () => {
  it('never shows more time left than the timer is long', () => {
    const s = at(jumpTo(startRun(library(day0), DAY0), 28), T0, 'tap'); // 15.2, 30 min
    const timer = activeRun(s, DAY0)!.timers[28];
    expect(remainingSeconds(timer, T0 - 60 * MIN)).toBe(30 * 60);
    expect(textOf(s, 'status', T0 - 60 * MIN)).toContain('▶ 30:00 left');
    expect(remainingSeconds(timer, T0 + 10 * MIN)).toBe(20 * 60);
  });

  it('keeps the record in the order things happened', () => {
    let s = at(jumpTo(startRun(library(day0), DAY0), 32), T0, 'tap');
    s = tick(s, T0 + 200 * SEC).state; // minimum and limit passed
    s = at(s, T0 - 100 * SEC, 'tap'); // clock now five minutes behind
    const kinds = activeRun(s, DAY0)!.events.map((e) => e.kind);
    expect(kinds.slice(-4)).toEqual(['timer-start', 'timer-end', 'timer-over', 'step-done']);
    const record = logOf(s, DAY0);
    expect(record.indexOf('Timer started (2–3 min): 16.2')).toBeLessThan(record.indexOf('Done: 16.2'));
  });
});

describe('content-2 opening a calendar entry that names a step', () => {
  const feeds = builtin('jove562-feeds');
  const today = localDate(T0);
  const planned = () => addEvents(library(feeds), [
    { id: 'later', date: today, title: 'Feed: replace 0.5 mL per well', protocolId: feeds.id, stepIndex: 3 },
    { id: 'day1', date: today, title: 'Day 1 feed', protocolId: feeds.id },
    { id: 'whole', date: today, title: 'Feeding', protocolId: feeds.id, stepIndex: 0 },
    { id: 'stale', date: today, title: 'Feed', protocolId: feeds.id, stepIndex: 40 },
  ]);

  it('asks to start at that step when no run is in progress', () => {
    let s = pick(pick(pick(planned(), /^Today/), '□ Feed: replace 0.5 mL per well'), `▶ Open ${feeds.title}`);
    expect(s.screen).toEqual({ kind: 'confirmStart', protocolId: feeds.id, index: 3 });
    expect(labels(s)).toEqual(['◀ Back to the list', '▶ Start here: 21.1 EVERY 2-3 DAYS']);
    s = pick(s, /^▶ Start here/, T0 + SEC);
    expect(activeRun(s, feeds.id)).toMatchObject({ stepIndex: 3, startedAt: T0 + SEC });
    expect(textOf(s, 'body', T0 + SEC)).toContain('21.1 EVERY 2-3 DAYS');
  });

  it('opens the run when one is in progress, and the menu when the entry names no step to start at', () => {
    const running = at(startRun(planned(), feeds.id), T0, 'tap');
    const opened = openEvent({ ...running, screen: { kind: 'home' } }, 'later', T0 + SEC);
    expect(opened.screen).toMatchObject({ kind: 'step', protocolId: feeds.id });
    expect(activeRun(opened, feeds.id)!.stepIndex).toBe(1);

    const menu = { kind: 'menu', protocolId: feeds.id };
    expect(openEvent(planned(), 'later', T0).screen).toEqual({ kind: 'confirmStart', protocolId: feeds.id, index: 3 });
    expect(openEvent(planned(), 'day1', T0).screen).toEqual(menu);
    expect(openEvent(planned(), 'whole', T0).screen).toEqual(menu); // step 1 is a plain start: the menu shows scale and open values
    expect(openEvent(planned(), 'stale', T0).screen).toEqual(menu);
    const before = planned();
    expect(openEvent(before, 'nope', T0)).toBe(before);
  });
});
