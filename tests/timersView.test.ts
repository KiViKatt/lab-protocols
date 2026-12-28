import { describe, expect, it } from 'vitest';
import { addQuickTimer, applyAct, initialState, normalize, reduceGesture, saveProtocol, setValue, tick } from '../src/core/app';
import { protocolFromSource } from '../src/core/parse';
import type { AppState } from '../src/core/types';
import {
  clearableCount, clockText, durationPreview, MAX_TIMER_SECONDS, overtimeText, parseCustomDuration, progressOf, summaryText, timerRows,
} from '../src/phone/views/timers';

/** 15 Jan 2026, 14:00:00 local time: the tests read times of day, so they are built in local time. */
const T0 = new Date(2026, 0, 15, 14, 0, 0).getTime();
const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;

const SRC = `# Staining
## Day 1
1. Prepare buffers.
2. Incubate for 10 min.
3. Wash 3 × 5 min in PBS.
4. Let the tissue settle for 2-3 min.
5. Add ____ μL of antibody and incubate for 1 h.
`;

function fresh(): AppState {
  return normalize(initialState([protocolFromSource(SRC, T0, { id: 'p1' })]));
}

/** Starts a run of p1 at `at`. */
function started(at: number): AppState {
  let s = applyAct(fresh(), { t: 'open', id: 'p1' }, at);
  s = applyAct(s, { t: 'start' }, at);
  expect(s.screen.kind).toBe('step');
  return s;
}

/** Jumps to a step and taps: starts that step's timer. */
function startStepTimer(state: AppState, index: number, at: number): AppState {
  return reduceGesture(applyAct(state, { t: 'jump', index }, at), { type: 'tap' }, at);
}

/** Runs the app's tick up to `now` (twice: a range timer reaches its minimum, then its limit). */
function ticked(state: AppState, now: number): AppState {
  return tick(tick(state, now).state, now).state;
}

const seconds = (input: string) => {
  const parsed = parseCustomDuration(input);
  return parsed.kind === 'ok' ? parsed.seconds : parsed.kind;
};

