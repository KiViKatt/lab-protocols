import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addQuickTimer, initialState, liveTimers, normalize, reduceGesture, tick } from '../src/core/app';
import { mergeLate } from '../src/core/merge';
import { protocolFromSource } from '../src/core/parse';
import type { AppState, Protocol, Run } from '../src/core/types';
import {
  acts, alertKey, BEAT_FRESH_MS, BEAT_MS, clockDuty, createAlertLog, createBeat, createBeatWatch, createOwnership, createPacer, createShownGuard, createTapUndo,
  createWakeHold, DEFER_MS, FROZEN_MS, heartbeatFresh, LOOK_LIMIT_MS, OVERDUE_MS, POLL_MS, QUIET_POLLS, redrawOnWake, TAKE_BACK_MS, wokeUp,
} from '../src/glasses/guard';
import { buildPage, type Box, type Page } from '../src/glasses/layout';

const T0 = 1_800_000_000_000;

const protocol = (id: string, title = id): Protocol =>
  protocolFromSource(`# ${title}\n1. Step one\n2. Incubate 30 min\n3. Step three\n4. Step four`, T0, { id });

const builtin = (id: string, title = id): Protocol => ({ ...protocol(id, title), builtin: id });

const runOf = (protocolId: string, startedAt: number, stepIndex: number, extra: Partial<Run> = {}): Run => {
  const done: Record<number, number> = {};
  const events: Run['events'] = [{ t: startedAt, step: 0, kind: 'started' }];
  for (let i = 0; i < stepIndex; i++) {
    done[i] = startedAt + 1000 * (i + 1);
    events.push({ t: done[i], step: i, kind: 'step-done' });
  }
  return { protocolId, startedAt, stepIndex, done, timers: {}, counts: {}, held: {}, scale: 1, events, ...extra };
};

const stateOf = (protocols: Protocol[], patch: Partial<AppState> = {}): AppState =>
  normalize({ ...initialState(protocols), builtins: protocols.flatMap((p) => (p.builtin ? [p.builtin] : [])), ...patch });

describe('wiring-4: saved data that is read only after the app has started is joined with what happened since', () => {
  // What the wearer did while the Even app did not answer: started HotSHOT from the built-ins, checked off step 1, started the 30 min timer.
  const hotshot = builtin('starter-hotshot', 'HotSHOT genotyping');
  const here = (): AppState =>
    stateOf([hotshot], {
      runs: {
        'starter-hotshot': runOf('starter-hotshot', T0 + 60_000, 1, {
          timers: { 1: { status: 'running', round: 0, startedAt: T0 + 70_000, endsAt: T0 + 70_000 + 1_800_000, acked: true } },
        }),
      },
      screen: { kind: 'step', protocolId: 'starter-hotshot', page: 0 },
    });
  // What the Even app held all along: the wearer's own protocol, on step 3.
  const savedData = (): AppState =>
    stateOf([protocol('wt', 'Wiring test'), hotshot], { runs: { wt: runOf('wt', T0 - 55_000, 2) }, screen: { kind: 'step', protocolId: 'wt', page: 0 } });

  it('keeps the run started meanwhile, its record and its running timer, next to the saved run', () => {
    const current = here();
    const merged = mergeLate(current, savedData());
    const next = normalize(merged.state);
    expect(Object.keys(next.runs).sort()).toEqual(['starter-hotshot', 'wt']);
    expect(next.runs['starter-hotshot']).toEqual(current.runs['starter-hotshot']);
    expect(next.runs['starter-hotshot'].timers[1].status).toBe('running');
    expect(next.runs.wt.stepIndex).toBe(2);
    expect(merged.kept).toEqual(['HotSHOT genotyping']);
  });

  it('leaves the wearer on the screen they are on, and says what happened', () => {
    const merged = mergeLate(here(), savedData());
    expect(merged.state.screen).toEqual({ kind: 'step', protocolId: 'starter-hotshot', page: 0 });
    expect(merged.message).toBe('Saved data was read from the Even app. Your run of “HotSHOT genotyping” is kept.');
  });

  it('keeps the protocol of a kept run when the saved library does not have it (deleted there), so normalize() cannot drop the run', () => {
    const saved = stateOf([protocol('wt', 'Wiring test')], { runs: { wt: runOf('wt', T0 - 55_000, 2) }, builtins: ['starter-hotshot'] });
    const next = normalize(mergeLate(here(), saved).state);
    expect(next.protocols.map((p) => p.id).sort()).toEqual(['starter-hotshot', 'wt']);
    expect(next.runs['starter-hotshot']?.stepIndex).toBe(1);
  });

  it('files a conflicting saved run of the same protocol under its past runs instead of dropping it', () => {
    const current = stateOf([protocol('wt', 'Wiring test')], {
      runs: { wt: runOf('wt', T0 + 60_000, 2) },
      values: { wt: [] },
      screen: { kind: 'step', protocolId: 'wt', page: 0 },
    });
    const saved = stateOf([protocol('wt', 'Wiring test')], { runs: { wt: runOf('wt', T0 - 55_000, 2) } });
    const merged = mergeLate(current, saved);
    const next = normalize(merged.state);
    expect(next.runs.wt.startedAt).toBe(T0 + 60_000); // as far along as the saved one: the one the wearer is in the middle of
    expect(next.history.wt.map((run) => [run.startedAt, run.stepIndex])).toEqual([[T0 - 55_000, 2]]);
    expect(merged.filed).toEqual(['Wiring test']);
    expect(merged.message).toBe('Saved data was read from the Even app. Your run of “Wiring test” is kept. The other run of “Wiring test” is in its run log.');
  });

  it('files this page’s run instead when the saved one is further along, and says so', () => {
    const current = stateOf([protocol('wt', 'Wiring test')], { runs: { wt: runOf('wt', T0 + 60_000, 1) }, screen: { kind: 'step', protocolId: 'wt', page: 0 } });
    const saved = stateOf([protocol('wt', 'Wiring test')], { runs: { wt: runOf('wt', T0 - 55_000, 2) } });
    const merged = mergeLate(current, saved);
    const next = normalize(merged.state);
    expect(next.runs.wt.startedAt).toBe(T0 - 55_000);
    expect(next.history.wt.map((run) => [run.startedAt, run.stepIndex])).toEqual([[T0 + 60_000, 1]]);
    expect([merged.kept, merged.filed, merged.resumed]).toEqual([[], ['Wiring test'], ['Wiring test']]);
    expect(merged.message).toBe('Saved data was read from the Even app. The saved run of “Wiring test” is kept: it is further along. The run started here is in its run log.');
  });

  it('a run finished here does not push a saved run in progress out of the way: the finished one is filed', () => {
    const current = stateOf([protocol('wt')], { runs: { wt: runOf('wt', T0 + 60_000, 3, { finishedAt: T0 + 90_000 }) } });
    const saved = stateOf([protocol('wt')], { runs: { wt: runOf('wt', T0 - 55_000, 2) } });
    const next = normalize(mergeLate(current, saved).state);
    expect(next.runs.wt.startedAt).toBe(T0 - 55_000);
    expect(next.history.wt.map((run) => run.startedAt)).toEqual([T0 + 60_000]);
  });

  it('does not file an earlier state of the same run: the later one simply stays', () => {
    const earlier = runOf('wt', T0, 1);
    const later = runOf('wt', T0, 3);
    const a = mergeLate(stateOf([protocol('wt')], { runs: { wt: later } }), stateOf([protocol('wt')], { runs: { wt: earlier } }));
    expect(a.state.runs.wt.stepIndex).toBe(3);
    expect(a.state.history.wt).toBeUndefined();
    const b = mergeLate(stateOf([protocol('wt')], { runs: { wt: earlier } }), stateOf([protocol('wt')], { runs: { wt: later } }));
    expect(b.state.runs.wt.stepIndex).toBe(3);
    expect(b.state.history.wt).toBeUndefined();
    expect([...a.filed, ...b.filed, ...a.kept, ...b.kept]).toEqual([]);
  });

  it('keeps quick timers started on this page, and the saved ones', () => {
    const current = addQuickTimer(stateOf([hotshot]), 'Spin', 300, T0 + 5000);
    const saved = addQuickTimer(stateOf([hotshot]), 'Block', 3600, T0 - 600_000);
    const merged = mergeLate(current, saved);
    expect(merged.state.quickTimers.map((q) => q.label).sort()).toEqual(['Block', 'Spin']);
    expect(merged.timers).toBe(1);
    expect(merged.state.screen.kind).toBe('home'); // the wearer is at home and has a timer going: no jump
    expect(merged.message).toBe('Saved data was read from the Even app. Your timer is kept.');
    // The kept timer still ends when it should.
    expect(tick(normalize(merged.state), T0 + 5000 + 300_000).finished.map((ref) => ref.label)).toEqual(['Spin']);
  });

  it('a page nobody has used simply becomes the saved session, screen included', () => {
    const merged = mergeLate(stateOf([hotshot]), savedData());
    expect(merged.state.screen).toEqual({ kind: 'step', protocolId: 'wt', page: 0 });
    expect(Object.keys(merged.state.runs)).toEqual(['wt']);
    expect(merged.message).toBe('Saved data was read from the Even app.');
  });

  it('gives the filed run the values it was made with, not the ones typed for the run that stays', () => {
    const blanks = protocolFromSource('# B\n1. Add ____ mL\n2. Mix', T0, { id: 'b' });
    const current = stateOf([blanks], { runs: { b: runOf('b', T0 + 60_000, 1) }, values: { b: ['7'] } });
    const saved = stateOf([blanks], { runs: { b: runOf('b', T0 - 55_000, 1) }, values: { b: ['5'] } });
    const next = normalize(mergeLate(current, saved).state);
    expect(next.values.b).toEqual(['7']);
    expect(next.history.b[0].values).toEqual(['5']);
  });

  it('adds nothing a second time when the same saved data arrives again', () => {
    const current = stateOf([protocol('wt')], { runs: { wt: runOf('wt', T0 + 60_000, 2) } });
    const saved = stateOf([protocol('wt')], { runs: { wt: runOf('wt', T0 - 55_000, 2) } });
    const once = normalize(mergeLate(current, saved).state);
    const twice = normalize(mergeLate(once, saved).state);
    expect(twice.history.wt).toHaveLength(1);
    expect(twice.runs.wt.startedAt).toBe(T0 + 60_000);
    // And the other way round, when it was the saved run that stayed.
    const behind = stateOf([protocol('wt')], { runs: { wt: runOf('wt', T0 + 60_000, 1) } });
    const first = normalize(mergeLate(behind, saved).state);
    const second = normalize(mergeLate(first, saved).state);
    expect(second.history.wt.map((run) => run.startedAt)).toEqual([T0 + 60_000]);
    expect(second.runs.wt.startedAt).toBe(T0 - 55_000);
  });
});

