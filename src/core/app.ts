import { materialPages, stepPages } from '../glasses/pages';
import { formatDuration } from './duration';
import type { AppState, Gesture, Protocol, Run, RunEvent, Screen, Step, TimerState } from './types';

/** Things a list row or contextual-menu entry can do. */
export type Act =
  | { t: 'open'; id: string }
  | { t: 'page'; delta: number }
  | { t: 'start' }
  | { t: 'resume' }
  | { t: 'steps' }
  | { t: 'materials' }
  | { t: 'jump'; index: number }
  | { t: 'next' }
  | { t: 'prev' }
  | { t: 'timerStart' }
  | { t: 'timerExtend' }
  | { t: 'timerReset' }
  | { t: 'askRestart' }
  | { t: 'restart' }
  | { t: 'menu' }
  | { t: 'library' };

export interface Item {
  label: string;
  act: Act;
}

export const LIBRARY_PAGE_SIZE = 16;
export const STEPS_PAGE_SIZE = 16;
export const EXTEND_SECONDS = 60;

/* ---------- selectors ---------- */

export function getProtocol(state: AppState, id: string): Protocol | undefined {
  return state.protocols.find((p) => p.id === id);
}

export function activeRun(state: AppState, id: string): Run | undefined {
  const run = state.runs[id];
  return run && run.finishedAt === undefined ? run : undefined;
}

export function doneCount(run: Run, protocol: Protocol): number {
  return protocol.steps.reduce((n, _step, i) => n + (run.done[i] !== undefined ? 1 : 0), 0);
}

export function remainingSeconds(timer: TimerState, now: number): number {
  return timer.status === 'running' && timer.endsAt !== undefined ? Math.max(0, (timer.endsAt - now) / 1000) : 0;
}

export interface TimerRef {
  protocol: Protocol;
  stepIndex: number;
  step: Step;
  timer: TimerState;
}

/** Every timer that is running or finished-but-not-yet-seen, soonest first. */
export function liveTimers(state: AppState): TimerRef[] {
  const out: TimerRef[] = [];
  for (const protocol of state.protocols) {
    const run = activeRun(state, protocol.id);
    if (!run) continue;
    for (const [key, timer] of Object.entries(run.timers)) {
      const stepIndex = Number(key);
      const step = protocol.steps[stepIndex];
      if (!step) continue;
      if (timer.status === 'running' || !timer.acked) out.push({ protocol, stepIndex, step, timer });
    }
  }
  return out.sort((a, b) => {
    const rank = (r: TimerRef) => (r.timer.status === 'running' ? 1 : 0);
    return rank(a) - rank(b) || (a.timer.endsAt ?? 0) - (b.timer.endsAt ?? 0);
  });
}

export function anyTimerRunning(state: AppState): boolean {
  return Object.values(state.runs).some(
    (run) => run.finishedAt === undefined && Object.values(run.timers).some((t) => t.status === 'running'),
  );
}

/** Whether the display changes with the clock alone (countdowns, pulsing "time's up" lines). */
export function needsRefresh(state: AppState): boolean {
  if (liveTimers(state).length > 0) return true;
  const screen = state.screen;
  if (screen.kind !== 'step') return false;
  const run = activeRun(state, screen.protocolId);
  const timer = run?.timers[run.stepIndex];
  return !!run && !!timer && timer.status !== 'running' && run.done[run.stepIndex] === undefined;
}