describe('parseCustomDuration', () => {
  it('reads a plain number as minutes', () => {
    expect(seconds('5')).toBe(300);
    expect(seconds(' 45 ')).toBe(2700);
    expect(seconds('1.5')).toBe(90);
    expect(seconds('2,5')).toBe(150);
    expect(seconds('.5')).toBe(30);
    expect(seconds('90')).toBe(5400);
  });

  it('reads everything the protocol tags understand', () => {
    expect(seconds('10m')).toBe(600);
    expect(seconds('1h30m')).toBe(5400);
    expect(seconds('90s')).toBe(90);
    expect(seconds('90 s')).toBe(90);
    expect(seconds('10:00')).toBe(600);
    expect(seconds('1:30:00')).toBe(5400);
    expect(seconds('0:45')).toBe(45);
    expect(seconds('1 h 30 min')).toBe(5400);
    expect(seconds('2 min 30 sec')).toBe(150);
    expect(seconds('1.5h')).toBe(5400);
    expect(seconds('10M')).toBe(600);
    expect(seconds('45 Min')).toBe(2700);
  });

  it('reads minutes written straight after the hours', () => {
    expect(seconds('1h30')).toBe(5400);
    expect(seconds('2 h 05')).toBe(7500);
  });

  it('reads seconds written straight after the minutes', () => {
    expect(seconds('5m30')).toBe(330);
    expect(seconds('1 min 05')).toBe(65);
    expect(seconds('1M30')).toBe(90);
    // Three digits after the letter are not a smaller unit.
    expect(seconds('5m300')).toBe('error');
  });

  it('says nothing about an empty field', () => {
    expect(parseCustomDuration('')).toEqual({ kind: 'empty' });
    expect(parseCustomDuration('   ')).toEqual({ kind: 'empty' });
  });

  it('rejects what is not a duration, with a message that says what to type', () => {
    for (const bad of ['abc', '10 x', '-5', '5 5', '10:5', '1:2:3', 'm', '10mm', '1e3', '10m!']) {
      const parsed = parseCustomDuration(bad);
      expect(parsed.kind, bad).toBe('error');
      if (parsed.kind === 'error') expect(parsed.message, bad).toMatch(/10m/);
    }
  });

  it('explains the specific slips', () => {
    expect(parseCustomDuration('0')).toEqual({ kind: 'error', message: 'A timer needs at least 1 second.' });
    expect(parseCustomDuration('0m')).toEqual({ kind: 'error', message: 'A timer needs at least 1 second.' });
    expect(parseCustomDuration('0:00')).toEqual({ kind: 'error', message: 'A timer needs at least 1 second.' });
    expect(parseCustomDuration('0h0m')).toEqual({ kind: 'error', message: 'A timer needs at least 1 second.' });
    expect(parseCustomDuration('10:75')).toMatchObject({ kind: 'error', message: expect.stringContaining('59') });
    expect(parseCustomDuration('1:75:00')).toMatchObject({ kind: 'error', message: expect.stringContaining('59') });
    expect(parseCustomDuration('1,500')).toMatchObject({ kind: 'error', message: expect.stringContaining('1.5') });
    expect(parseCustomDuration('100h')).toEqual({ kind: 'error', message: 'The longest timer is 99 h.' });
    expect(parseCustomDuration('6000')).toEqual({ kind: 'error', message: 'The longest timer is 99 h.' });
    expect(parseCustomDuration('99999999999999999999999')).toMatchObject({ kind: 'error' });
  });

  it('accepts the longest and the shortest timer', () => {
    expect(seconds('99h')).toBe(MAX_TIMER_SECONDS);
    expect(seconds('1s')).toBe(1);
    expect(seconds('0.01')).toBe(1);
  });

  it('only ever gives whole, positive seconds', () => {
    for (const input of ['0.001', '0.5s', '1.25', '0.3 min', '7', '1h1m1s']) {
      const parsed = parseCustomDuration(input);
      if (parsed.kind === 'ok') {
        expect(Number.isInteger(parsed.seconds), input).toBe(true);
        expect(parsed.seconds, input).toBeGreaterThanOrEqual(1);
      } else expect(parsed.kind, input).toBe('error');
    }
  });
});

describe('overtimeText', () => {
  it('counts up as a clock, rounding up like the countdown', () => {
    expect(overtimeText(0)).toBe('+0:00');
    expect(overtimeText(41.2)).toBe('+0:42');
    expect(overtimeText(3900)).toBe('+1:05:00');
    expect(overtimeText(100 * 3600 - 1)).toBe('+99:59:59');
  });

  it('switches to days once a timer has been forgotten for more than 99 hours', () => {
    expect(overtimeText(100 * 3600)).toBe('+4 d 4 h');
    expect(overtimeText(61 * 86_400 + 2 * 3600 + 59)).toBe('+61 d 2 h');
  });
});

describe('clockText', () => {
  it('gives the time of day for today', () => {
    expect(clockText(T0 + 32 * MIN, T0)).toBe('14:32');
    expect(clockText(T0 - 3 * HOUR, T0)).toBe('11:00');
    expect(clockText(new Date(2026, 0, 15, 9, 5).getTime(), T0)).toBe('09:05');
  });

  it('names the day when it is not today', () => {
    expect(clockText(T0 + 10 * HOUR + 15 * MIN, T0)).toBe('tomorrow 00:15');
    expect(clockText(new Date(2026, 0, 14, 23, 50).getTime(), T0)).toBe('yesterday 23:50');
    expect(clockText(new Date(2026, 0, 17, 9, 0).getTime(), T0)).toBe('17 Jan 09:00');
    expect(clockText(new Date(2025, 11, 31, 9, 0).getTime(), T0)).toBe('31 Dec 09:00');
  });

  it('goes by the calendar day, not by 24 hours', () => {
    const lateEvening = new Date(2026, 0, 15, 23, 59).getTime();
    expect(clockText(lateEvening + 2 * MIN, lateEvening)).toBe('tomorrow 00:01');
    expect(clockText(lateEvening - 1 * MIN, lateEvening)).toBe('23:58');
  });
});