describe('two runs of one protocol, both in progress, when saved data is read late', () => {
  const id = 'starter-hotshot';
  const hotshot = builtin(id, 'HotSHOT genotyping');
  const END = T0 + 120_000;
  const heating = { 1: { status: 'running', round: 0, startedAt: END - 1_800_000, endsAt: END, acked: true } } as const;
  /** The run the Even app held: step 2, one step checked off, its 30 min timer counting. */
  const savedRun = (extra: Partial<Run> = {}): Run => runOf(id, T0 - 1_800_000, 1, { timers: { ...heating }, ...extra });
  const page = (mine: Run, patch: Partial<AppState> = {}): AppState =>
    stateOf([hotshot], { runs: { [id]: mine }, screen: { kind: 'step', protocolId: id, page: 0 }, ...patch });
  const savedState = (theirs: Run, patch: Partial<AppState> = {}): AppState =>
    stateOf([hotshot], { runs: { [id]: theirs }, screen: { kind: 'step', protocolId: id, page: 0 }, ...patch });
  const statuses = (state: AppState): string[] =>
    [...Object.values(state.runs), ...Object.values(state.history).flat()].flatMap((run) => Object.values(run.timers).map((timer) => timer.status));

  it('the saved run stays current when it is further along than the one started meanwhile, and its timer ends and alerts', () => {
    // The page came up without the run, so the wearer started the protocol again and has done nothing in it yet.
    const merged = mergeLate(page(runOf(id, T0 + 10_000, 0)), savedState(savedRun()), T0 + 20_000);
    const next = normalize(merged.state);
    expect(next.runs[id].startedAt).toBe(T0 - 1_800_000);
    expect(next.runs[id].timers[1]).toMatchObject({ status: 'running', endsAt: END });
    expect(next.history[id].map((run) => run.startedAt)).toEqual([T0 + 10_000]);
    expect(next.quickTimers).toEqual([]);
    expect(merged.message).toBe(
      'Saved data was read from the Even app. The saved run of “HotSHOT genotyping” is kept: it is further along. The run started here is in its run log.',
    );
    const ended = tick(next, END);
    expect(ended.finished.map((ref) => ref.label)).toEqual(['HotSHOT genotyping step 2']);
    expect(ended.state.runs[id].timers[1].status).toBe('done');
  });

  it('never leaves a timer running in the history: the filed run’s timer goes on as a free-standing timer with its real end', () => {
    // Here the wearer is further along in the new run than the saved one was.
    const mine = runOf(id, T0 + 10_000, 3);
    const current = page(mine);
    const merged = mergeLate(current, savedState(savedRun()), T0 + 20_000);
    const next = normalize(merged.state);
    expect(next.runs[id]).toEqual(current.runs[id]);
    expect(next.screen).toEqual(current.screen);
    expect(next.history[id].map((run) => run.startedAt)).toEqual([T0 - 1_800_000]);
    expect(statuses(next)).toEqual(['done']);
    expect(next.history[id][0].timers[1].endsAt).toBeUndefined();
    expect(next.quickTimers).toHaveLength(1);
    expect(next.quickTimers[0]).toMatchObject({ label: 'HotSHOT genotyping step 2 (other run)', status: 'running', endsAt: END, startedAt: END - 1_800_000, seconds: 1800, acked: true });
    expect(merged.carried).toEqual(['HotSHOT genotyping step 2 (other run)']);
    expect(merged.message).toBe(
      'Saved data was read from the Even app. Your run of “HotSHOT genotyping” is kept. The other run of “HotSHOT genotyping” is in its run log. Its timer goes on under Timers as “HotSHOT genotyping step 2 (other run)”.',
    );
    // It still counts on the glasses' bottom line, and ends and alerts on time.
    expect(liveTimers(next).map((ref) => ref.label)).toEqual(['HotSHOT genotyping step 2 (other run)']);
    const home = buildPage({ ...next, screen: { kind: 'home' } }, T0 + 20_000);
    expect(home.boxes.find((box) => box.name === 'banner')).toMatchObject({ content: expect.stringContaining('▶ HotSHOT genotyping step 2 (other run) · 1:40') });
    const timers = buildPage({ ...next, screen: { kind: 'timers', page: 0 } }, T0 + 20_000);
    expect(timers.boxes.find((box) => box.name === 'body')).toMatchObject({ content: expect.stringContaining('1:40  HotSHOT genotyping step 2 (other run)') });
    expect(tick(next, END - 1).finished).toEqual([]);
    expect(tick(next, END).finished.map((ref) => ref.label)).toEqual(['HotSHOT genotyping step 2 (other run)']);
    // The record says where the timer went.
    expect(next.history[id][0].events.at(-1)).toMatchObject({ kind: 'note', step: 1, t: T0 + 20_000 });
  });

  it('a timer of the filed run that had already ended while nobody could read it alerts at the next tick', () => {
    const merged = mergeLate(page(runOf(id, T0 + 10_000, 3)), savedState(savedRun()), END + 60_000);
    const next = normalize(merged.state);
    const ended = tick(next, END + 60_500);
    expect(ended.finished.map((ref) => [ref.label, ref.timer.endedAt])).toEqual([['HotSHOT genotyping step 2 (other run)', END]]);
  });

  it('counts check-offs, timer records and tally taps; a tie goes to this page’s run', () => {
    const tie = mergeLate(page(runOf(id, T0 + 10_000, 2)), savedState(savedRun()), T0 + 20_000); // 2 check-offs against 1 check-off + 1 timer
    expect(tie.state.runs[id].startedAt).toBe(T0 + 10_000);
    // One tap on a tally step puts the saved run ahead.
    const rinses = protocolFromSource('# Rinses\n1. Step one\n2. Incubate 30 min\n3. Rinse [x5]\n4. Step four', T0, { id: 'r' });
    expect(rinses.steps[2].count).toBe(5);
    const tally = mergeLate(
      stateOf([rinses], { runs: { r: runOf('r', T0 + 10_000, 2) } }),
      stateOf([rinses], { runs: { r: runOf('r', T0 - 1_800_000, 1, { timers: { ...heating }, counts: { 2: 1 } }) } }),
      T0 + 20_000,
    );
    expect(tally.state.runs.r.startedAt).toBe(T0 - 1_800_000);
    const timer = mergeLate(
      page(runOf(id, T0 + 10_000, 1, { timers: { 1: { status: 'running', round: 0, startedAt: T0 + 15_000, endsAt: T0 + 1_815_000, acked: true } } })),
      savedState(runOf(id, T0 - 1_800_000, 1)),
      T0 + 20_000,
    );
    expect(timer.state.runs[id].startedAt).toBe(T0 + 10_000);
  });

  it('carries this page’s timer over when it is this page’s run that is filed', () => {
    const mine = runOf(id, T0 + 10_000, 1, { timers: { 1: { status: 'running', round: 0, startedAt: T0 + 15_000, endsAt: T0 + 1_815_000, acked: true } } });
    const merged = mergeLate(page(mine), savedState(runOf(id, T0 - 1_800_000, 3)), T0 + 20_000);
    const next = normalize(merged.state);
    expect(next.runs[id].startedAt).toBe(T0 - 1_800_000);
    expect(statuses(next)).toEqual(['done']);
    expect(next.quickTimers.map((q) => [q.label, q.status, q.endsAt])).toEqual([['HotSHOT genotyping step 2 (other run)', 'running', T0 + 1_815_000]]);
    expect(merged.message).toBe(
      'Saved data was read from the Even app. The saved run of “HotSHOT genotyping” is kept: it is further along. The run started here is in its run log. Its timer goes on under Timers as “HotSHOT genotyping step 2 (other run)”.',
    );
  });

  it('a stop point armed on this page’s step does not stay armed for the saved run’s step', () => {
    const merged = mergeLate(
      page(runOf(id, T0 + 10_000, 0), { screen: { kind: 'step', protocolId: id, page: 0, armedAt: T0 + 19_000 } }),
      savedState(savedRun()),
      T0 + 20_000,
    );
    expect(merged.state.screen).toEqual({ kind: 'step', protocolId: id, page: 0 });
  });

  it('a timer waiting between rounds is carried over as finished and not yet seen; one on a checked-off step is only closed', () => {
    const wash = protocolFromSource('# Washes\n1. Wash 3 × 5 min in PBS\n2. Incubate 10 min\n3. Mount', T0, { id: 'w' });
    const theirs = runOf('w', T0 - 900_000, 0, {
      stepIndex: 2,
      done: { 1: T0 - 100_000 },
      timers: {
        0: { status: 'roundDone', round: 1, startedAt: T0 - 600_000, endedAt: T0 - 300_000, acked: true },
        1: { status: 'running', round: 0, startedAt: T0 - 200_000, endsAt: T0 + 400_000, acked: true },
      },
    });
    const mine = runOf('w', T0 + 10_000, 0, { stepIndex: 2, done: { 0: T0 + 11_000, 1: T0 + 12_000, 2: T0 + 13_000 } });
    const merged = mergeLate(stateOf([wash], { runs: { w: mine } }), stateOf([wash], { runs: { w: theirs } }), T0 + 20_000);
    const next = normalize(merged.state);
    expect(next.runs.w.startedAt).toBe(T0 + 10_000);
    expect(statuses(next)).toEqual(['done', 'done']);
    expect(next.quickTimers.map((q) => [q.label, q.status, q.endedAt, q.acked])).toEqual([['Washes step 1 round 2/3 (other run)', 'done', T0 - 300_000, false]]);
    expect(liveTimers(next).map((ref) => ref.label)).toEqual(['Washes step 1 round 2/3 (other run)']);
  });

  it('gives a second carried timer of the same name its own name, and cuts a very long title before the step', () => {
    const long = protocolFromSource(`# ${'Very long title of a protocol '.repeat(3)}\n1. Incubate 30 min\n2. Done`, T0, { id: 'l' });
    const theirs = runOf('l', T0 - 900_000, 0, { timers: { 0: { status: 'running', round: 0, startedAt: T0 - 600_000, endsAt: END, acked: true } } });
    const mine = runOf('l', T0 + 10_000, 2);
    const current = addQuickTimer(stateOf([long], { runs: { l: mine } }), 'Very long title of a protocol... step 1 (other run)', 60, T0);
    const merged = mergeLate(current, stateOf([long], { runs: { l: theirs } }), T0 + 20_000);
    expect(merged.state.quickTimers.map((q) => q.label)).toEqual(['Very long title of a protocol... step 1 (other run)', 'Very long title of a protocol... step 1 (other run) (2)']);
  });

  it('adds nothing a second time when the same saved data arrives again: no second record, no second timer', () => {
    const saved = savedState(savedRun());
    const once = normalize(mergeLate(page(runOf(id, T0 + 10_000, 3)), saved, T0 + 20_000).state);
    const again = mergeLate(once, saved, T0 + 25_000);
    const twice = normalize(again.state);
    expect(twice.history[id]).toHaveLength(1);
    expect(twice.quickTimers).toHaveLength(1);
    expect(twice.runs[id].startedAt).toBe(T0 + 10_000);
    expect(again.carried).toEqual([]);
    expect(statuses(twice)).toEqual(['done']);
  });
});