/** Rows shown on the current list screen (empty for text screens). */
export function screenItems(state: AppState): Item[] {
  const screen = state.screen;
  switch (screen.kind) {
    case 'library': {
      const total = state.protocols.length;
      const start = screen.page * LIBRARY_PAGE_SIZE;
      const items: Item[] = [];
      if (screen.page > 0) items.push({ label: '▲ Previous protocols', act: { t: 'page', delta: -1 } });
      for (const protocol of state.protocols.slice(start, start + LIBRARY_PAGE_SIZE)) {
        const run = activeRun(state, protocol.id);
        const label = run
          ? `▶ ${protocol.title} · ${run.stepIndex + 1}/${protocol.steps.length}`
          : protocol.title;
        items.push({ label, act: { t: 'open', id: protocol.id } });
      }
      if (start + LIBRARY_PAGE_SIZE < total) items.push({ label: '▼ More protocols', act: { t: 'page', delta: 1 } });
      return items;
    }
    case 'menu': {
      const protocol = getProtocol(state, screen.protocolId);
      if (!protocol) return [{ label: '◀ Library', act: { t: 'library' } }];
      const run = activeRun(state, protocol.id);
      const items: Item[] = [];
      const count = protocol.steps.length;
      if (run) {
        items.push({ label: `▶ Resume · step ${run.stepIndex + 1}/${count}`, act: { t: 'resume' } });
        items.push({ label: 'Jump to step…', act: { t: 'steps' } });
        if (protocol.materials.length) items.push({ label: `Materials (${protocol.materials.length})`, act: { t: 'materials' } });
        const timer = run.timers[run.stepIndex];
        if (timer?.status === 'running') items.push({ label: 'Timer +1 min', act: { t: 'timerExtend' } });
        if (timer) items.push({ label: 'Reset timer', act: { t: 'timerReset' } });
        items.push({ label: 'Restart from step 1', act: { t: 'askRestart' } });
      } else {
        const again = state.runs[protocol.id]?.finishedAt !== undefined;
        if (count) items.push({ label: again ? '▶ Start again' : '▶ Start', act: { t: 'start' } });
        if (count) items.push({ label: `Steps (${count})`, act: { t: 'steps' } });
        if (protocol.materials.length) items.push({ label: `Materials (${protocol.materials.length})`, act: { t: 'materials' } });
      }
      items.push({ label: '◀ Library', act: { t: 'library' } });
      return items;
    }
    case 'steps': {
      const protocol = getProtocol(state, screen.protocolId);
      if (!protocol) return [{ label: '◀ Library', act: { t: 'library' } }];
      const run = activeRun(state, protocol.id);
      const start = screen.page * STEPS_PAGE_SIZE;
      const items: Item[] = [];
      if (screen.page > 0) items.push({ label: '▲ Earlier steps', act: { t: 'page', delta: -1 } });
      protocol.steps.slice(start, start + STEPS_PAGE_SIZE).forEach((step, offset) => {
        const index = start + offset;
        const mark = run?.done[index] !== undefined ? '■' : run?.stepIndex === index ? '▶' : '□';
        items.push({ label: `${mark} ${index + 1}. ${step.text}`, act: { t: 'jump', index } });
      });
      if (start + STEPS_PAGE_SIZE < protocol.steps.length) items.push({ label: '▼ Later steps', act: { t: 'page', delta: 1 } });
      return items;
    }
    case 'confirmRestart':
      return [
        { label: '◀ Keep going', act: { t: 'menu' } },
        { label: 'Yes, restart from step 1', act: { t: 'restart' } },
      ];
    default:
      return [];
  }
}

/** Contextual-menu entries on the step screen. Kept constant so the page never needs a rebuild for it. */
export const STEP_MENU: { id: number; label: string; act: Act }[] = [
  { id: 1, label: 'Next step', act: { t: 'next' } },
  { id: 2, label: 'Previous step', act: { t: 'prev' } },
  { id: 3, label: 'Start timer', act: { t: 'timerStart' } },
  { id: 4, label: 'Timer +1 min', act: { t: 'timerExtend' } },
  { id: 5, label: 'Reset timer', act: { t: 'timerReset' } },
  { id: 6, label: 'Step list', act: { t: 'steps' } },
  { id: 7, label: 'Protocol menu', act: { t: 'menu' } },
];

/* ---------- state construction ---------- */

export function initialState(protocols: Protocol[]): AppState {
  return { protocols, runs: {}, screen: { kind: 'library', page: 0 } };
}

/** Makes loaded/edited state self-consistent: drops runs of deleted protocols, clamps indices. */
export function normalize(state: AppState): AppState {
  const ids = new Set(state.protocols.map((p) => p.id));
  const runs: Record<string, Run> = {};
  for (const [id, run] of Object.entries(state.runs)) {
    const protocol = getProtocol(state, id);
    if (!protocol || !ids.has(id) || protocol.steps.length === 0) continue;
    const last = protocol.steps.length - 1;
    const timers: Record<number, TimerState> = {};
    for (const [key, timer] of Object.entries(run.timers)) {
      const index = Number(key);
      if (index <= last && protocol.steps[index].timer) timers[index] = timer;
    }
    runs[id] = { ...run, stepIndex: Math.min(Math.max(run.stepIndex, 0), last), timers };
  }

  let screen: Screen = state.screen;
  if (screen.kind !== 'library') {
    const protocol = getProtocol(state, screen.protocolId);
    const run = protocol && runs[protocol.id];
    const running = run && run.finishedAt === undefined;
    if (!protocol) screen = { kind: 'library', page: 0 };
    else if (screen.kind === 'step' && !running) screen = { kind: 'menu', protocolId: protocol.id };
    else if (screen.kind === 'step' && run) {
      const pages = stepPages(protocol.steps[run.stepIndex]).length;
      screen = { ...screen, page: Math.min(screen.page, pages - 1) };
    } else if (screen.kind === 'finished' && !run) screen = { kind: 'menu', protocolId: protocol.id };
    else if (screen.kind === 'confirmRestart' && !running) screen = { kind: 'menu', protocolId: protocol.id };
    else if (screen.kind === 'steps') {
      const maxPage = Math.max(0, Math.ceil(protocol.steps.length / STEPS_PAGE_SIZE) - 1);
      screen = { ...screen, page: Math.min(screen.page, maxPage) };
    } else if (screen.kind === 'materials') {
      screen = { ...screen, page: Math.min(screen.page, materialPages(protocol).length - 1) };
    }
  } else {
    const maxPage = Math.max(0, Math.ceil(state.protocols.length / LIBRARY_PAGE_SIZE) - 1);
    screen = { kind: 'library', page: Math.min(Math.max(screen.page, 0), maxPage) };
  }
  return ackVisible({ ...state, runs, screen });
}

