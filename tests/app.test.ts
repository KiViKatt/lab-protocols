import { describe, expect, it } from 'vitest';
import {
  showNote,
  activeRun, addEvents, addQuickTimer, allTimers, applyAct, initialState, liveTimers, localDate, localTime, normalize, openProtocol,
  reduceGesture, runLog, saveProtocol, screenItems, setScale, tick,
} from '../src/core/app';
import { protocolFromSource } from '../src/core/parse';
import type { AppState, Gesture } from '../src/core/types';
import { sameLayout } from '../src/glasses/display';
import { interpret } from '../src/glasses/input';
import { buildPage } from '../src/glasses/layout';
import { BODY_LINES, INNER_W, stepPages } from '../src/glasses/pages';
import { glassesText, lineCount, paginate } from '../src/glasses/text';

const T0 = 1_700_000_000_000;
const SRC = `# Test protocol
Materials:
- PBS
1. Prepare buffers.
2. Incubate for 10 min.
3. Wash 3 × 5 min.
4. Mount.
`;

function fresh(): AppState {
  const state = initialState([
    protocolFromSource(SRC, T0, { id: 'p1' }),
    protocolFromSource('# Other\n1. Spin for 2 min\n2. Done', T0, { id: 'p2' }),
  ]);
  return normalize({ ...state, screen: { kind: 'library', list: 'protocol', page: 0 } });
}

function play(state: AppState, gestures: (Gesture['type'] | Gesture)[], now = T0): AppState {
  return gestures.reduce<AppState>((s, g) => reduceGesture(s, typeof g === 'string' ? ({ type: g } as Gesture) : g, now), state);
}

const labels = (state: AppState, now = T0) => screenItems(state, now).map((i) => i.label);
const pick = (state: AppState, label: string | RegExp, now = T0): AppState => {
  const index = labels(state, now).findIndex((l) => (typeof label === 'string' ? l === label : label.test(l)));
  if (index < 0) throw new Error(`no row ${String(label)} in ${JSON.stringify(labels(state, now))}`);
  return play(state, [{ type: 'select', index }], now);
};
const textOf = (state: AppState, name: string, now = T0) => {
  const box = buildPage(state, now).boxes.find((b) => b.name === name);
  return box?.type === 'text' ? box.content : undefined;
};
/** Everything the rotating bottom line says over one full rotation. */
const bannerSays = (state: AppState, now = T0) => {
  const seen = new Set<string>();
  for (let i = 0; i < 6; i++) seen.add((textOf(state, 'banner', now + i * 4000) ?? '').replace(/ \(\d+\/\d+\)$/, '').replace(/ · \d+:\d\d$/, ''));
  return [...seen].sort();
};

const openStarted = (): AppState => pick(pick(fresh(), 'Test protocol'), '▶ Start');