/* ---------- wiring-1 / wiring-8: a tap acts only on what the glasses show ---------- */

type DisplayModule = typeof import('../src/glasses/display');
type QueueModule = typeof import('../src/glasses/queue');

const text = (name: string, y: number, content: string, capture = false): Box => ({ type: 'text', name, x: 0, y, w: 576, h: 40, content, color: 4, capture });

/** Glasses that take every call, after `delay` ms; `hang` makes them stop answering. */
function fakeGlasses() {
  const glasses = { delay: 0, hang: false, refuse: false, log: [] as string[], boxes: new Map<string, string>() };
  const call = (name: string, ok: unknown, refused: unknown) => async (data: any) => {
    glasses.log.push(name === 'upgrade' ? `upgrade:${data.containerName}` : name);
    if (glasses.hang) return new Promise<never>(() => undefined);
    if (glasses.delay) await new Promise((done) => setTimeout(done, glasses.delay));
    if (glasses.refuse) return refused;
    if (name === 'upgrade') glasses.boxes.set(data.containerName, data.content);
    else for (const box of data.textObject ?? []) glasses.boxes.set(box.containerName, box.content);
    return ok;
  };
  const bridge: any = {
    createStartUpPageContainer: call('create', 0, 1),
    rebuildPageContainer: call('rebuild', true, false),
    textContainerUpgrade: call('upgrade', true, false),
    shutDownPageContainer: call('exit', true, false),
  };
  return { glasses, bridge };
}