describe('durationPreview', () => {
  it('shows the duration as understood and when it would end', () => {
    expect(durationPreview(600, T0)).toBe('10 min · ends 14:10');
    expect(durationPreview(5400, T0)).toBe('1 h 30 min · ends 15:30');
    expect(durationPreview(90, T0 + 30 * SEC)).toBe('1 min 30 s · ends 14:02');
    expect(durationPreview(12 * 3600, T0)).toBe('12 h · ends tomorrow 02:00');
  });
});

describe('timerRows: free timers', () => {
  it('has nothing to show without timers', () => {
    expect(timerRows(fresh(), T0)).toEqual([]);
    expect(summaryText([])).toBe('');
    expect(clearableCount([])).toBe(0);
  });

  it('shows a running timer with its countdown, end time and progress', () => {
    const state = addQuickTimer(fresh(), 'Trypsin', 600, T0);
    const [row] = timerRows(state, T0 + 150 * SEC);
    expect(row).toMatchObject({
      kind: 'quick', phase: 'running', tone: 'running', name: 'Trypsin', badge: 'Running',
      clock: '7:30', clockUnit: 'left', caption: 'ends 14:10', quickId: state.quickTimers[0].id,
    });
    expect(row.progress).toBeCloseTo(0.25, 5);
    expect(row.where).toBeUndefined();
    expect(row.protocolId).toBeUndefined();
    expect(row.key).toBe(`q:${state.quickTimers[0].id}`);
  });

  it('names an unnamed timer after its length, as the glasses do', () => {
    const state = addQuickTimer(fresh(), '  ', 300, T0);
    expect(timerRows(state, T0)[0]).toMatchObject({ name: 'Timer 5 min', clock: '5:00', progress: 0 });
  });

  it('rounds the countdown up, so it reaches 0:00 exactly at the end', () => {
    const state = addQuickTimer(fresh(), 'A', 60, T0);
    expect(timerRows(state, T0 + 100)[0].clock).toBe('1:00');
    expect(timerRows(state, T0 + 59_100)[0].clock).toBe('0:01');
    expect(timerRows(state, T0 + 60_000)[0]).toMatchObject({ clock: '0:00', progress: 1, phase: 'running' });
  });

  it('shows hours in a long countdown and the day in a far end time', () => {
    const state = addQuickTimer(fresh(), 'Overnight', 12 * 3600, T0);
    expect(timerRows(state, T0 + 1 * SEC)[0]).toMatchObject({ clock: '11:59:59', caption: 'ends tomorrow 02:00' });
  });

  it('shows a finished timer counting up, with words that say it is finished', () => {
    const state = ticked(addQuickTimer(fresh(), 'Trypsin', 120, T0), T0 + 162 * SEC);
    const [row] = timerRows(state, T0 + 162 * SEC);
    expect(row).toMatchObject({
      kind: 'quick', phase: 'finished', tone: 'done', badge: 'Time’s up', clock: '+0:42', clockUnit: 'over', caption: 'ended 14:02', progress: 1,
    });
    expect(timerRows(state, T0 + 2 * HOUR)[0].clock).toBe('+1:58:00');
    // Found again after the holidays: days, and the date it ended.
    expect(timerRows(state, T0 + 2 * MIN + 61 * 24 * HOUR)[0]).toMatchObject({ clock: '+61 d 0 h', caption: 'ended 15 Jan 14:02' });
  });

  it('keeps a stable key for a timer from running to finished', () => {
    const running = addQuickTimer(fresh(), 'A', 60, T0);
    const done = ticked(running, T0 + 61 * SEC);
    expect(timerRows(done, T0 + 61 * SEC)[0].key).toBe(timerRows(running, T0)[0].key);
  });

  it('lists finished timers first, longest overdue on top, then running ones by time left', () => {
    let state = fresh();
    state = addQuickTimer(state, 'long', 3600, T0);
    state = addQuickTimer(state, 'short', 300, T0);
    state = addQuickTimer(state, 'done late', 120, T0);
    state = addQuickTimer(state, 'done early', 60, T0);
    state = addQuickTimer(state, 'middle', 600, T0 + 10 * SEC);
    const now = T0 + 3 * MIN;
    const rows = timerRows(ticked(state, now), now);
    expect(rows.map((row) => row.name)).toEqual(['done early', 'done late', 'short', 'middle', 'long']);
    expect(rows.map((row) => row.clock)).toEqual(['+2:00', '+1:00', '2:00', '7:10', '57:00']);
    expect(summaryText(rows)).toBe('3 running · 2 finished');
    expect(clearableCount(rows)).toBe(2);
  });

  it('keeps the order of timers that end at the same moment', () => {
    let state = fresh();
    for (const name of ['a', 'b', 'c']) state = addQuickTimer(state, name, 60, T0);
    const first = timerRows(state, T0 + 1 * SEC).map((row) => row.key);
    expect(timerRows(state, T0 + 30 * SEC).map((row) => row.key)).toEqual(first);
    expect(new Set(first).size).toBe(3);
  });
});