describe('navigation', () => {
  it('starts on a home screen that lists what is going on', () => {
    const home = normalize(initialState(fresh().protocols));
    expect(home.screen).toEqual({ kind: 'home' });
    expect(labels(home)).toEqual(['Today', 'Timers', 'Protocols (2)']);
    const started = play(openStarted(), ['double', 'double', 'double']);
    expect(started.screen.kind).toBe('home');
    expect(labels(started)).toEqual(['▶ Test protocol · 1/4', 'Today', 'Timers', 'Protocols (2)']);
    // The run in progress is one tap away.
    expect(pick(started, /^▶ Test protocol/).screen.kind).toBe('step');
  });

  it('opens a protocol menu, starts a run and shows step 1', () => {
    let s = pick(fresh(), 'Test protocol');
    expect(s.screen).toEqual({ kind: 'menu', protocolId: 'p1' });
    expect(labels(s)).toEqual(['▶ Start', 'Steps (4)', 'Materials (1)', '◀ Protocols']);
    s = pick(s, '▶ Start');
    expect(s.screen.kind).toBe('step');
    expect(textOf(s, 'body')).toBe('Prepare buffers.');
    expect(textOf(s, 'count')?.trim()).toBe('1/4');
    expect(textOf(s, 'status')).toBe('● Tap when done');
    expect(textOf(s, 'banner')).toBe('Next: Incubate for 10 min.');
  });

  it('tap checks off a plain step and advances; swipes only navigate', () => {
    let s = play(openStarted(), ['tap']);
    expect(activeRun(s, 'p1')).toMatchObject({ stepIndex: 1, done: { 0: T0 } });
    s = play(s, ['down', 'down', 'down', 'down']);
    expect(activeRun(s, 'p1')!.stepIndex).toBe(3);
    s = play(s, ['up']);
    expect(activeRun(s, 'p1')!.stepIndex).toBe(2);
    expect(Object.keys(activeRun(s, 'p1')!.done)).toEqual(['0']);
  });

  it('a tap on an already checked step only moves on and logs nothing more', () => {
    let s = play(openStarted(), ['tap', 'up']);
    expect(textOf(s, 'status')).toBe('■ Done · tap for next');
    const events = activeRun(s, 'p1')!.events.length;
    s = play(s, ['tap'], T0 + 9000);
    expect(activeRun(s, 'p1')).toMatchObject({ stepIndex: 1, done: { 0: T0 } });
    expect(activeRun(s, 'p1')!.events).toHaveLength(events);
  });

  it('double-tap walks up: step -> menu -> library -> home', () => {
    let s = play(openStarted(), ['double']);
    expect(s.screen.kind).toBe('menu');
    expect(labels(s)[0]).toBe('▶ Resume · step 1/4');
    s = play(s, ['double']);
    expect(s.screen).toEqual({ kind: 'library', list: 'protocol', page: 0 });
    expect(labels(s)[0]).toBe('▶ Test protocol · 1/4');
    // Opening an in-progress protocol goes straight back to the step.
    expect(pick(s, /^▶ Test protocol/).screen.kind).toBe('step');
    expect(play(s, ['double']).screen).toEqual({ kind: 'home' });
  });

  it('lists steps starting at the current one, and jumps', () => {
    let s = play(openStarted(), ['down', 'double']);
    s = pick(s, 'Jump to step…');
    expect(s.screen).toMatchObject({ kind: 'steps', from: 1 });
    // The glasses highlight the first row: that is the current step, with the paging row last.
    expect(labels(s)).toEqual(['▶ 2. Incubate for 10 min.', '□ 3. Wash 3 × 5 min.', '□ 4. Mount.', '▲ Earlier steps']);
    s = pick(s, '▲ Earlier steps');
    expect(labels(s)[0]).toBe('□ 1. Prepare buffers.');
    s = pick(s, '□ 4. Mount.');
    expect(activeRun(s, 'p1')!.stepIndex).toBe(3);
  });

  it('browsing the steps of a protocol that is not running does not start it by accident', () => {
    let s = pick(pick(fresh(), 'Test protocol'), 'Steps (4)');
    s = pick(s, '□ 3. Wash 3 × 5 min.');
    expect(s.screen).toMatchObject({ kind: 'confirmStart', index: 2 });
    expect(activeRun(s, 'p1')).toBeUndefined();
    expect(labels(s)).toEqual(['◀ Back to the list', '▶ Start here: 3. Wash 3 × 5 min.']);
    expect(pick(s, '◀ Back to the list').screen.kind).toBe('steps');
    s = pick(s, /^▶ Start here/);
    expect(activeRun(s, 'p1')).toMatchObject({ stepIndex: 2 });
  });
});