const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('wiring-1: a tap while the glasses still show the previous step', () => {
  let GlassesDisplay: DisplayModule['GlassesDisplay'];

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    vi.resetModules();
    ({ GlassesDisplay } = await import('../src/glasses/display'));
  });

  /** The wiring of main.ts in small: a state, pages built from it, and taps that pass the guard or not. */
  function wiring(bridge: unknown) {
    const display = new GlassesDisplay(bridge as never);
    const guard = createShownGuard<Page, { step: number }>();
    let state = { step: 1 };
    const refresh = (): void => {
      const page: Page = { boxes: [text('count', 0, `${state.step}/10`), text('body', 40, `Step ${state.step}`, true), text('status', 80, `left ${Date.now()}`)] };
      guard.built(page, state);
      display.show(page);
    };
    const tap = (): boolean => {
      if (!guard.current(display.acting, state)) return false;
      state = { step: state.step + 1 };
      refresh();
      return true;
    };
    refresh();
    return { display, tap, refresh, step: () => state.step };
  }

  it('drops the second tap while the update for the first is on its way, and takes it once the glasses show the new step', async () => {
    const { glasses, bridge } = fakeGlasses();
    const app = wiring(bridge);
    await run(100);
    glasses.delay = 300; // three text updates: 900 ms until the glasses show step 2
    expect(app.tap()).toBe(true);
    await run(450);
    expect(glasses.boxes.get('count')).toBe('1/10'); // the glasses are still on step 1 in part
    expect(app.tap()).toBe(false);
    expect(app.step()).toBe(2);
    await run(600);
    expect(glasses.boxes.get('body')).toBe('Step 2');
    expect(app.tap()).toBe(true);
    expect(app.step()).toBe(3);
  });

  it('takes the tap as soon as the new step’s text and status are confirmed, while its number is still on its way', async () => {
    const { glasses, bridge } = fakeGlasses();
    const app = wiring(bridge);
    await run(100);
    glasses.delay = 300; // text at 300 ms, status at 600 ms, number at 900 ms
    expect(app.tap()).toBe(true);
    await run(350);
    expect(glasses.boxes.get('body')).toBe('Step 2'); // the new text is up, under the old step's status line
    expect(app.tap()).toBe(false);
    await run(300);
    expect(glasses.log.slice(-3)).toEqual(['upgrade:body', 'upgrade:status', 'upgrade:count']);
    expect(glasses.boxes.get('count')).toBe('1/10'); // the number is still the old one
    expect(app.display.confirmed).not.toBe(app.display.acting);
    expect(app.tap()).toBe(true);
    expect(app.step()).toBe(3);
  });

  it('drops taps for as long as an update does not get through, however long that takes', async () => {
    const { glasses, bridge } = fakeGlasses();
    const app = wiring(bridge);
    await run(100);
    glasses.hang = true;
    expect(app.tap()).toBe(true);
    for (const wait of [2000, 3000, 7000, 20_000]) {
      await run(wait);
      expect(app.tap()).toBe(false);
    }
    expect(app.step()).toBe(2);
    expect(glasses.boxes.get('body')).toBe('Step 1');
  });

  it('a countdown redraw in flight does not block a tap: it is built from the same state', async () => {
    const { glasses, bridge } = fakeGlasses();
    const app = wiring(bridge);
    await run(100);
    glasses.delay = 200;
    await run(1000);
    app.refresh(); // the half-second tick: only the status line changes
    await run(50);
    expect(app.display.settled).toBe(false);
    expect(app.tap()).toBe(true);
  });

  it('nothing counts as shown after invalidate() until the redraw has been taken (another copy drew, the link came back)', async () => {
    const { glasses, bridge } = fakeGlasses();
    const app = wiring(bridge);
    await run(100);
    glasses.delay = 300;
    app.display.invalidate();
    app.refresh();
    await run(100);
    expect(app.tap()).toBe(false);
    await run(400);
    expect(glasses.log.slice(-1)).toEqual(['rebuild']);
    expect(app.tap()).toBe(true);
  });

  it('acts() names the gestures that are held back: tap and row tap, not swipes or double-tap', () => {
    expect(acts({ type: 'tap' })).toBe(true);
    expect(acts({ type: 'select', index: 2 })).toBe(true);
    expect([{ type: 'up' }, { type: 'down' }, { type: 'double' }, { type: 'menu', id: 1 }].some((g) => acts(g as never))).toBe(false);
  });
});