/* ---------- run helpers ---------- */

function withRun(state: AppState, run: Run): AppState {
  return { ...state, runs: { ...state.runs, [run.protocolId]: run } };
}

function log(run: Run, t: number, step: number, kind: RunEvent['kind'], info?: string): Run {
  const event: RunEvent = info === undefined ? { t, step, kind } : { t, step, kind, info };
  return { ...run, events: [...run.events, event] };
}

function newRun(protocolId: string, now: number, stepIndex = 0): Run {
  return {
    protocolId,
    startedAt: now,
    stepIndex,
    done: {},
    timers: {},
    events: [{ t: now, step: stepIndex, kind: 'started' }],
  };
}

function startTimer(run: Run, step: Step, index: number, round: number, now: number): Run {
  if (!step.timer) return run;
  const timer: TimerState = { status: 'running', round, endsAt: now + step.timer.seconds * 1000, acked: true };
  const info = step.timer.rounds > 1 ? `round ${round + 1}/${step.timer.rounds}` : formatDuration(step.timer.seconds);
  return log({ ...run, timers: { ...run.timers, [index]: timer } }, now, index, 'timer-start', info);
}

function goToStep(state: AppState, run: Run, index: number): AppState {
  return ackVisible({
    ...withRun(state, { ...run, stepIndex: index }),
    screen: { kind: 'step', protocolId: run.protocolId, page: 0 },
  });
}

function finishRun(state: AppState, run: Run, now: number): AppState {
  const finished = log({ ...run, finishedAt: now }, now, run.stepIndex, 'finished');
  return { ...withRun(state, finished), screen: { kind: 'finished', protocolId: run.protocolId } };
}

/** Marks finished timers on the step being viewed as seen. */
function ackVisible(state: AppState): AppState {
  const screen = state.screen;
  if (screen.kind !== 'step') return state;
  const run = state.runs[screen.protocolId];
  const timer = run?.timers[run.stepIndex];
  if (!run || !timer || timer.acked) return state;
  return withRun(state, { ...run, timers: { ...run.timers, [run.stepIndex]: { ...timer, acked: true } } });
}

/* ---------- actions ---------- */

/** Opens a protocol: straight to the current step if a run is in progress, else its menu. */
export function openProtocol(state: AppState, id: string): AppState {
  const protocol = getProtocol(state, id);
  if (!protocol) return state;
  const run = activeRun(state, id);
  if (run) return goToStep(state, run, run.stepIndex);
  return { ...state, screen: { kind: 'menu', protocolId: id } };
}