describe('finishing and starting again', () => {
  it('checks the last step off with one tap and ends the run with the next', () => {
    let s = play(openStarted(), ['tap', 'down', 'down', 'tap'], T0 + 5000);
    expect(s.screen.kind).toBe('step');
    expect(activeRun(s, 'p1')!.done[3]).toBe(T0 + 5000);
    expect(textOf(s, 'status', T0 + 5000)).toBe('■ Done · tap to finish the run');
    s = play(s, ['tap'], T0 + 6000);
    expect(s.screen.kind).toBe('finished');
    expect(activeRun(s, 'p1')).toBeUndefined();
    expect(textOf(s, 'body')).toContain('2/4 steps checked off');
    expect(play(s, ['tap']).screen.kind).toBe('home');
  });

  it('refuses to finish while one of the run\'s timers is still counting', () => {
    let s = play(openStarted(), ['down', 'tap', 'down', 'down', 'tap', 'tap', 'tap'], T0 + 1000);
    expect(activeRun(s, 'p1')).toBeDefined();
    expect(s.screen).toMatchObject({ kind: 'step', blocked: 'timers' });
    expect(textOf(s, 'status', T0 + 1000)).toBe('▲ step 2 timer still running · cannot finish yet');
    const result = tick(s, T0 + 700_000);
    expect(result.finished).toHaveLength(1);
    s = play(result.state, ['tap'], T0 + 700_500);
    expect(s.screen.kind).toBe('finished');
  });

  it('keeps earlier runs: starting again files the last one under history', () => {
    let s = play(openStarted(), ['tap', 'down', 'down', 'tap', 'tap'], T0 + 5000);
    s = pick(play(s, ['double']), '▶ Start again', T0 + 60_000);
    expect(activeRun(s, 'p1')).toMatchObject({ stepIndex: 0, done: {}, startedAt: T0 + 60_000 });
    expect(s.history.p1).toHaveLength(1);
    expect(s.history.p1[0]).toMatchObject({ startedAt: T0, finishedAt: T0 + 5000 });
    // Restarting mid-run keeps that one too.
    s = pick(pick(play(s, ['tap', 'double'], T0 + 61_000), 'Restart from step 1', T0 + 62_000), 'Yes, restart from step 1', T0 + 63_000);
    expect(s.history.p1.map((r) => r.startedAt)).toEqual([T0 + 60_000, T0]);
    expect(activeRun(s, 'p1')!.startedAt).toBe(T0 + 63_000);
  });

  it('can take back the last check-off', () => {
    let s = play(openStarted(), ['tap', 'tap'], T0 + 1000); // step 1 done, step 2 timer started
    s = pick(play(s, ['double']), 'Undo last check-off', T0 + 2000);
    expect(activeRun(s, 'p1')).toMatchObject({ stepIndex: 0, done: {} });
    expect(runLog(s.protocols[0], activeRun(s, 'p1')!, (t) => String((t - T0) / 1000))).toContain('2  Undone (check-off taken back): 1. Prepare buffers.');
  });
});