/* ---------- wiring-9 / wiring-15 ---------- */

describe('wiring-9 and wiring-15: a tap that was the first half of another gesture', () => {
  it('gives the state from before the tap when a double-tap follows within 500 ms', () => {
    const undo = createTapUndo<string>();
    undo.note({ type: 'tap' }, 'step 1', 'step 2', 1000);
    expect(undo.takeBack('double', 'step 2', 1000 + TAKE_BACK_MS.double - 1)).toBe('step 1');
    // Used up: an echo of the double-tap takes nothing back a second time.
    expect(undo.takeBack('double', 'step 1', 1400)).toBeUndefined();
  });

  it('leaves a tap alone when the double-tap comes later than that: two separate gestures', () => {
    const undo = createTapUndo<string>();
    undo.note({ type: 'tap' }, 'step 1', 'step 2', 1000);
    expect(undo.takeBack('double', 'step 2', 1000 + TAKE_BACK_MS.double)).toBeUndefined();
  });

  it('takes a row tap back too, also for the long press that opens the glasses menu', () => {
    const undo = createTapUndo<string>();
    undo.note({ type: 'select', index: 0 }, 'new timer list', 'timer started', 1000);
    expect(undo.takeBack('menu', 'timer started', 1300)).toBe('new timer list');
    undo.note({ type: 'select', index: 0 }, 'new timer list', 'timer started', 5000);
    expect(undo.takeBack('double', 'timer started', 5250)).toBe('new timer list');
  });

  it('takes nothing back when the state has moved on since the tap, or the tap changed nothing', () => {
    const undo = createTapUndo<string>();
    undo.note({ type: 'tap' }, 'a', 'b', 1000);
    expect(undo.takeBack('double', 'c', 1100)).toBeUndefined(); // a timer ended in between
    undo.note({ type: 'tap' }, 'a', 'a', 2000);
    expect(undo.takeBack('double', 'a', 2100)).toBeUndefined();
  });

  it('forgets the tap once another gesture has been applied', () => {
    const undo = createTapUndo<string>();
    undo.note({ type: 'tap' }, 'a', 'b', 1000);
    undo.note({ type: 'down' }, 'b', 'c', 1100);
    expect(undo.takeBack('menu', 'c', 1200)).toBeUndefined();
  });

  it('on a real run: tap (step checked off), then the double-tap 250 ms later opens the menu with the step not checked off', () => {
    const p = protocol('wt');
    let state = stateOf([p], { runs: { wt: runOf('wt', T0, 0) }, screen: { kind: 'step', protocolId: 'wt', page: 0 } });
    const undo = createTapUndo<AppState>();
    const apply = (gesture: { type: 'tap' } | { type: 'double' }, at: number): void => {
      if (gesture.type === 'double') state = undo.takeBack('double', state, at) ?? state;
      const next = reduceGesture(state, gesture, at);
      undo.note(gesture, state, next, at);
      state = next;
    };
    apply({ type: 'tap' }, T0 + 5000);
    expect(state.runs.wt.done[0]).toBeDefined();
    apply({ type: 'double' }, T0 + 5250);
    expect(state.screen.kind).toBe('menu');
    expect(state.runs.wt.done[0]).toBeUndefined();
    expect(state.runs.wt.stepIndex).toBe(0);
    expect(state.runs.wt.events.map((event) => event.kind)).toEqual(['started']);
  });
});

/* ---------- wiring-2 / wiring-3: which copy owns the glasses ---------- */

