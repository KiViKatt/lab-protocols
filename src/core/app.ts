import { materialPages, stepPages } from '../glasses/pages';
import { formatClock, formatDuration } from './duration';
import { BLANK, blankTotal, fillStep, stepLines } from './parse';
import type { AppState, Gesture, Protocol, Run, RunEvent, Screen, Step, TimerState } from './types';

/** Things a list row or contextual-menu entry can do. */
export type Act =
  | { t: 'open'; id: string }
  | { t: 'page'; delta: number }
  | { t: 'start' }
  | { t: 'resume' }
  | { t: 'steps' }
  | { t: 'section'; index: number }
  | { t: 'materials' }
  | { t: 'jump'; index: number }
  | { t: 'next' }
  | { t: 'prev' }
  | { t: 'timerExtend' }
  | { t: 'reset' }
  | { t: 'flag' }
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

/** Seconds since a finished timer reached its time. */
export function overtimeSeconds(timer: TimerState, now: number): number {
  return timer.status !== 'running' && timer.endedAt !== undefined ? Math.max(0, (now - timer.endedAt) / 1000) : 0;
}

export interface Section {
  name: string;
  /** Index of the section's first step. */
  first: number;
  count: number;
}

const sectionCache = new WeakMap<Protocol, Section[]>();

/** Consecutive steps that share a section heading. */
export function sectionsOf(protocol: Protocol): Section[] {
  const hit = sectionCache.get(protocol);
  if (hit) return hit;
  const sections: Section[] = [];
  protocol.steps.forEach((step, index) => {
    const name = step.section ?? '';
    const last = sections[sections.length - 1];
    if (last && last.name === name) last.count++;
    else sections.push({ name, first: index, count: 1 });
  });
  sectionCache.set(protocol, sections);
  return sections;
}

/** Long protocols with sections get a two-level jump list: section first, then step. */
export function usesSectionList(protocol: Protocol): boolean {
  return protocol.steps.length > STEPS_PAGE_SIZE && sectionsOf(protocol).length > 1;
}

export function sectionIndexOf(protocol: Protocol, stepIndex: number): number {
  const sections = sectionsOf(protocol);
  const found = sections.findIndex((s) => stepIndex >= s.first && stepIndex < s.first + s.count);
  return Math.max(0, found);
}

/** How many of a protocol's fill-in blanks have a value. */
export function filledCount(state: AppState, protocol: Protocol): number {
  const values = state.values[protocol.id] ?? [];
  let filled = 0;
  for (let i = 0; i < blankTotal(protocol); i++) if (values[i]?.trim()) filled++;
  return filled;
}