describe('timers', () => {
  it('tap starts the timer, it counts down, finishes, and the next tap checks off', () => {
    let s = play(openStarted(), ['tap']); // now on step 2 (10 min)
    expect(textOf(s, 'status')).toBe('● Timer 10 min · tap to start');
    s = play(s, ['tap']);
    expect(activeRun(s, 'p1')!.timers[1]).toMatchObject({ status: 'running', endsAt: T0 + 600_000 });
    expect(textOf(s, 'status', T0 + 61_000)).toBe(`▶ 8:59 left · ends ${localTime(T0 + 600_000)}`);

    expect(tick(s, T0 + 599_000).state).toBe(s);
    const done = tick(s, T0 + 600_000);
    expect(done.finished).toHaveLength(1);
    s = done.state;
    expect(activeRun(s, 'p1')!.timers[1]).toMatchObject({ status: 'done', acked: true });
    expect(textOf(s, 'status', T0 + 600_000)).toBe("■ Time's up · +0:00 · tap to continue");
    expect(textOf(s, 'status', T0 + 642_000)).toBe("■ Time's up · +0:42 · tap to continue");

    s = play(s, ['tap'], T0 + 601_000);
    expect(activeRun(s, 'p1')).toMatchObject({ stepIndex: 2, done: { 0: T0, 1: T0 + 601_000 } });
  });

  it('a second touch on a running timer does nothing', () => {
    const started = play(openStarted(), ['down', 'tap'], T0);
    const again = play(started, ['tap', 'tap'], T0 + 300);
    expect(again).toBe(started);
  });

  it('runs a repeat timer round by round', () => {
    let s = play(openStarted(), ['down', 'down', 'tap']); // step 3: 3 × 5 min
    expect(textOf(s, 'status', T0 + 1000)).toBe(`▶ 4:59 left · round 1/3 · ends ${localTime(T0 + 300_000)}`);
    s = tick(s, T0 + 300_000).state;
    expect(textOf(s, 'status', T0 + 300_000)).toBe('■ Round 1/3 done · +0:00 · tap for next round');
    s = play(s, ['tap'], T0 + 310_000);
    expect(activeRun(s, 'p1')!.timers[2]).toMatchObject({ status: 'running', round: 1, endsAt: T0 + 610_000 });
    s = tick(s, T0 + 610_000).state;
    s = play(s, ['tap'], T0 + 610_000);
    s = tick(s, T0 + 910_000).state;
    expect(activeRun(s, 'p1')!.timers[2]).toMatchObject({ status: 'done', round: 2 });
    s = play(s, ['tap'], T0 + 911_000);
    expect(activeRun(s, 'p1')!.stepIndex).toBe(3);
  });

  it('keeps a timer running while the user looks ahead and flags it when it ends elsewhere', () => {
    let s = play(openStarted(), ['down', 'tap', 'down']); // start step 2 timer, swipe ahead to step 3
    expect(activeRun(s, 'p1')!.stepIndex).toBe(2);
    expect(bannerSays(s, T0 + 1000)).toEqual(['Next: Mount.', '▶ Step 2']);

    s = tick(s, T0 + 600_000).state;
    expect(activeRun(s, 'p1')!.timers[1]).toMatchObject({ status: 'done', acked: false });
    expect(bannerSays(s, T0 + 600_000)).toEqual(['Next: Mount.', '■ Step 2: timer done']);
    expect(liveTimers(s)).toHaveLength(1);

    // Visible from the home screen too, and going back to the step acknowledges it.
    const home = play(s, ['double', 'double', 'double']);
    expect(bannerSays(home, T0 + 600_000)).toEqual(['■ Test protocol step 2: timer done']);
    s = play(s, ['up']);
    expect(activeRun(s, 'p1')!.timers[1].acked).toBe(true);
    expect(liveTimers(s)).toHaveLength(0);
  });

  it('checks an expired earlier step off when work moves on, with the time it really took', () => {
    let s = play(openStarted(), ['down', 'tap', 'down'], T0); // 10 min timer on step 2, looking at step 3
    s = tick(s, T0 + 600_000).state;
    s = play(s, ['tap'], T0 + 640_000); // start the washes: the incubation is evidently over
    expect(activeRun(s, 'p1')!.done[1]).toBe(T0 + 640_000);
    expect(liveTimers(s).map((t) => t.stepIndex)).toEqual([2]);
    expect(runLog(s.protocols[0], activeRun(s, 'p1')!, (t) => String((t - T0) / 1000))).toContain(
      '640  Done: 2. Incubate for 10 min. [10:40 after timer start, checked off by moving on]',
    );
  });

  it('extends a running timer, gives a finished one a minute more, and resets', () => {
    let s = play(openStarted(), ['down', 'tap', 'double']);
    s = pick(s, 'Timer +1 min', T0 + 1000);
    expect(activeRun(s, 'p1')!.timers[1].endsAt).toBe(T0 + 660_000);
    // From another step the menu still reaches the running timer.
    s = play(pick(s, /^▶ Resume/), ['down', 'double']);
    expect(labels(s)).toContain('Timer +1 min (step 2)');
    s = pick(s, 'Timer +1 min (step 2)', T0 + 2000);
    expect(activeRun(s, 'p1')!.timers[1].endsAt).toBe(T0 + 720_000);
    // After time is up, one more minute starts counting.
    s = tick(play(pick(s, /^▶ Resume/), ['up']), T0 + 720_000).state;
    s = pick(play(s, ['double']), 'Timer +1 min', T0 + 730_000);
    expect(activeRun(s, 'p1')!.timers[1]).toMatchObject({ status: 'running', endsAt: T0 + 790_000 });
    s = pick(s, 'Reset timer');
    expect(activeRun(s, 'p1')!.timers[1]).toBeUndefined();
  });

  it('survives a reload: a timer that ended while the app was away is caught up, in time order', () => {
    const s = play(openStarted(), ['down', 'tap']);
    const reloaded = normalize(JSON.parse(JSON.stringify(s)) as AppState);
    const moved = play(reloaded, ['down'], T0 + 3_000_000);
    const result = tick(moved, T0 + 3_600_000);
    expect(result.finished).toHaveLength(1);
    const logText = runLog(reloaded.protocols[0], activeRun(result.state, 'p1')!, (t) => String(t - T0));
    expect(logText).toContain('600000  Timer finished: 2. Incubate for 10 min.');
  });

  it('acts on a list row as it was shown, not as the list reads now', () => {
    // Menu with a running timer: the glasses show "Timer +1 min". The timer then ends and the row would move.
    let s = play(openStarted(), ['down', 'tap', 'double']);
    const shown = buildPage(s, T0);
    const row = labels(s).indexOf('Timer +1 min');
    s = tick(s, T0 + 600_000).state;
    const act = shown.actions![row];
    expect(act).toEqual({ t: 'timerExtend' });
    s = applyAct(s, act, T0 + 600_100);
    expect(activeRun(s, 'p1')!.timers[1]).toMatchObject({ status: 'running' }); // extended, not reset
  });
});