describe('wiring-2 and wiring-3: which copy of the page drives the glasses', () => {
  it('a copy on its own is the owner from the start and stays it, visible or not', () => {
    const own = createOwnership();
    expect(own.state).toBe('owner');
    expect(own.active).toBe(true);
    for (let i = 0; i < 10; i++) expect(own.quiet()).toBe(false); // polls that find nothing change nothing
    expect(own.state).toBe('owner');
    expect(own.clockFor(5000)).toBe(5000); // timers end on time
  });

  it('turns passive when storage held another copy’s newer state: no drawing, no clock duties', () => {
    const own = createOwnership();
    own.superseded();
    expect(own.state).toBe('passive');
    expect(own.active).toBe(false);
  });

  it('takes the glasses back when their input arrives here, and reports that they need a fresh draw', () => {
    const own = createOwnership();
    expect(own.claim(1000)).toBe(false); // was the owner anyway
    own.superseded();
    expect(own.claim(2000)).toBe(true);
    expect(own.state).toBe('owner');
    expect(own.active).toBe(true);
  });

  it('after several polls that find nothing newer the other copy is taken to be gone: active again, but not sure', () => {
    const own = createOwnership();
    own.superseded();
    for (let i = 1; i < QUIET_POLLS; i++) expect(own.quiet()).toBe(false);
    expect(own.active).toBe(false);
    expect(own.quiet()).toBe(true);
    expect(own.state).toBe('unsure');
    expect(own.active).toBe(true);
    // It lets a timer end lie for a moment, so the owner, if there is one, handles and saves it first.
    expect(own.clockFor(10_000)).toBe(10_000 - DEFER_MS);
  });

  it('a new write by the other copy starts the count of quiet polls again', () => {
    const own = createOwnership();
    own.superseded();
    own.quiet();
    own.quiet();
    own.quiet();
    own.superseded();
    expect(own.quiet()).toBe(false);
    expect(own.state).toBe('passive');
  });

  it('looks in storage every 3 s while untouched; an owner that is being touched does not', () => {
    const own = createOwnership();
    own.polled(0);
    expect(own.pollDue(POLL_MS - 1)).toBe(false);
    expect(own.pollDue(POLL_MS)).toBe(true);
    own.polled(POLL_MS);
    own.claim(POLL_MS + 2000); // a tap
    expect(own.pollDue(2 * POLL_MS)).toBe(false);
    expect(own.pollDue(2 * POLL_MS + 2000)).toBe(true);
    // A passive copy keeps following the other one whatever happens here.
    own.superseded();
    own.polled(10_000);
    expect(own.pollDue(10_000 + POLL_MS)).toBe(true);
  });

  it('an unsure copy looks in storage before it ends a timer, and does not wait for an answer for ever', () => {
    const at = { now: 100_000, lookedAt: 90_000, dueSince: 0 };
    expect(clockDuty({ ...at, state: 'owner' })).toBe('act');
    expect(clockDuty({ ...at, state: 'unsure' })).toBe('look');
    // The look came back just now without anything newer: go ahead.
    expect(clockDuty({ ...at, state: 'unsure', lookedAt: 99_500 })).toBe('act');
    // Storage does not answer: the timer must not lie because of that.
    expect(clockDuty({ ...at, state: 'unsure', dueSince: 100_000 - LOOK_LIMIT_MS + 1 })).toBe('look');
    expect(clockDuty({ ...at, state: 'unsure', dueSince: 100_000 - LOOK_LIMIT_MS })).toBe('act');
  });

  it('notices that the page was frozen: more than 2 s since the last half-second tick', () => {
    expect(wokeUp(10_000, 10_500)).toBe(false);
    expect(wokeUp(10_000, 11_000)).toBe(false); // a throttled page still ticks once a second
    expect(wokeUp(10_000, 50_000)).toBe(true);
  });
});

describe('two live copies: a superseded copy stays quiet while the driving copy’s heartbeat is fresh', () => {
  it('stays passive however many looks find nothing newer, as long as the other copy’s heartbeat is fresh', () => {
    const own = createOwnership();
    own.superseded();
    // A 30 min incubation: nothing is saved, the looks find nothing newer, the heartbeat keeps coming.
    for (let i = 0; i < 600; i++) expect(own.quiet(true)).toBe(false);
    expect(own.state).toBe('passive');
    expect(own.active).toBe(false);
  });

  it('becomes unsure at the first look after the heartbeat went stale (the quiet looks before it count)', () => {
    const own = createOwnership();
    own.superseded();
    for (let i = 0; i < 10; i++) own.quiet(true);
    expect(own.quiet(false)).toBe(true);
    expect(own.state).toBe('unsure');
  });

  it('without a heartbeat it is as before: unsure after four looks that find nothing newer', () => {
    const own = createOwnership();
    own.superseded();
    for (let i = 1; i < QUIET_POLLS; i++) expect(own.quiet(false)).toBe(false);
    expect(own.quiet(false)).toBe(true);
  });

  it('an unsure copy that sees the other copy’s fresh heartbeat goes quiet again, and takes up the clock again when it stops', () => {
    const own = createOwnership();
    own.superseded();
    for (let i = 0; i < QUIET_POLLS; i++) own.quiet(false);
    expect(own.state).toBe('unsure');
    expect(own.quiet(true)).toBe(false);
    expect(own.state).toBe('passive');
    expect(own.quiet(true)).toBe(false);
    expect(own.quiet(false)).toBe(true);
    expect(own.state).toBe('unsure');
  });

  it('a heartbeat changes nothing for the owner: a single copy never turns passive by it', () => {
    const own = createOwnership();
    expect(own.quiet(true)).toBe(false);
    expect(own.quiet(false)).toBe(false);
    expect(own.state).toBe('owner');
  });

  it('a heartbeat counts as fresh for 30 s; one from a clock that was set back does not count for ever', () => {
    expect(heartbeatFresh(undefined)).toBe(false);
    expect(heartbeatFresh(0)).toBe(true);
    expect(heartbeatFresh(BEAT_FRESH_MS - 1)).toBe(true);
    expect(heartbeatFresh(BEAT_FRESH_MS)).toBe(false);
    expect(heartbeatFresh(-2000)).toBe(true); // written a moment "ahead": two clocks read a few ms apart, a slow call
    expect(heartbeatFresh(-3_600_000)).toBe(false);
    expect(BEAT_MS * 3).toBeLessThanOrEqual(BEAT_FRESH_MS); // two beats may be lost before the other copy stirs
  });

  it('a waiting copy reads the heartbeat only when the last one it saw is about to go stale, not at every look', () => {
    const watch = createBeatWatch();
    const reads: number[] = [];
    let aliveAt40 = false;
    // The driving copy beats every 10 s; the waiting copy looks every 3 s for a minute.
    for (let t = 0; t <= 60_000; t += 3000) {
      if (!watch.alive(T0 + t)) {
        reads.push(t);
        watch.saw(T0 + t, t % 10_000); // the age of the newest beat at that moment
      }
      if (t === 39_000) aliveAt40 = watch.alive(T0 + t);
    }
    expect(reads).toEqual([0, 30_000, 60_000]);
    expect(aliveAt40).toBe(true);
    // The driving copy stops (last beat at 60 s): taken for alive until 90 s, not longer, however the reads fall.
    const after: number[] = [];
    for (let t = 63_000; t <= 99_000; t += 3000) {
      if (!watch.alive(T0 + t)) watch.saw(T0 + t, t - 60_000);
      if (watch.alive(T0 + t)) after.push(t);
    }
    expect(after.at(-1)).toBe(87_000);
    // No heartbeat at all, or one that cannot be read: not alive, and asked for again at the next look.
    const none = createBeatWatch();
    none.saw(T0, undefined);
    expect(none.alive(T0)).toBe(false);
  });

  it('a timer end the driving copy has left unhandled ends the passive spell at once, whatever its heartbeat says', () => {
    const own = createOwnership();
    const watch = createBeatWatch();
    own.superseded();
    watch.saw(T0, 2000); // a heartbeat written at T0 - 2 s: alive until T0 + 28 s
    expect(own.quiet(watch.alive(T0 + 1000))).toBe(false);
    // The timer came due OVERDUE_MS ago and the state the other copy saves still shows it counting.
    expect(OVERDUE_MS).toBeLessThan(BEAT_FRESH_MS / 2);
    const now = T0 + 10_000;
    expect(own.overdue()).toBe(true);
    watch.distrust(now);
    expect(own.state).toBe('unsure');
    expect(own.clockFor(now)).toBe(now - DEFER_MS); // it still gives the other copy a moment, and looks first
    // The heartbeat it believed, read again, does not turn it passive again...
    watch.saw(now + 500, 12_500);
    expect(own.quiet(watch.alive(now + 500))).toBe(false);
    expect(own.state).toBe('unsure');
    // ...only one written after that moment does.
    watch.saw(now + 9000, 1000);
    expect(own.quiet(watch.alive(now + 9000))).toBe(false);
    expect(own.state).toBe('passive');
    // An owner, or a copy that is unsure already, is not touched by it.
    expect(createOwnership().overdue()).toBe(false);
  });

  it('the owner leaves its heartbeat every 10 s while a run is in progress or something counts, and at once after taking the glasses', () => {
    const beat = createBeat();
    const sent: number[] = [];
    const tickAt = (t: number, owner = true, busy = true): void => {
      if (beat.due(T0 + t, owner, busy)) sent.push(t);
    };
    for (let t = 0; t <= 30_000; t += 500) tickAt(t);
    expect(sent).toEqual([0, 10_000, 20_000, 30_000]);
    // Not while it is not the owner, and not while nothing is going on.
    sent.length = 0;
    for (let t = 30_500; t <= 60_000; t += 500) tickAt(t, t < 45_000 ? false : true, t < 45_000);
    expect(sent).toEqual([]);
    // Taking the glasses (their input arrives here): the next tick says so, without waiting out the 10 s.
    tickAt(61_000);
    tickAt(62_000);
    beat.now();
    tickAt(62_500);
    expect(sent).toEqual([61_000, 62_500]);
    // A tick that is throttled to every 3 s still gets one out every 12 s.
    sent.length = 0;
    for (let t = 63_000; t <= 100_000; t += 3000) tickAt(t);
    expect(sent).toEqual([75_000, 87_000, 99_000]);
  });

  it('after a change of its own the owner’s next heartbeat comes at once, but not more often than every 5 s', () => {
    const beat = createBeat();
    const sent: number[] = [];
    // A tap every second for 20 s.
    for (let t = 0; t <= 20_000; t += 500) {
      if (t % 1000 === 0) beat.soon(T0 + t);
      if (beat.due(T0 + t, true, true)) sent.push(t);
    }
    expect(sent).toEqual([0, 5000, 10_000, 15_000, 20_000]);
  });
});