/** Blanks in one step that still have no value. */
export function openBlanks(state: AppState, protocol: Protocol, step: Step): number {
  const values = state.values[protocol.id] ?? [];
  let open = 0;
  for (let i = step.blankStart; i < step.blankStart + step.blankCount; i++) if (!values[i]?.trim()) open++;
  return open;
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

/** Whether the display changes with the clock alone (countdowns, overtime, pulsing alerts). */
export function needsRefresh(state: AppState): boolean {
  if (liveTimers(state).length > 0) return true;
  const screen = state.screen;
  if (screen.kind !== 'step') return false;
  const run = activeRun(state, screen.protocolId);
  const timer = run?.timers[run.stepIndex];
  return !!run && !!timer && timer.status !== 'running' && run.done[run.stepIndex] === undefined;
}

/** A step's one-line name for lists and logs. Card steps already carry their own code ("15.2 …"). */
export function stepLabel(step: Step, index: number): string {
  return /^\d{1,2}\.\d{1,2}\s/.test(step.text) ? step.text : `${index + 1}. ${step.text}`;
}

function stepRows(protocol: Protocol, run: Run | undefined, from: number, to: number): Item[] {
  const items: Item[] = [];
  for (let index = from; index < to; index++) {
    const mark = run?.done[index] !== undefined ? '■' : run?.stepIndex === index ? '▶' : '□';
    items.push({ label: `${mark} ${stepLabel(protocol.steps[index], index)}`, act: { t: 'jump', index } });
  }
  return items;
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
        if (timer) items.push({ label: 'Reset timer', act: { t: 'reset' } });
        else if (run.counts[run.stepIndex]) items.push({ label: 'Reset count', act: { t: 'reset' } });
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
    case 'sections': {
      const protocol = getProtocol(state, screen.protocolId);
      if (!protocol) return [{ label: '◀ Library', act: { t: 'library' } }];
      const run = activeRun(state, protocol.id);
      const sections = sectionsOf(protocol);
      const start = screen.page * STEPS_PAGE_SIZE;
      const items: Item[] = [];
      if (screen.page > 0) items.push({ label: '▲ Earlier sections', act: { t: 'page', delta: -1 } });
      sections.slice(start, start + STEPS_PAGE_SIZE).forEach((section, offset) => {
        let done = 0;
        for (let i = section.first; i < section.first + section.count; i++) if (run?.done[i] !== undefined) done++;
        const current = !!run && run.stepIndex >= section.first && run.stepIndex < section.first + section.count;
        const mark = done === section.count ? '■' : current ? '▶' : '□';
        const name = section.name || 'Steps';
        items.push({ label: `${mark} ${name} · ${done}/${section.count}`, act: { t: 'section', index: start + offset } });
      });
      if (start + STEPS_PAGE_SIZE < sections.length) items.push({ label: '▼ Later sections', act: { t: 'page', delta: 1 } });
      return items;
    }
    case 'steps': {
      const protocol = getProtocol(state, screen.protocolId);
      if (!protocol) return [{ label: '◀ Library', act: { t: 'library' } }];
      const run = activeRun(state, protocol.id);
      const section = screen.section !== undefined ? sectionsOf(protocol)[screen.section] : undefined;
      const first = section ? section.first : 0;
      const end = section ? section.first + section.count : protocol.steps.length;
      const start = first + screen.page * STEPS_PAGE_SIZE;
      const items: Item[] = [];
      if (screen.page > 0) items.push({ label: '▲ Earlier steps', act: { t: 'page', delta: -1 } });
      items.push(...stepRows(protocol, run, start, Math.min(start + STEPS_PAGE_SIZE, end)));
      if (start + STEPS_PAGE_SIZE < end) items.push({ label: '▼ Later steps', act: { t: 'page', delta: 1 } });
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

/**
 * Entries this app adds to the glasses' own contextual menu on the step screen. They are
 * things the step screen cannot reach with a tap or swipe, named as verbs, and constant
 * so the page never needs a rebuild for them.
 */
export const STEP_MENU: { id: number; label: string; act: Act }[] = [
  { id: 1, label: 'Add 1 min to timer', act: { t: 'timerExtend' } },
  { id: 2, label: 'Reset timer or count', act: { t: 'reset' } },
  { id: 3, label: 'Flag this step', act: { t: 'flag' } },
  { id: 4, label: 'Jump to step', act: { t: 'steps' } },
  { id: 5, label: 'Show materials', act: { t: 'materials' } },
];

/* ---------- state construction ---------- */

export function initialState(protocols: Protocol[]): AppState {
  return {
    protocols,
    runs: {},
    values: {},
    builtins: protocols.flatMap((p) => (p.builtin ? [p.builtin] : [])),
    screen: { kind: 'library', page: 0 },
  };
}

/** Adds built-in protocols this library has never been given, newest first, without touching the rest. */
export function withBuiltins(state: AppState, builtins: Protocol[]): AppState {
  const fresh = builtins.filter((p) => p.builtin && !state.builtins.includes(p.builtin));
  if (!fresh.length) return state;
  return normalize({
    ...state,
    protocols: [...fresh, ...state.protocols],
    builtins: [...state.builtins, ...fresh.map((p) => p.builtin!)],
  });
}

/** Makes loaded/edited state self-consistent: drops runs of deleted protocols, clamps indices. */
export function normalize(state: AppState): AppState {
  const runs: Record<string, Run> = {};
  const values: Record<string, string[]> = {};
  for (const protocol of state.protocols) {
    const kept = state.values[protocol.id];
    if (kept?.length && blankTotal(protocol) > 0) values[protocol.id] = kept.slice(0, blankTotal(protocol));
  }
  for (const [id, run] of Object.entries(state.runs)) {
    const protocol = getProtocol(state, id);
    if (!protocol || protocol.steps.length === 0) continue;
    const last = protocol.steps.length - 1;
    const timers: Record<number, TimerState> = {};
    for (const [key, timer] of Object.entries(run.timers)) {
      const index = Number(key);
      if (index <= last && protocol.steps[index].timer) timers[index] = timer;
    }
    const counts: Record<number, number> = {};
    for (const [key, count] of Object.entries(run.counts ?? {})) {
      const index = Number(key);
      const target = index <= last ? protocol.steps[index].count : undefined;
      if (target) counts[index] = Math.min(count, target);
    }
    runs[id] = { ...run, stepIndex: Math.min(Math.max(run.stepIndex, 0), last), timers, counts };
  }

  let screen: Screen = state.screen;
  if (screen.kind !== 'library') {
    const protocol = getProtocol(state, screen.protocolId);
    const run = protocol && runs[protocol.id];
    const running = run && run.finishedAt === undefined;
    if (!protocol) screen = { kind: 'library', page: 0 };
    else if (screen.kind === 'step' && !running) screen = { kind: 'menu', protocolId: protocol.id };
    else if (screen.kind === 'step' && run) {
      const pages = stepPages(protocol.steps[run.stepIndex], values[protocol.id]).length;
      screen = { ...screen, page: Math.min(screen.page, pages - 1) };
    } else if (screen.kind === 'finished' && !run) screen = { kind: 'menu', protocolId: protocol.id };
    else if (screen.kind === 'confirmRestart' && !running) screen = { kind: 'menu', protocolId: protocol.id };
    else if (screen.kind === 'sections') {
      const maxPage = Math.max(0, Math.ceil(sectionsOf(protocol).length / STEPS_PAGE_SIZE) - 1);
      screen = { ...screen, page: Math.min(Math.max(screen.page, 0), maxPage) };
    } else if (screen.kind === 'steps') {
      const sections = sectionsOf(protocol);
      const section = screen.section !== undefined && screen.section < sections.length ? screen.section : undefined;
      const size = section !== undefined ? sections[section].count : protocol.steps.length;
      const maxPage = Math.max(0, Math.ceil(size / STEPS_PAGE_SIZE) - 1);
      screen = { kind: 'steps', protocolId: protocol.id, page: Math.min(Math.max(screen.page, 0), maxPage) };
      if (section !== undefined) screen.section = section;
    } else if (screen.kind === 'materials') {
      screen = { ...screen, page: Math.min(screen.page, materialPages(protocol).length - 1) };
    }
  } else {
    const maxPage = Math.max(0, Math.ceil(state.protocols.length / LIBRARY_PAGE_SIZE) - 1);
    screen = { kind: 'library', page: Math.min(Math.max(screen.page, 0), maxPage) };
  }
  return ackVisible({ ...state, runs, values, builtins: state.builtins ?? [], screen });
}

/* ---------- run helpers ---------- */

function withRun(state: AppState, run: Run): AppState {
  return { ...state, runs: { ...state.runs, [run.protocolId]: run } };
}

function log(run: Run, t: number, step: number, kind: RunEvent['kind'], info?: string): Run {
  const event: RunEvent = info ? { t, step, kind, info } : { t, step, kind };
  return { ...run, events: [...run.events, event] };
}

function newRun(protocolId: string, now: number, stepIndex = 0): Run {
  return {
    protocolId,
    startedAt: now,
    stepIndex,
    done: {},
    timers: {},
    counts: {},
    events: [{ t: now, step: stepIndex, kind: 'started' }],
  };
}

function startTimer(run: Run, step: Step, index: number, round: number, now: number): Run {
  if (!step.timer) return run;
  const timer: TimerState = {
    status: 'running',
    round,
    startedAt: now,
    endsAt: now + step.timer.seconds * 1000,
    acked: true,
  };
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

/** What gets written next to "Done" in the run log: actual time taken, tally, filled-in values. */
function doneInfo(state: AppState, protocol: Protocol, run: Run, index: number, now: number): string | undefined {
  const step = protocol.steps[index];
  const parts: string[] = [];
  const timer = run.timers[index];
  if (step.timer && timer?.startedAt !== undefined && step.timer.rounds === 1) {
    parts.push(`${formatClock((now - timer.startedAt) / 1000)} after timer start`);
  }
  if (step.count) parts.push(`counted ${run.counts[index] ?? 0}/${step.count}`);
  if (step.hold) parts.push('stop point confirmed');
  if (step.blankCount) {
    const filled = fillStep(step, state.values[protocol.id]);
    const original = stepLines(step);
    stepLines(filled).forEach((line, i) => {
      if (original[i].text.match(BLANK) && i > 0) parts.push(line.text);
      else if (original[i].text.match(BLANK)) parts.push(line.text.replace(/^\d{1,2}\.\d{1,2}\s+/, ''));
    });
  }
  return parts.length ? parts.join('; ') : undefined;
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
    if (screen.kind === 'library' || screen.kind === 'steps' || screen.kind === 'sections' || screen.kind === 'materials') {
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
      const current = run?.stepIndex ?? 0;
      if (usesSectionList(protocol)) {
        const page = Math.floor(sectionIndexOf(protocol, current) / STEPS_PAGE_SIZE);
        return { ...state, screen: { kind: 'sections', protocolId: id, page } };
      }
      return { ...state, screen: { kind: 'steps', protocolId: id, page: Math.floor(current / STEPS_PAGE_SIZE) } };
    }
    case 'section': {
      if (act.index < 0 || act.index >= sectionsOf(protocol).length) return state;
      return { ...state, screen: { kind: 'steps', protocolId: id, page: 0, section: act.index } };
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
    case 'timerExtend': {
      const timer = run?.timers[run.stepIndex];
      if (!run || timer?.status !== 'running' || timer.endsAt === undefined) return state;
      const extended: TimerState = { ...timer, endsAt: Math.max(timer.endsAt, now) + EXTEND_SECONDS * 1000 };
      const next = log({ ...run, timers: { ...run.timers, [run.stepIndex]: extended } }, now, run.stepIndex, 'timer-extend', '+1 min');
      return withRun(state, next);
    }
    case 'reset': {
      if (!run) return state;
      const index = run.stepIndex;
      if (!run.timers[index] && !run.counts[index]) return state;
      const timers = { ...run.timers };
      const counts = { ...run.counts };
      delete timers[index];
      delete counts[index];
      return withRun(state, log({ ...run, timers, counts }, now, index, 'timer-reset'));
    }
    case 'flag':
      return run ? withRun(state, log(run, now, run.stepIndex, 'flag')) : state;
  }
}

type StepScreen = Extract<Screen, { kind: 'step' }>;

/** The main action on a step: start its timer, count a repetition, confirm a stop, or check off and move on. */
function tapStep(state: AppState, protocol: Protocol, run: Run, screen: StepScreen, now: number): AppState {
  const index = run.stepIndex;
  const step = protocol.steps[index];
  const timer = run.timers[index];
  const isLast = index >= protocol.steps.length - 1;
  const here: StepScreen = { kind: 'step', protocolId: protocol.id, page: screen.page };

  if (step.timer) {
    if (!timer) return { ...withRun(state, startTimer(run, step, index, 0, now)), screen: here };
    if (timer.status === 'roundDone') {
      return { ...withRun(state, startTimer(run, step, index, timer.round + 1, now)), screen: here };
    }
    if (timer.status === 'running') {
      // A stop point is not waved through by looking ahead either.
      if (step.hold && run.done[index] === undefined) return { ...state, screen: { ...here, blocked: true } };
      // Timer keeps counting in the background; just look ahead.
      return isLast ? state : goToStep(state, run, index + 1);
    }
  }

  if (step.count && (run.counts[index] ?? 0) < step.count) {
    const counts = { ...run.counts, [index]: (run.counts[index] ?? 0) + 1 };
    return { ...withRun(state, { ...run, counts }), screen: here };
  }

  // A stop point takes two deliberate taps, so a stray touch cannot wave it through.
  if (step.hold && run.done[index] === undefined && !screen.armed) {
    return { ...state, screen: { ...here, armed: true } };
  }

  // Finishing ends the run and with it every timer, so it waits until none is still counting.
  // Otherwise one stray touch on the last step would silently cancel, say, a 60 min incubation.
  const counting = Object.values(run.timers).some((t) => t.status === 'running' || t.status === 'roundDone');
  if (isLast && counting) return { ...state, screen: { ...here, busy: true } };

  const info = doneInfo(state, protocol, run, index, now);
  const checked = log({ ...run, done: { ...run.done, [index]: now } }, now, index, 'step-done', info);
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
      const step = protocol.steps[run.stepIndex];
      const pages = stepPages(step, state.values[id]).length;
      const plain: StepScreen = { kind: 'step', protocolId: id, page: screen.page };
      if (gesture.type === 'double') return { ...state, screen: { kind: 'menu', protocolId: id } };
      if (gesture.type === 'down') {
        if (screen.page < pages - 1) return { ...state, screen: { ...plain, page: screen.page + 1 } };
        if (step.hold && run.done[run.stepIndex] === undefined) return { ...state, screen: { ...plain, blocked: true } };
        return applyAct({ ...state, screen: plain }, { t: 'next' }, now);
      }
      if (gesture.type === 'up') {
        if (screen.page > 0) return { ...state, screen: { ...plain, page: screen.page - 1 } };
        return applyAct({ ...state, screen: plain }, { t: 'prev' }, now);
      }
      return tapStep(state, protocol, run, screen, now);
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
      if (gesture.type !== 'double') return state;
      return screen.section !== undefined
        ? applyAct(state, { t: 'steps' }, now)
        : { ...state, screen: { kind: 'menu', protocolId: id } };
    case 'sections':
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
      if (!step?.timer) continue;
      const viewing = next.screen.kind === 'step' && next.screen.protocolId === protocol.id && run.stepIndex === stepIndex;
      let ended: TimerState | undefined;
      let kind: RunEvent['kind'] = 'timer-end';
      let at = now;
      let info: string | undefined;

      if (timer.status === 'running' && timer.endsAt !== undefined && timer.endsAt <= now) {
        const lastRound = timer.round >= step.timer.rounds - 1;
        ended = { ...timer, status: lastRound ? 'done' : 'roundDone', endsAt: undefined, endedAt: timer.endsAt, acked: viewing };
        delete ended.endsAt;
        at = timer.endsAt;
        if (step.timer.rounds > 1) info = `round ${timer.round + 1}/${step.timer.rounds}`;
      } else if (
        timer.status !== 'running' && !timer.over && step.timer.maxSeconds !== undefined && run.done[stepIndex] === undefined &&
        timer.startedAt !== undefined && now >= timer.startedAt + step.timer.maxSeconds * 1000
      ) {
        // A range timer ("2–3 min") has now passed its upper bound without being checked off.
        ended = { ...timer, over: true, acked: viewing };
        kind = 'timer-over';
        at = timer.startedAt + step.timer.maxSeconds * 1000;
      }
      if (!ended) continue;
      run = log({ ...run, timers: { ...run.timers, [stepIndex]: ended } }, at, stepIndex, kind, info);
      next = withRun(next, run);
      finished.push({ protocol, stepIndex, step, timer: ended });
    }
  }
  return { state: next, finished };
}

/* ---------- phone-side actions ---------- */

export function saveProtocol(state: AppState, protocol: Protocol): AppState {
  const previous = getProtocol(state, protocol.id);
  const protocols = previous
    ? state.protocols.map((p) => (p.id === protocol.id ? protocol : p))
    : [...state.protocols, protocol];
  const values = { ...state.values };
  // Blank numbers shift when blanks are added or removed, so old values would land in the wrong places.
  if (previous && blankTotal(previous) !== blankTotal(protocol)) delete values[protocol.id];
  return normalize({ ...state, protocols, values });
}

export function deleteProtocol(state: AppState, id: string): AppState {
  return normalize({ ...state, protocols: state.protocols.filter((p) => p.id !== id) });
}

export function discardRun(state: AppState, id: string): AppState {
  const runs = { ...state.runs };
  delete runs[id];
  return normalize({ ...state, runs });
}

/** Sets one fill-in value of a protocol. */
export function setValue(state: AppState, id: string, index: number, value: string): AppState {
  const protocol = getProtocol(state, id);
  if (!protocol || index < 0 || index >= blankTotal(protocol)) return state;
  const values = [...(state.values[id] ?? [])];
  while (values.length < blankTotal(protocol)) values.push('');
  values[index] = value;
  return normalize({ ...state, values: { ...state.values, [id]: values } });
}

/** Adds a typed note to the run log, stamped with the time and the step being worked on. */
export function addNote(state: AppState, id: string, text: string, now: number): AppState {
  const run = state.runs[id];
  const note = text.trim();
  if (!run || !note) return state;
  return withRun(state, log(run, now, run.stepIndex, 'note', note));
}

/** Plain-text record of a run, for pasting into a lab notebook. */
export function runLog(protocol: Protocol, run: Run, formatTime: (t: number) => string): string {
  const lines = [`${protocol.title}`, `Started ${formatTime(run.startedAt)}`];
  for (const event of run.events) {
    const step = protocol.steps[event.step];
    const label = step ? stepLabel(step, event.step) : `Step ${event.step + 1}`;
    const extra = event.info ? ` (${event.info})` : '';
    const what: Record<RunEvent['kind'], string> = {
      started: 'Run started',
      'step-done': `Done: ${label}${event.info ? ` [${event.info}]` : ''}`,
      'timer-start': `Timer started${extra}: ${label}`,
      'timer-end': `Timer finished${extra}: ${label}`,
      'timer-reset': `Timer or count reset: ${label}`,
      'timer-extend': `Timer ${event.info ?? 'extended'}: ${label}`,
      'timer-over': `Past the upper time limit: ${label}`,
      jump: `Jumped to: ${label}`,
      flag: `FLAGGED: ${label}`,
      note: `Note at ${label}: ${event.info ?? ''}`,
      finished: 'Run finished',
    };
    lines.push(`${formatTime(event.t)}  ${what[event.kind]}`);
  }
  if (run.finishedAt !== undefined) {
    lines.push(`Total ${formatDuration((run.finishedAt - run.startedAt) / 1000)}, ${doneCount(run, protocol)}/${protocol.steps.length} steps checked off`);
  }
  return lines.join('\n');
}