describe('free timers and the timers screen', () => {
  it('starts a timer from the glasses and lists every timer', () => {
    let s = pick(normalize(initialState(fresh().protocols)), 'Timers');
    expect(textOf(s, 'body')).toBe('No timers.');
    s = play(s, ['tap']);
    expect(s.screen.kind).toBe('timerNew');
    s = pick(s, 'Start 5 min', T0);
    expect(s.screen.kind).toBe('timers');
    expect(textOf(s, 'body', T0 + 1000)).toBe('▶ 4:59  Timer 5 min');
    expect(textOf(s, 'count')?.trim()).toBe('1 running');
    s = play(s, ['double']);
    expect(labels(s)).toContain('Timers · 1 running');
    expect(bannerSays(s, T0 + 1000)).toEqual(['▶ Timer 5 min']);

    const done = tick(s, T0 + 300_000);
    expect(done.finished.map((f) => f.label)).toEqual(['Timer 5 min']);
    s = done.state;
    expect(bannerSays(s, T0 + 300_000)).toEqual(['■ Timer 5 min: timer done']);
    s = pick(s, 'Timers');
    expect(liveTimers(s)).toHaveLength(0); // seen
    expect(textOf(s, 'body', T0 + 312_000)).toBe('■ +0:12  Timer 5 min');
    s = pick(play(s, ['tap']), 'Clear finished (1)');
    expect(allTimers(s)).toHaveLength(0);
  });

  it('names free timers apart and shows protocol timers alongside', () => {
    let s = addQuickTimer(addQuickTimer(play(openStarted(), ['down', 'tap']), '', 300, T0), '', 300, T0);
    s = addQuickTimer(s, 'Centrifuge', 120, T0);
    expect(allTimers(s).map((t) => t.label)).toEqual(['Centrifuge', 'Timer 5 min', 'Timer 5 min (2)', 'Test protocol step 2']);
  });
});

describe('today', () => {
  it('lists what is due and opens the linked protocol', () => {
    const today = localDate(T0);
    let s = addEvents(normalize(initialState(fresh().protocols)), [
      { id: 'a', date: today, title: 'Run test protocol', protocolId: 'p1' },
      { id: 'b', date: today, time: '09:30', title: 'Order primers' },
      { id: 'c', date: '2020-01-05', title: 'Feed cells' },
      { id: 'd', date: '2999-01-01', title: 'Far away' },
    ]);
    expect(labels(s)[0]).toBe('Today · 3 to do');
    s = pick(s, 'Today · 3 to do');
    expect(labels(s)).toEqual(['▲ 01-05 Feed cells', '□ 09:30 Order primers', '□ Run test protocol']);
    s = pick(s, '□ 09:30 Order primers');
    expect(labels(s)).toEqual(['■ Mark done', '◀ Today']);
    s = pick(s, '■ Mark done');
    expect(labels(s)).toContain('■ 09:30 Order primers');
    s = pick(pick(s, '□ Run test protocol'), '▶ Open Test protocol');
    expect(s.screen).toEqual({ kind: 'menu', protocolId: 'p1' });
  });

  it('says so when nothing is scheduled', () => {
    const s = pick(normalize(initialState(fresh().protocols)), 'Today');
    expect(textOf(s, 'body')).toContain('Nothing scheduled for today.');
    expect(play(s, ['double']).screen.kind).toBe('home');
  });
});