describe('a single copy whose tick is throttled to more than 2 s apart', () => {
  it('holds timer ends for the look once per look: not armed again while the look of the tick before is still out', () => {
    const hold = createWakeHold(1500);
    // Storage hangs: the look started at the first wake is still out at the second and third.
    expect(hold.wake(T0, false)).toBe(true); // look now
    expect(hold.holding(T0 + 1000)).toBe(true);
    expect(hold.holding(T0 + 1500)).toBe(false); // not for long: storage may not answer
    expect(hold.wake(T0 + 3000, true)).toBe(false); // the earlier look is still out: no new hold
    expect(hold.holding(T0 + 3000)).toBe(false);
    expect(hold.wake(T0 + 6000, true)).toBe(false);
    expect(hold.holding(T0 + 6100)).toBe(false);
    // The look came back: the next wake holds and looks again.
    expect(hold.wake(T0 + 9000, false)).toBe(true);
    expect(hold.holding(T0 + 9100)).toBe(true);
    hold.done();
    expect(hold.holding(T0 + 9200)).toBe(false);
  });

  it('keeps the confirmed page on such a wake; only a real freeze, or a copy that was not the owner, draws afresh', () => {
    expect(redrawOnWake('owner', 2500)).toBe(false);
    expect(redrawOnWake('owner', 3000)).toBe(false);
    expect(redrawOnWake('owner', FROZEN_MS - 1)).toBe(false);
    // Frozen for real (the phone was locked): another copy may have drawn without this one ever learning of it.
    expect(redrawOnWake('owner', FROZEN_MS)).toBe(true);
    // A short freeze that follows normal half-second ticks is a freeze: another copy may have drawn.
    expect(redrawOnWake('owner', 7600, 500)).toBe(true);
    // The second long gap in a row is throttling: the page is kept.
    expect(redrawOnWake('owner', 3000, 3000)).toBe(false);
    expect(redrawOnWake('owner', 300_000)).toBe(true);
    expect(redrawOnWake('unsure', 2500)).toBe(true);
    expect(redrawOnWake('passive', 2500)).toBe(true);
  });
});

describe('wiring-2: an alert for one timer end is raised once', () => {
  const ended = (label: string, endedAt: number, extra: Record<string, unknown> = {}) => ({ label, timer: { status: 'done', round: 0, endedAt, ...extra } });

  it('does not announce the same end again when it comes up a second time (state taken over from storage)', () => {
    const log = createAlertLog();
    expect(log.fresh([ended('Wiring test step 3', T0)])).toHaveLength(1);
    expect(log.fresh([ended('Wiring test step 3', T0)])).toEqual([]);
  });

  it('still announces every different event: another timer, the next round, a later run, the limit passed', () => {
    const log = createAlertLog();
    const events = [
      ended('Wash', T0, { status: 'roundDone' }),
      ended('Wash', T0 + 60_000, { status: 'roundDone', round: 1 }),
      ended('Wash', T0 + 120_000, { round: 2 }),
      ended('Wash', T0 + 120_000, { round: 2, over: true }),
      ended('Spin', T0),
      ended('Wash', T0 + 86_400_000),
    ];
    expect(new Set(events.map(alertKey)).size).toBe(events.length);
    expect(events.flatMap((event) => log.fresh([event]))).toHaveLength(events.length);
  });

  it('does not grow without end', () => {
    const log = createAlertLog(3);
    for (let i = 0; i < 10; i++) log.fresh([ended('T', T0 + i)]);
    expect(log.fresh([ended('T', T0 + 9)])).toEqual([]); // recent ones are remembered
    expect(log.fresh([ended('T', T0)])).toHaveLength(1); // very old ones are not
  });
});