describe('timerRows: step timers', () => {
  it('says which protocol and step a running step timer belongs to', () => {
    const state = startStepTimer(started(T0), 1, T0);
    const rows = timerRows(state, T0 + 4 * MIN);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'step', phase: 'running', tone: 'running', name: '2. Incubate for 10 min.', where: 'Staining · Day 1 · step 2 of 5',
      badge: 'Running', clock: '6:00', caption: 'ends 14:10', protocolId: 'p1', protocolTitle: 'Staining', key: 's:p1:1',
    });
    expect(rows[0].progress).toBeCloseTo(0.4, 5);
    expect(rows[0].quickId).toBeUndefined();
    expect(clearableCount(rows)).toBe(0);
  });

  it('shows the round of a repeated timer, and asks for a tap when a round is over', () => {
    const state = startStepTimer(started(T0), 2, T0);
    expect(timerRows(state, T0 + 1 * MIN)[0]).toMatchObject({ clock: '4:00', caption: 'ends 14:05 · round 1 of 3', badge: 'Running' });

    const now = T0 + 5 * MIN + 20 * SEC;
    const [row] = timerRows(ticked(state, now), now);
    expect(row).toMatchObject({
      phase: 'finished', tone: 'round', badge: 'Round 1/3 done', clock: '+0:20', caption: 'ended 14:05 · tap on the glasses for round 2', progress: 1,
    });
  });

  it('follows a range timer from running to its minimum to past its limit', () => {
    const state = startStepTimer(started(T0), 3, T0);
    expect(timerRows(state, T0 + 30 * SEC)[0]).toMatchObject({ tone: 'running', clock: '1:30', caption: 'ends 14:02 · limit 3 min' });
    expect(timerRows(state, T0 + 30 * SEC)[0].progress).toBeCloseTo(0.25, 5);

    const atMinimum = T0 + 2 * MIN + 30 * SEC;
    expect(timerRows(ticked(state, atMinimum), atMinimum)[0]).toMatchObject({
      phase: 'finished', tone: 'minimum', badge: 'Minimum reached', clock: '+0:30', caption: 'ended 14:02 · limit 14:03',
    });

    const late = T0 + 4 * MIN;
    expect(timerRows(ticked(state, late), late)[0]).toMatchObject({
      phase: 'finished', tone: 'over', badge: '▲ Past limit', clock: '+2:00', caption: 'ended 14:02 · 3 min limit passed',
    });
  });

  it('shows the step as it reads with its fill-in value', () => {
    const state = setValue(startStepTimer(started(T0), 4, T0), 'p1', 0, '250');
    const [row] = timerRows(state, T0);
    expect(row.name).toBe('5. Add 250 μL of antibody and incubate for 1 h.');
    expect(row).toMatchObject({ clock: '1:00:00', caption: 'ends 15:00', where: 'Staining · Day 1 · step 5 of 5' });
  });

  it('counts the extra minute added on the glasses into the progress', () => {
    const state = applyAct(startStepTimer(started(T0), 1, T0), { t: 'timerExtend' }, T0 + 5 * MIN);
    const [row] = timerRows(state, T0 + 5 * MIN + 30 * SEC);
    expect(row).toMatchObject({ clock: '5:30', caption: 'ends 14:11' });
    expect(row.progress).toBeCloseTo(0.5, 5);
  });

  it('mixes step timers and free timers in one list', () => {
    let state = startStepTimer(started(T0), 1, T0); // ends 14:10
    state = startStepTimer(state, 2, T0); // round ends 14:05
    state = addQuickTimer(state, 'Spin', 60, T0); // ends 14:01
    state = addQuickTimer(state, 'Gel', 45 * 60, T0); // ends 14:45
    const now = T0 + 6 * MIN;
    const rows = timerRows(ticked(state, now), now);
    expect(rows.map((row) => [row.name, row.phase])).toEqual([
      ['Spin', 'finished'],
      ['3. Wash 3 × 5 min in PBS.', 'finished'],
      ['2. Incubate for 10 min.', 'running'],
      ['Gel', 'running'],
    ]);
    expect(summaryText(rows)).toBe('2 running · 2 finished');
    // "Clear finished" only removes free timers; a step timer goes when its step is checked off.
    expect(clearableCount(rows)).toBe(1);
  });

  it('drops a step timer once its step is checked off', () => {
    let state = startStepTimer(started(T0), 1, T0);
    state = ticked(state, T0 + 11 * MIN);
    expect(timerRows(state, T0 + 11 * MIN)).toHaveLength(1);
    state = reduceGesture(state, { type: 'tap' }, T0 + 11 * MIN);
    expect(timerRows(state, T0 + 11 * MIN)).toEqual([]);
  });

  it('survives a protocol without sections', () => {
    let state = saveProtocol(fresh(), protocolFromSource('# Spin\n1. Spin for 2 min.\n', T0, { id: 'p2' }));
    state = applyAct(state, { t: 'open', id: 'p2' }, T0);
    state = applyAct(state, { t: 'start' }, T0);
    state = reduceGesture(state, { type: 'tap' }, T0);
    expect(timerRows(state, T0)[0]).toMatchObject({ name: '1. Spin for 2 min.', where: 'Spin · step 1 of 1', clock: '2:00' });
  });
});