describe('recipes', () => {
  const RECIPE = `# Working DS
Makes: 500 mL
Ingredients:
- 400 mL water to start
- 25 mL stock A | 1:20
- 3.0 g D-glucose
- NaOH 1 N, to pH 7.4
1. Dissolve and adjust to pH 7.4.
2. Bring to {500 mL} with water. Store at 4 °C.
`;
  const withRecipe = () => normalize(initialState([protocolFromSource(RECIPE, T0, { id: 'r' }), ...fresh().protocols]));

  it('lists recipes apart from protocols', () => {
    const s = withRecipe();
    expect(labels(s)).toEqual(['Today', 'Timers', 'Protocols (2)', 'Recipes (1)']);
    expect(labels(pick(s, 'Recipes (1)'))).toEqual(['Working DS']);
    expect(labels(pick(pick(s, 'Recipes (1)'), 'Working DS'))).toEqual(['▶ Start', 'Scale · ×1 · makes 500 mL', 'Steps (6)', 'Ingredients (4)', '◀ Recipes']);
  });

  it('scales, shows the ingredients as a table and ticks them off', () => {
    let s = pick(pick(pick(withRecipe(), 'Recipes (1)'), 'Working DS'), /^Scale/);
    expect(labels(s)).toContain('● ×1 · makes 500 mL');
    s = pick(s, '○ ×0.5 · makes 250 mL');
    expect(s.scales.r).toBe(0.5);
    s = pick(s, '▶ Start');
    expect(textOf(s, 'head')).toBe('Working DS · ×0.5 · makes 250 mL');
    expect(textOf(s, 'body')).toBe('▶ water to start\n□ stock A\n□ D-glucose\n□ NaOH 1 N, to pH 7.4');
    expect(textOf(s, 'amount')).toBe('200 mL\n12.5 mL\n1.5 g\n—');
    expect(textOf(s, 'note')).toBe(' \n1:20\n \n ');
    expect(textOf(s, 'status')).toBe('● Tap when added');
    s = play(s, ['tap', 'tap']);
    expect(textOf(s, 'body')).toBe('■ water to start\n■ stock A\n▶ D-glucose\n□ NaOH 1 N, to pH 7.4');
    s = play(s, ['tap', 'tap']);
    expect(textOf(s, 'body')).toBe('Dissolve and adjust to pH 7.4.');
    s = play(s, ['tap']);
    expect(textOf(s, 'body')).toBe('Bring to 250 mL with water. Store at 4 °C.');
    const logText = runLog(s.protocols[0], activeRun(s, 'r')!, () => 't');
    expect(logText).toContain('Run started (scale ×0.5, makes 250 mL)');
    expect(logText).toContain('Done: 2. 12.5 mL stock A');
  });

  it('keeps the author\'s own digits at scale 1 and the scale of a run in progress', () => {
    let s = pick(pick(pick(withRecipe(), 'Recipes (1)'), 'Working DS'), '▶ Start');
    expect(textOf(s, 'amount')).toBe('400 mL\n25 mL\n3.0 g\n—');
    s = setScale(s, 'r', 2); // for the next run; this one keeps reading ×1
    expect(textOf(s, 'amount')).toBe('400 mL\n25 mL\n3.0 g\n—');
  });
});

describe('editing while running', () => {
  it('a run follows its steps when lines are inserted above a running timer', () => {
    let s = play(openStarted(), ['tap', 'tap'], T0); // step 1 done, timer running on step 2
    s = saveProtocol(s, protocolFromSource(SRC.replace('1. Prepare buffers.', '1. Warm the medium.\n1. Prepare buffers.'), T0 + 1, { id: 'p1' }));
    const run = activeRun(s, 'p1')!;
    expect(run.stepIndex).toBe(2);
    expect(run.done).toEqual({ 1: T0 });
    expect(run.timers[2]).toMatchObject({ status: 'running', endsAt: T0 + 600_000 });
    expect(tick(s, T0 + 600_000).finished).toHaveLength(1);
  });

  it('drops only what belonged to a removed step, and the log keeps the old names', () => {
    let s = play(openStarted(), ['tap', 'tap', 'down', 'down'], T0); // step 1 done, timer on 2, viewing 4
    s = saveProtocol(s, protocolFromSource('# Test protocol\n1. Prepare buffers.\n2. Mount.', T0 + 1, { id: 'p1' }));
    const run = activeRun(s, 'p1')!;
    expect(run).toMatchObject({ stepIndex: 1, done: { 0: T0 }, timers: {} });
    expect(runLog(s.protocols[0], run, () => 't')).toContain('Timer started (10 min): 2. Incubate for 10 min.');
  });

  it('keeps separate runs per protocol', () => {
    let s = play(openStarted(), ['double', 'double']);
    s = pick(openProtocol(s, 'p2'), '▶ Start');
    s = play(s, ['tap']);
    expect(activeRun(s, 'p2')!.timers[0].status).toBe('running');
    expect(activeRun(s, 'p1')!.stepIndex).toBe(0);
  });
});