describe('wiring-7: a refused sensor start is tried again, but not hammered', () => {
  it('lets one attempt through per 5 s', () => {
    const pacer = createPacer(5000);
    const tries = [];
    for (let t = 0; t <= 20_000; t += 500) if (pacer.due(T0 + t)) tries.push(t);
    expect(tries).toEqual([0, 5000, 10_000, 15_000, 20_000]);
  });
});

/* ---------- wiring-6 / wiring-11: the call queue ---------- */

describe('wiring-6: a storage call does not hold up the screen', () => {
  let queue: QueueModule;
  const never = () => new Promise<never>(() => undefined);

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    vi.resetModules();
    queue = await import('../src/glasses/queue');
  });

  it('a screen update waiting behind a storage call that hangs goes out after 1.5 s; the storage call still has its 6 s', async () => {
    const started: string[] = [];
    let failedAt = 0;
    const write = queue.bridgeCall(never, queue.CALL_TIMEOUT_MS, 'storage').catch((error) => {
      failedAt = Date.now() - T0;
      return String(error);
    });
    await run(10);
    const draw = queue.bridgeCall(async () => {
      started.push(`draw@${Date.now() - T0}`);
      return 'drawn';
    });
    await run(queue.STORAGE_YIELD_MS);
    expect(await draw).toBe('drawn');
    expect(started).toEqual([`draw@${queue.STORAGE_YIELD_MS}`]);
    await run(queue.CALL_TIMEOUT_MS);
    expect(await write).toContain('timed out');
    expect(failedAt).toBe(queue.CALL_TIMEOUT_MS);
  });

  it('a screen update asked for when the storage call has already been out that long goes out at once', async () => {
    void queue.bridgeCall(never, queue.CALL_TIMEOUT_MS, 'storage').catch(() => undefined);
    await run(3000);
    let at = -1;
    const draw = queue.bridgeCall(async () => {
      at = Date.now() - T0;
      return 'drawn';
    });
    await run(0);
    expect(await draw).toBe('drawn');
    expect(at).toBe(3000);
  });

  it('a storage call that answers in time keeps the link to itself: no overlap in normal use', async () => {
    const log: string[] = [];
    const slow = (name: string, ms: number) => async () => {
      log.push(`${name} start`);
      await new Promise((done) => setTimeout(done, ms));
      log.push(`${name} end`);
    };
    const write = queue.bridgeCall(slow('write', 800), queue.CALL_TIMEOUT_MS, 'storage');
    await run(10);
    const draw = queue.bridgeCall(slow('draw', 100));
    await run(2000);
    await Promise.all([write, draw]);
    expect(log).toEqual(['write start', 'write end', 'draw start', 'draw end']);
  });

  it('does not send a second storage call on top of one that is still out', async () => {
    const started: string[] = [];
    void queue.bridgeCall(never, queue.CALL_TIMEOUT_MS, 'storage').catch(() => undefined);
    await run(10);
    const draw = queue.bridgeCall(async () => 'drawn');
    const read = queue.bridgeCall(async () => {
      started.push(`read@${Date.now() - T0}`);
      return 'value';
    }, queue.CALL_TIMEOUT_MS, 'storage');
    await run(3000);
    expect(await draw).toBe('drawn'); // the link was handed on to the glasses
    expect(started).toEqual([]); // but not to more storage
    await run(3000);
    expect(await read).toBe('value');
    expect(started).toEqual([`read@${queue.CALL_TIMEOUT_MS}`]);
  });

  it('a waiting screen update goes ahead of waiting storage calls', async () => {
    const order: string[] = [];
    const call = (name: string) => async () => void order.push(name);
    const all = [
      queue.bridgeCall(call('save library'), queue.CALL_TIMEOUT_MS, 'storage'),
      queue.bridgeCall(call('save session'), queue.CALL_TIMEOUT_MS, 'storage'),
      queue.bridgeCall(call('draw')),
    ];
    await run(10);
    await Promise.all(all);
    expect(order).toEqual(['draw', 'save library', 'save session']);
  });
});

describe('wiring-11: the glasses catch up soon after a stalled link answers again', () => {
  let queue: QueueModule;
  const never = () => new Promise<never>(() => undefined);

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    vi.resetModules();
    queue = await import('../src/glasses/queue');
  });

  /** Two calls that never answer: the lane is held from 12 s on. */
  const stall = async (): Promise<void> => {
    void queue.bridgeCall(never).catch(() => undefined);
    void queue.bridgeCall(never).catch(() => undefined);
    await run(2 * queue.CALL_TIMEOUT_MS);
  };

  it('a call made after the link is back goes out one time limit after the hold began, not 24 s later', async () => {
    await stall();
    await run(3000); // 15 s: the link works again, the display retries
    let at = -1;
    const redraw = queue.bridgeCall(async () => {
      at = Date.now() - T0;
      return true;
    });
    await run(60_000);
    expect(await redraw).toBe(true);
    expect(at).toBe(3 * queue.CALL_TIMEOUT_MS); // before the fix: 36 s
  });

  it('once that probe is answered nothing is held back any more', async () => {
    await stall();
    const order: number[] = [];
    const calls = [1, 2, 3].map((n) => queue.bridgeCall(async () => void order.push(n)));
    await run(queue.CALL_TIMEOUT_MS);
    await Promise.all(calls);
    expect(order).toEqual([1, 2, 3]);
  });

  it('while the link stays dead only one call goes out per time limit, each given up after its own limit', async () => {
    await stall();
    const started: number[] = [];
    const hang = () => {
      started.push(Date.now() - T0);
      return never();
    };
    for (let i = 0; i < 5; i++) void queue.bridgeCall(hang).catch(() => undefined);
    await run(60_000);
    expect(started).toEqual([18_000, 30_000, 42_000, 54_000, 66_000]);
  });

  it('linkIsBack() lets the waiting call out at once (the glasses reported connected, or came to the foreground)', async () => {
    await stall();
    let at = -1;
    const redraw = queue.bridgeCall(async () => {
      at = Date.now() - T0;
      return true;
    });
    await run(500);
    expect(at).toBe(-1);
    queue.linkIsBack();
    await run(0);
    expect(await redraw).toBe(true);
    expect(at).toBe(12_500);
  });
});