describe('progressOf', () => {
  it('stays between 0 and 1 whatever the clock says', () => {
    const quick = addQuickTimer(fresh(), 'A', 60, T0).quickTimers[0];
    const ref = { label: quick.label, quick, timer: { status: quick.status, round: 0, endsAt: quick.endsAt, startedAt: quick.startedAt, acked: true } };
    expect(progressOf(ref, T0 - 5 * MIN)).toBe(0);
    expect(progressOf(ref, T0)).toBe(0);
    expect(progressOf(ref, T0 + 30 * SEC)).toBeCloseTo(0.5, 5);
    expect(progressOf(ref, T0 + 5 * MIN)).toBe(1);
  });

  it('falls back to the planned length when the start time is missing', () => {
    const quick = addQuickTimer(fresh(), 'A', 60, T0).quickTimers[0];
    const ref = { label: quick.label, quick, timer: { status: 'running' as const, round: 0, endsAt: quick.endsAt, acked: true } };
    expect(progressOf(ref, T0 + 15 * SEC)).toBeCloseTo(0.25, 5);
    expect(progressOf({ ...ref, timer: { ...ref.timer, endsAt: undefined } }, T0)).toBe(0);
    expect(progressOf({ ...ref, timer: { ...ref.timer, status: 'done' as const } }, T0)).toBe(1);
  });
});

describe('summaryText', () => {
  it('counts running and finished timers', () => {
    const one = addQuickTimer(fresh(), 'A', 60, T0);
    expect(summaryText(timerRows(one, T0))).toBe('1 running');
    expect(summaryText(timerRows(ticked(one, T0 + 2 * MIN), T0 + 2 * MIN))).toBe('1 finished');
  });
});