describe('glasses rendering', () => {
  it('rewrites characters the glasses font lacks', () => {
    expect(glassesText('75 µL, Ca²⁺ and Cl⁻, ✓ done')).toBe('75 μL, Ca²+ and Cl-, ■ done');
    expect(glassesText('tab\there\u200b')).toBe('tab here');
    expect(glassesText('snow ❄')).toBe('snow ?');
  });

  it('paginates long steps to the body height and never loses text', () => {
    const long = 'Carefully transfer each section with a fine brush into the well, keeping the order of sections. '.repeat(6).trim();
    const pages = paginate([long, '▲ warning line'], INNER_W, BODY_LINES);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(lineCount(page, INNER_W)).toBeLessThanOrEqual(BODY_LINES);
    expect(pages.join(' ').replace(/\s+/g, ' ')).toBe(`${long} ▲ warning line`);
  });

  it('pages through a long step before moving on, and a tap cannot check it off unread', () => {
    const long = 'Carefully transfer each section with a fine brush into the well. '.repeat(10).trim();
    let s = normalize(initialState([protocolFromSource(`# Long\n1. ${long}\n   ! Do not let the tissue dry\n2. Next`, T0, { id: 'p' })]));
    s = pick(pick(pick(s, 'Protocols (1)'), 'Long'), '▶ Start');
    const pages = stepPages(s.protocols[0].steps[0]).length;
    expect(pages).toBeGreaterThan(1);
    expect(textOf(s, 'status')).toBe(`▼ 1/${pages} · tap for more`);
    for (let i = 1; i < pages; i++) {
      s = play(s, ['tap']);
      expect(s.screen).toMatchObject({ kind: 'step', page: i });
      expect(activeRun(s, 'p')!.done[0]).toBeUndefined();
    }
    expect(textOf(s, 'body')).toContain('▲ Do not let the tissue dry');
    s = play(s, ['tap']);
    expect(activeRun(s, 'p')).toMatchObject({ stepIndex: 1, done: { 0: T0 } });
  });

  it('keeps the layout stable while stepping and counting down, so updates are text-only', () => {
    let s = openStarted();
    const a = buildPage(s, T0);
    s = play(s, ['tap', 'tap']);
    const b = buildPage(s, T0 + 1000);
    const c = buildPage(s, T0 + 2000);
    expect(sameLayout(a, b)).toBe(true);
    expect(sameLayout(b, c)).toBe(true);
    expect(sameLayout(a, buildPage(play(s, ['double']), T0))).toBe(false);
  });

  it('closes a note sent from the phone back onto the step it covered', () => {
    let s = pick({ ...fresh(), screen: { kind: 'menu', protocolId: fresh().protocols[0].id } }, '▶ Start');
    const step = s.screen;
    s = showNote(s, 'Dilution', ['Stock: 50 µL']);
    s = showNote(s, 'Dilution', ['Stock: 55 µL']); // sent again: still covers the step, not the first note
    expect(s.screen.kind).toBe('note');
    s = normalize(s);
    s = play(s, ['tap']);
    expect(s.screen).toEqual(step);
    // From the home screen a note closes to the home screen.
    s = play(showNote({ ...s, screen: { kind: 'home' } }, 'x', ['y']), ['double']);
    expect(s.screen).toEqual({ kind: 'home' });
  });

  it('never lets the right-aligned header text wrap, whatever the date or step number', () => {
    const home = normalize(initialState(fresh().protocols));
    for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += 3_600_000 * 7 + 60_000 * 13) {
      const box = buildPage(home, t).boxes.find((b) => b.name === 'count')!;
      expect(box.type === 'text' && lineCount(box.content, box.w - 8)).toBe(1);
    }
    const many = Array.from({ length: 120 }, (_v, i) => `${i + 1}. Step number ${i + 1}`).join('\n');
    let s = normalize(initialState([protocolFromSource(`# Many\n${many}`, T0, { id: 'm' })]));
    s = pick({ ...s, screen: { kind: 'menu', protocolId: 'm' } }, '▶ Start');
    for (let i = 0; i < 120; i++) {
      const box = buildPage(s, T0).boxes.find((b) => b.name === 'count')!;
      expect(box.type === 'text' && lineCount(box.content, box.w - 8)).toBe(1);
      s = play(s, ['tap']);
    }
  });

  it('stays inside the display and within firmware limits on every screen', () => {
    const started = openStarted();
    const states = [
      normalize(initialState(fresh().protocols)), fresh(), started, play(started, ['double']), pick(play(started, ['double']), 'Jump to step…'),
      pick(play(started, ['double']), 'Flag this step…'), pick(normalize(initialState(fresh().protocols)), 'Timers'),
      pick(normalize(initialState(fresh().protocols)), 'Today'), { ...started, screen: { kind: 'confirmExit' } as const },
    ];
    for (const state of states) {
      const page = buildPage(state, T0);
      expect(page.boxes.length).toBeLessThanOrEqual(8);
      expect(page.boxes.filter((b) => b.capture)).toHaveLength(1);
      expect(new Set(page.boxes.map((b) => b.name)).size).toBe(page.boxes.length);
      for (const box of page.boxes) {
        expect(box.name.length).toBeLessThanOrEqual(16);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.w).toBeLessThanOrEqual(576);
        expect(box.y + box.h).toBeLessThanOrEqual(288);
        if (box.type === 'list') {
          expect(box.items.length).toBeGreaterThanOrEqual(1);
          expect(box.items.length).toBeLessThanOrEqual(20);
          expect(page.actions).toHaveLength(box.items.length);
          for (const item of box.items) expect(new TextEncoder().encode(item).length).toBeLessThanOrEqual(63);
        } else {
          expect(new TextEncoder().encode(box.content).length).toBeLessThan(1000);
        }
      }
    }
  });
});