export function applyAct(state: AppState, act: Act, now: number): AppState {
  const screen = state.screen;
  if (act.t === 'library') return { ...state, screen: { kind: 'library', page: 0 } };
  if (act.t === 'open') return openProtocol(state, act.id);
  if (act.t === 'page') {
    if (screen.kind === 'library' || screen.kind === 'steps' || screen.kind === 'materials') {
      return normalize({ ...state, screen: { ...screen, page: Math.max(0, screen.page + act.delta) } });
    }
    return state;
  }
  if (screen.kind === 'library') return state;

  const protocol = getProtocol(state, screen.protocolId);
  if (!protocol) return { ...state, screen: { kind: 'library', page: 0 } };
  const id = protocol.id;
  const run = activeRun(state, id);

  switch (act.t) {
    case 'menu':
      return { ...state, screen: { kind: 'menu', protocolId: id } };
    case 'start':
    case 'restart':
      if (!protocol.steps.length) return state;
      return goToStep(state, newRun(id, now), 0);
    case 'resume':
      return run ? goToStep(state, run, run.stepIndex) : state;
    case 'steps': {
      const page = run ? Math.floor(run.stepIndex / STEPS_PAGE_SIZE) : 0;
      return { ...state, screen: { kind: 'steps', protocolId: id, page } };
    }
    case 'materials':
      return { ...state, screen: { kind: 'materials', protocolId: id, page: 0 } };
    case 'askRestart':
      return run ? { ...state, screen: { kind: 'confirmRestart', protocolId: id } } : state;
    case 'jump': {
      if (act.index < 0 || act.index >= protocol.steps.length) return state;
      const base = run ?? newRun(id, now, act.index);
      const moved = run && run.stepIndex !== act.index ? log(base, now, act.index, 'jump') : base;
      return goToStep(state, moved, act.index);
    }
    case 'next':
      if (!run || run.stepIndex >= protocol.steps.length - 1) return state;
      return goToStep(state, run, run.stepIndex + 1);
    case 'prev':
      if (!run || run.stepIndex <= 0) return state;
      return goToStep(state, run, run.stepIndex - 1);
    case 'timerStart': {
      if (!run) return state;
      const step = protocol.steps[run.stepIndex];
      const timer = run.timers[run.stepIndex];
      if (!step.timer || timer?.status === 'running') return state;
      const round = timer?.status === 'roundDone' ? timer.round + 1 : 0;
      return withRun(state, startTimer(run, step, run.stepIndex, round, now));
    }
    case 'timerExtend': {
      const timer = run?.timers[run.stepIndex];
      if (!run || timer?.status !== 'running' || timer.endsAt === undefined) return state;
      const extended: TimerState = { ...timer, endsAt: Math.max(timer.endsAt, now) + EXTEND_SECONDS * 1000 };
      const next = log({ ...run, timers: { ...run.timers, [run.stepIndex]: extended } }, now, run.stepIndex, 'timer-extend', '+1 min');
      return withRun(state, next);
    }
    case 'timerReset': {
      if (!run || !run.timers[run.stepIndex]) return state;
      const timers = { ...run.timers };
      delete timers[run.stepIndex];
      return withRun(state, log({ ...run, timers }, now, run.stepIndex, 'timer-reset'));
    }
  }
}

/** The main action on a step: start its timer, or check it off and move on. */
function tapStep(state: AppState, protocol: Protocol, run: Run, now: number): AppState {
  const index = run.stepIndex;
  const step = protocol.steps[index];
  const timer = run.timers[index];
  const isLast = index >= protocol.steps.length - 1;

  if (step.timer) {
    if (!timer) return withRun(state, startTimer(run, step, index, 0, now));
    if (timer.status === 'roundDone') return withRun(state, startTimer(run, step, index, timer.round + 1, now));
    if (timer.status === 'running') {
      // Timer keeps counting in the background; just look ahead.
      return isLast ? state : goToStep(state, run, index + 1);
    }
  }

  const checked = log({ ...run, done: { ...run.done, [index]: now } }, now, index, 'step-done');
  return isLast ? finishRun(state, checked, now) : goToStep(state, checked, index + 1);
}

/** Handles one input from the glasses (or the phone preview). */
export function reduceGesture(state: AppState, gesture: Gesture, now: number): AppState {
  const screen = state.screen;

  if (gesture.type === 'select') {
    const item = screenItems(state)[gesture.index];
    return item ? applyAct(state, item.act, now) : state;
  }
  if (gesture.type === 'menu') {
    if (screen.kind !== 'step') return state;
    const entry = STEP_MENU.find((m) => m.id === gesture.id);
    return entry ? applyAct(state, entry.act, now) : state;
  }

  if (screen.kind === 'library') return state; // double-tap on the library is handled by the host (exit prompt)

  const protocol = getProtocol(state, screen.protocolId);
  if (!protocol) return { ...state, screen: { kind: 'library', page: 0 } };
  const id = protocol.id;

  switch (screen.kind) {
    case 'step': {
      const run = activeRun(state, id);
      if (!run) return { ...state, screen: { kind: 'menu', protocolId: id } };
      const pages = stepPages(protocol.steps[run.stepIndex]).length;
      if (gesture.type === 'double') return { ...state, screen: { kind: 'menu', protocolId: id } };
      if (gesture.type === 'down') {
        if (screen.page < pages - 1) return { ...state, screen: { ...screen, page: screen.page + 1 } };
        return applyAct(state, { t: 'next' }, now);
      }
      if (gesture.type === 'up') {
        if (screen.page > 0) return { ...state, screen: { ...screen, page: screen.page - 1 } };
        return applyAct(state, { t: 'prev' }, now);
      }
      return tapStep(state, protocol, run, now);
    }
    case 'materials': {
      const pages = materialPages(protocol).length;
      if (gesture.type === 'down' && screen.page < pages - 1) return { ...state, screen: { ...screen, page: screen.page + 1 } };
      if (gesture.type === 'up' && screen.page > 0) return { ...state, screen: { ...screen, page: screen.page - 1 } };
      if (gesture.type === 'tap' || gesture.type === 'double') return { ...state, screen: { kind: 'menu', protocolId: id } };
      return state;
    }
    case 'finished':
      if (gesture.type === 'tap') return { ...state, screen: { kind: 'library', page: 0 } };
      if (gesture.type === 'double') return { ...state, screen: { kind: 'menu', protocolId: id } };
      return state;
    case 'menu':
      return gesture.type === 'double' ? { ...state, screen: { kind: 'library', page: 0 } } : state;
    case 'steps':
    case 'confirmRestart':
      return gesture.type === 'double' ? { ...state, screen: { kind: 'menu', protocolId: id } } : state;
  }
}