describe('glasses input', () => {
  it('treats a bare system event as a tap on text pages', () => {
    expect(interpret({ sysEvent: { eventSource: 1 } } as never, false)).toEqual({ kind: 'gesture', gesture: { type: 'tap' } });
    expect(interpret({ sysEvent: { eventSource: 1 } } as never, true)).toBeUndefined();
  });
  it('maps scroll boundaries to swipes and list clicks to rows', () => {
    expect(interpret({ textEvent: { eventType: 2 } } as never, false)).toEqual({ kind: 'gesture', gesture: { type: 'down' } });
    expect(interpret({ textEvent: { eventType: 1 } } as never, false)).toEqual({ kind: 'gesture', gesture: { type: 'up' } });
    expect(interpret({ sysEvent: { eventType: 3 } } as never, true)).toEqual({ kind: 'gesture', gesture: { type: 'double' } });
    expect(interpret({ listEvent: { containerName: 'list' } } as never, true)).toEqual({ kind: 'gesture', gesture: { type: 'select', index: 0 } });
    expect(interpret({ listEvent: { currentSelectItemIndex: 2 } } as never, true)).toEqual({ kind: 'gesture', gesture: { type: 'select', index: 2 } });
    expect(interpret({ sysEvent: { eventType: 7 } } as never, false)).toEqual({ kind: 'closed', reason: 'exit' });
    expect(interpret({ sysEvent: { eventType: 6 } } as never, false)).toEqual({ kind: 'closed', reason: 'lost' });
    expect(interpret({ sysEvent: { eventType: 5 } } as never, false)).toEqual({ kind: 'background' });
    expect(interpret({ sysEvent: { eventType: 8 } } as never, false)).toBeUndefined();
  });
});