/** Advances timers to `now`. Returns the same state object when nothing changed. */
export function tick(state: AppState, now: number): { state: AppState; finished: TimerRef[] } {
  const finished: TimerRef[] = [];
  let next = state;
  for (const protocol of state.protocols) {
    let run = activeRun(next, protocol.id);
    if (!run) continue;
    for (const [key, timer] of Object.entries(run.timers)) {
      const stepIndex = Number(key);
      const step = protocol.steps[stepIndex];
      if (timer.status !== 'running' || timer.endsAt === undefined || timer.endsAt > now || !step?.timer) continue;
      const lastRound = timer.round >= step.timer.rounds - 1;
      const viewing = next.screen.kind === 'step' && next.screen.protocolId === protocol.id && run.stepIndex === stepIndex;
      const ended: TimerState = { status: lastRound ? 'done' : 'roundDone', round: timer.round, acked: viewing };
      const info = step.timer.rounds > 1 ? `round ${timer.round + 1}/${step.timer.rounds}` : undefined;
      run = log({ ...run, timers: { ...run.timers, [stepIndex]: ended } }, timer.endsAt, stepIndex, 'timer-end', info);
      next = withRun(next, run);
      finished.push({ protocol, stepIndex, step, timer: ended });
    }
  }
  return { state: next, finished };
}

/* ---------- library editing (phone side) ---------- */

export function saveProtocol(state: AppState, protocol: Protocol): AppState {
  const exists = state.protocols.some((p) => p.id === protocol.id);
  const protocols = exists
    ? state.protocols.map((p) => (p.id === protocol.id ? protocol : p))
    : [...state.protocols, protocol];
  return normalize({ ...state, protocols });
}

export function deleteProtocol(state: AppState, id: string): AppState {
  return normalize({ ...state, protocols: state.protocols.filter((p) => p.id !== id) });
}

export function discardRun(state: AppState, id: string): AppState {
  const runs = { ...state.runs };
  delete runs[id];
  return normalize({ ...state, runs });
}

/** Plain-text record of a run, for pasting into a lab notebook. */
export function runLog(protocol: Protocol, run: Run, formatTime: (t: number) => string): string {
  const lines = [`${protocol.title}`, `Started ${formatTime(run.startedAt)}`];
  for (const event of run.events) {
    const step = protocol.steps[event.step];
    const label = step ? `${event.step + 1}. ${step.text}` : `Step ${event.step + 1}`;
    const what: Record<RunEvent['kind'], string> = {
      started: 'Run started',
      'step-done': `Done: ${label}`,
      'timer-start': `Timer started${event.info ? ` (${event.info})` : ''}: ${label}`,
      'timer-end': `Timer finished${event.info ? ` (${event.info})` : ''}: ${label}`,
      'timer-reset': `Timer reset: ${label}`,
      'timer-extend': `Timer ${event.info ?? 'extended'}: ${label}`,
      jump: `Jumped to: ${label}`,
      finished: 'Run finished',
    };
    lines.push(`${formatTime(event.t)}  ${what[event.kind]}`);
  }
  if (run.finishedAt !== undefined) {
    lines.push(`Total ${formatDuration((run.finishedAt - run.startedAt) / 1000)}, ${doneCount(run, protocol)}/${protocol.steps.length} steps checked off`);
  }
  return lines.join('\n');
}
