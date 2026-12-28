import { materialPages, stepPages } from '../glasses/pages';
import { formatClock, formatDuration, formatTimer } from './duration';
import { BLANK, blankTotal, makesText, resolveStep, stepLines } from './parse';
import type {
  AppState, Gesture, LibraryKind, PlanEvent, Protocol, QuickTimer, Run, RunEvent, RunSummary, Screen, Settings, Step, TimerState,
} from './types';

/** Things a list row or contextual-menu entry can do. */
export type Act =
  | { t: 'home' }
  | { t: 'library'; list: LibraryKind }
  | { t: 'open'; id: string }
  | { t: 'page'; delta: number }
  | { t: 'start' }
  | { t: 'startAt'; index: number }
  | { t: 'resume' }
  | { t: 'todo' }
  | { t: 'steps' }
  | { t: 'section'; index: number }
  | { t: 'materials' }
  | { t: 'jump'; index: number }
  | { t: 'next' }
  | { t: 'prev' }
  | { t: 'timerExtend' }
  | { t: 'reset' }
  | { t: 'undo' }
  | { t: 'flagPick' }
  | { t: 'flag'; reason?: string }
  | { t: 'askRestart' }
  | { t: 'restart' }
  | { t: 'menu' }
  | { t: 'valuesHelp' }
  | { t: 'scalePick' }
  | { t: 'scale'; factor: number }
  | { t: 'handsFree' }
  | { t: 'timers' }
  | { t: 'timerNew' }
  | { t: 'quickStart'; seconds: number }
  | { t: 'quickStop'; id: string }
  | { t: 'quickClear' }
  | { t: 'today' }
  | { t: 'event'; id: string }
  | { t: 'eventToggle'; id: string }
  | { t: 'eventOpen'; id: string };

export interface Item {
  label: string;
  act: Act;
}

export const LIBRARY_PAGE_SIZE = 16;
export const STEPS_PAGE_SIZE = 16;
export const TODAY_PAGE_SIZE = 16;
export const TIMER_LINES = 6;
export const EXTEND_SECONDS = 60;
export const SCALE_CHOICES = [0.25, 0.5, 1, 2, 3, 4, 5, 10];
export const TIMER_PRESETS_MIN = [1, 2, 3, 5, 10, 15, 20, 30, 45, 60];
/** A stop point's second tap has to follow the first within this long. */
export const ARM_WINDOW_MS = 10_000;
/** Earlier runs kept per protocol. */
export const HISTORY_LIMIT = 20;
/** Reasons offered when a step is flagged from the glasses; typed notes go in on the phone. */
export const FLAG_REASONS = ['Deviation, note later', 'Took longer than planned', 'Spilled or lost volume', 'Bubbles', 'Tissue or cells lost', 'Repeated this step'];
const RECENT_LIMIT = 12;

export const DEFAULT_SETTINGS: Settings = { handsFree: false, headSensitivity: 1 };

const HOME: Screen = { kind: 'home' };

/* ---------- selectors ---------- */

export function getProtocol(state: AppState, id: string): Protocol | undefined {
  return state.protocols.find((p) => p.id === id);
}

export function isRecipe(protocol: Protocol): boolean {
  return protocol.ingredients.length > 0;
}

export function libraryOf(state: AppState, list: LibraryKind): Protocol[] {
  return state.protocols.filter((p) => isRecipe(p) === (list === 'recipe'));
}

/**
 * The run in progress of a protocol. A protocol whose text has no steps right now has none:
 * its run is kept as it is (see normalize) but there is no step to show or act on, so it
 * cannot be continued until the text has steps again.
 */
export function activeRun(state: AppState, id: string): Run | undefined {
  const run = state.runs[id];
  if (!run || run.finishedAt !== undefined) return undefined;
  return getProtocol(state, id)?.steps.length ? run : undefined;
}

/** Protocols and recipes with a run in progress, most recently opened first. */
export function activeProtocols(state: AppState): Protocol[] {
  const rank = (p: Protocol) => {
    const at = state.recent.indexOf(p.id);
    return at < 0 ? state.recent.length : at;
  };
  return state.protocols.filter((p) => activeRun(state, p.id)).sort((a, b) => rank(a) - rank(b));
}

export function doneCount(run: Run, protocol: Protocol): number {
  return protocol.steps.reduce((n, _step, i) => n + (run.done[i] !== undefined ? 1 : 0), 0);
}

/** The first step not yet checked off: where the work actually stands, whatever is being looked at. */
export function nextTodo(run: Run, protocol: Protocol): number | undefined {
  const index = protocol.steps.findIndex((_step, i) => run.done[i] === undefined);
  return index < 0 ? undefined : index;
}

/** The batch scale that applies now: the running run's, else the one chosen for the next run. */
export function scaleOf(state: AppState, id: string): number {
  return activeRun(state, id)?.scale ?? state.scales[id] ?? 1;
}

/** Whether a batch scale would change anything in this protocol. */
export function isScalableProtocol(protocol: Protocol): boolean {
  return isRecipe(protocol) || protocol.steps.some((s) => [s.text, ...s.body, ...s.warnings, ...s.notes].some((l) => /\{[^{}]+\}/.test(l)));
}

export function formatScale(factor: number): string {
  return `×${Number(factor.toFixed(3))}`;
}

const viewCache = new WeakMap<Step, Map<string, Step>>();

function resolved(step: Step, values: readonly string[] | undefined, scale: number): Step {
  if (scale === 1 && !step.blankCount && !step.ingredient && !/[{}]/.test([step.text, ...step.body, ...step.warnings, ...step.notes].join(''))) {
    return step;
  }
  const key = `${scale}\u0000${(values ?? []).slice(step.blankStart, step.blankStart + step.blankCount).join('\u0000')}`;
  let perStep = viewCache.get(step);
  if (!perStep) viewCache.set(step, (perStep = new Map()));
  let view = perStep.get(key);
  if (!view) {
    if (perStep.size > 50) perStep.clear();
    view = resolveStep(step, values, scale);
    perStep.set(key, view);
  }
  return view;
}

/** A step as it reads right now: batch scale applied and fill-in values in place. */
export function viewStep(state: AppState, protocol: Protocol, index: number): Step {
  return resolved(protocol.steps[index], state.values[protocol.id], scaleOf(state, protocol.id));
}

/** Number of glasses screens the current view of a step takes (ingredients are a table row: one). */
export function pageCount(state: AppState, protocol: Protocol, index: number): number {
  return protocol.steps[index].ingredient ? 1 : stepPages(viewStep(state, protocol, index)).length;
}

/**
 * Seconds a counting timer still has. Never more than the timer is long: if the phone clock
 * is set back while it counts, the countdown waits instead of growing.
 */
export function remainingSeconds(timer: Pick<TimerState, 'status' | 'endsAt'> & Pick<Partial<TimerState>, 'startedAt'>, now: number): number {
  if (timer.status !== 'running' || timer.endsAt === undefined) return 0;
  const since = timer.startedAt !== undefined ? Math.max(now, timer.startedAt) : now;
  return Math.max(0, (timer.endsAt - since) / 1000);
}

/** Seconds since a finished timer reached its time. */
export function overtimeSeconds(timer: Pick<TimerState, 'status' | 'endedAt'>, now: number): number {
  return timer.status !== 'running' && timer.endedAt !== undefined ? Math.max(0, (now - timer.endedAt) / 1000) : 0;
}

export function isArmed(screen: Screen, now: number): boolean {
  return screen.kind === 'step' && screen.armedAt !== undefined && now >= screen.armedAt && now - screen.armedAt <= ARM_WINDOW_MS;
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

/** A step's one-line name for lists and logs. Card steps already carry their own code ("15.2 …"). */
export function stepLabel(step: Step, index: number): string {
  return step.code ? step.text : `${index + 1}. ${step.text}`;
}

/** The shortest unambiguous name for a step in a status line: its card code, else "step n". */
export function stepShort(step: Step, index: number): string {
  return step.code ?? `step ${index + 1}`;
}

/** One timer, wherever it lives: on a protocol step or free-standing. */
export interface TimerRef {
  /** Name to show ("Timer 5 min", "Neurons · Day 0 isolation 15.2"). */
  label: string;
  timer: Pick<TimerState, 'status' | 'endsAt' | 'startedAt' | 'endedAt' | 'over' | 'acked' | 'round'>;
  protocol?: Protocol;
  stepIndex?: number;
  step?: Step;
  quick?: QuickTimer;
}

function quickRef(quick: QuickTimer): TimerRef {
  return {
    label: quick.label,
    timer: { status: quick.status, round: 0, endsAt: quick.status === 'running' ? quick.endsAt : undefined, startedAt: quick.startedAt, endedAt: quick.endedAt, acked: quick.acked },
    quick,
  };
}

/**
 * A timer whose end checked its step off (the wearer had already moved on, see tick) and
 * has not been seen since. The check-off carries the very moment the timer ended, which
 * tells it from a step that was checked off by hand or by a later tap.
 */
function endedUnseen(run: Run, stepIndex: number, timer: TimerState): boolean {
  return !timer.acked && timer.status === 'done' && timer.endedAt !== undefined && run.done[stepIndex] === timer.endedAt;
}

/**
 * Every timer that exists: step timers of runs in progress and free timers. A step's timer
 * goes away with its check-off, except one that ended after the wearer had moved on: its
 * step is checked off at that moment, but that it ended has to stay up until it is seen.
 */
export function allTimers(state: AppState): TimerRef[] {
  const out: TimerRef[] = [];
  for (const protocol of state.protocols) {
    const run = activeRun(state, protocol.id);
    if (!run) continue;
    for (const [key, timer] of Object.entries(run.timers)) {
      const stepIndex = Number(key);
      const step = protocol.steps[stepIndex];
      if (!step || (run.done[stepIndex] !== undefined && !endedUnseen(run, stepIndex, timer))) continue;
      out.push({ label: `${protocol.title} ${stepShort(step, stepIndex)}`, timer, protocol, stepIndex, step });
    }
  }
  for (const quick of state.quickTimers) out.push(quickRef(quick));
  // Finished ones first (they need attention), then by time left.
  return out.sort((a, b) => {
    const rank = (r: TimerRef) => (r.timer.status === 'running' ? 1 : 0);
    return rank(a) - rank(b) || (a.timer.endsAt ?? a.timer.endedAt ?? 0) - (b.timer.endsAt ?? b.timer.endedAt ?? 0);
  });
}

/** Timers that are running or finished-but-not-yet-seen: what the bottom line of every screen reports. */
export function liveTimers(state: AppState): TimerRef[] {
  return allTimers(state).filter((ref) => ref.timer.status === 'running' || !ref.timer.acked);
}

export function runningCount(state: AppState): number {
  return allTimers(state).filter((ref) => ref.timer.status === 'running').length;
}

/** Whether the display changes with the clock alone (countdowns, overtime, pulsing alerts, the home clock). */
export function needsRefresh(state: AppState): boolean {
  const screen = state.screen;
  if (screen.kind === 'home') return true;
  if (liveTimers(state).length > 0) return true;
  if (screen.kind === 'timers') return allTimers(state).length > 0;
  if (screen.kind !== 'step') return false;
  if (screen.armedAt !== undefined) return true; // the "tap once more" prompt expires by itself
  const run = activeRun(state, screen.protocolId);
  const timer = run?.timers[run.stepIndex];
  return !!run && !!timer && timer.status !== 'running' && run.done[run.stepIndex] === undefined;
}

/* ---------- calendar selectors ---------- */

const pad2 = (n: number) => String(n).padStart(2, '0');

/** The local calendar date for a moment, as YYYY-MM-DD. */
export function localDate(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** The local time of day for a moment, as HH:MM. */
export function localTime(now: number): string {
  const d = new Date(now);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

const byDateTime = (a: PlanEvent, b: PlanEvent) =>
  a.date.localeCompare(b.date) || (a.time ?? '99:99').localeCompare(b.time ?? '99:99') || a.title.localeCompare(b.title);

/** What the "Today" screen lists: overdue entries that are not done, then everything dated today. */
export function dueEvents(state: AppState, now: number): PlanEvent[] {
  const today = localDate(now);
  const overdue = state.events.filter((e) => e.date < today && !e.done).sort(byDateTime);
  const todays = state.events.filter((e) => e.date === today).sort(byDateTime);
  return [...overdue, ...todays];
}

export function openDueCount(state: AppState, now: number): number {
  return dueEvents(state, now).filter((e) => !e.done).length;
}

/* ---------- list rows ---------- */

function stepRows(state: AppState, protocol: Protocol, run: Run | undefined, from: number, to: number): Item[] {
  const items: Item[] = [];
  for (let index = from; index < to; index++) {
    const mark = run?.done[index] !== undefined ? '■' : run?.stepIndex === index ? '▶' : '□';
    items.push({ label: `${mark} ${stepLabel(viewStep(state, protocol, index), index)}`, act: { t: 'jump', index } });
  }
  return items;
}

function backToLibrary(protocol: Protocol | undefined): Item {
  const list: LibraryKind = protocol && isRecipe(protocol) ? 'recipe' : 'protocol';
  return { label: list === 'recipe' ? '◀ Recipes' : '◀ Protocols', act: { t: 'library', list } };
}

function scaleLabel(protocol: Protocol, factor: number): string {
  const makes = makesText(protocol, factor);
  return makes ? `${formatScale(factor)} · makes ${makes}` : formatScale(factor);
}

/**
 * The timer that "+1 min" acts on: the viewed step's if that step is still open and has one,
 * else the run's next timer to end. (The timer of a checked-off step is over; from there
 * "+1 min" has to reach the one that is counting.)
 */
function timerTarget(run: Run): number | undefined {
  if (run.timers[run.stepIndex] && run.done[run.stepIndex] === undefined) return run.stepIndex;
  let best: number | undefined;
  for (const [key, timer] of Object.entries(run.timers)) {
    if (timer.status !== 'running' || timer.endsAt === undefined) continue;
    if (best === undefined || timer.endsAt < (run.timers[best].endsAt ?? Infinity)) best = Number(key);
  }
  return best;
}

/** Rows shown on the current list screen (empty for text screens). */
export function screenItems(state: AppState, now: number): Item[] {
  const screen = state.screen;
  switch (screen.kind) {
    case 'home': {
      const items: Item[] = [];
      for (const protocol of activeProtocols(state).slice(0, 4)) {
        const run = activeRun(state, protocol.id)!;
        items.push({ label: `▶ ${protocol.title} · ${run.stepIndex + 1}/${protocol.steps.length}`, act: { t: 'open', id: protocol.id } });
      }
      const due = openDueCount(state, now);
      items.push({ label: due ? `Today · ${due} to do` : 'Today', act: { t: 'today' } });
      const running = runningCount(state);
      items.push({ label: running ? `Timers · ${running} running` : 'Timers', act: { t: 'timers' } });
      const protocols = libraryOf(state, 'protocol').length;
      const recipes = libraryOf(state, 'recipe').length;
      items.push({ label: `Protocols (${protocols})`, act: { t: 'library', list: 'protocol' } });
      if (recipes) items.push({ label: `Recipes (${recipes})`, act: { t: 'library', list: 'recipe' } });
      return items;
    }
    case 'library': {
      const all = libraryOf(state, screen.list);
      const start = screen.page * LIBRARY_PAGE_SIZE;
      const items: Item[] = [];
      if (screen.page > 0) items.push({ label: '▲ Previous', act: { t: 'page', delta: -1 } });
      for (const protocol of all.slice(start, start + LIBRARY_PAGE_SIZE)) {
        const run = activeRun(state, protocol.id);
        const label = run
          ? `▶ ${protocol.title} · ${run.stepIndex + 1}/${protocol.steps.length}`
          : protocol.title;
        items.push({ label, act: { t: 'open', id: protocol.id } });
      }
      if (start + LIBRARY_PAGE_SIZE < all.length) items.push({ label: '▼ More', act: { t: 'page', delta: 1 } });
      if (!items.length) items.push({ label: '◀ Home', act: { t: 'home' } });
      return items;
    }
    case 'menu': {
      const protocol = getProtocol(state, screen.protocolId);
      if (!protocol) return [{ label: '◀ Home', act: { t: 'home' } }];
      const run = activeRun(state, protocol.id);
      const items: Item[] = [];
      const count = protocol.steps.length;
      const stuff = isRecipe(protocol) ? 'Ingredients' : 'Materials';
      const listed = protocol.materials.length + protocol.ingredients.length;
      if (run) {
        items.push({ label: `▶ Resume · step ${run.stepIndex + 1}/${count}`, act: { t: 'resume' } });
        const todo = nextTodo(run, protocol);
        if (todo !== undefined && todo !== run.stepIndex) {
          items.push({ label: `Next to do · ${stepLabel(viewStep(state, protocol, todo), todo)}`, act: { t: 'todo' } });
        }
        items.push({ label: 'Jump to step…', act: { t: 'steps' } });
        if (listed) items.push({ label: `${stuff} (${listed})`, act: { t: 'materials' } });
        const target = timerTarget(run);
        if (target !== undefined && run.done[target] === undefined) {
          const where = target === run.stepIndex ? '' : ` (${stepShort(protocol.steps[target], target)})`;
          items.push({ label: `Timer +1 min${where}`, act: { t: 'timerExtend' } });
        }
        if (run.timers[run.stepIndex]) items.push({ label: 'Reset timer', act: { t: 'reset' } });
        else if (run.counts[run.stepIndex]) items.push({ label: 'Reset count', act: { t: 'reset' } });
        if (Object.keys(run.done).length || run.counts[run.stepIndex]) items.push({ label: 'Undo last check-off', act: { t: 'undo' } });
        items.push({ label: 'Flag this step…', act: { t: 'flagPick' } });
        items.push({ label: 'Restart from step 1', act: { t: 'askRestart' } });
      } else {
        const open = blankTotal(protocol) - filledCount(state, protocol);
        if (open > 0) items.push({ label: `▲ ${open} value${open === 1 ? '' : 's'} to fill in (phone)`, act: { t: 'valuesHelp' } });
        const again = state.runs[protocol.id] !== undefined;
        if (count) items.push({ label: again ? '▶ Start again' : '▶ Start', act: { t: 'start' } });
        if (count && isScalableProtocol(protocol)) {
          items.push({ label: `Scale · ${scaleLabel(protocol, scaleOf(state, protocol.id))}`, act: { t: 'scalePick' } });
        }
        if (count) items.push({ label: `Steps (${count})`, act: { t: 'steps' } });
        if (listed) items.push({ label: `${stuff} (${listed})`, act: { t: 'materials' } });
      }
      if (state.settings.headCalibration) {
        items.push({ label: state.settings.handsFree ? 'Hands-free: on' : 'Hands-free: off', act: { t: 'handsFree' } });
      }
      items.push(backToLibrary(protocol));
      return items;
    }
    case 'scale': {
      const protocol = getProtocol(state, screen.protocolId);
      if (!protocol) return [{ label: '◀ Home', act: { t: 'home' } }];
      const current = scaleOf(state, protocol.id);
      const choices = SCALE_CHOICES.includes(current) ? SCALE_CHOICES : [...SCALE_CHOICES, current].sort((a, b) => a - b);
      return choices.map((factor) => ({
        label: `${factor === current ? '●' : '○'} ${scaleLabel(protocol, factor)}`,
        act: { t: 'scale', factor } as Act,
      }));
    }
    case 'sections': {
      const protocol = getProtocol(state, screen.protocolId);
      if (!protocol) return [{ label: '◀ Home', act: { t: 'home' } }];
      const run = activeRun(state, protocol.id);
      const sections = sectionsOf(protocol);
      const start = screen.from;
      const items: Item[] = [];
      sections.slice(start, start + STEPS_PAGE_SIZE).forEach((section, offset) => {
        let done = 0;
        for (let i = section.first; i < section.first + section.count; i++) if (run?.done[i] !== undefined) done++;
        const current = !!run && run.stepIndex >= section.first && run.stepIndex < section.first + section.count;
        const mark = done === section.count ? '■' : current ? '▶' : '□';
        const name = section.name || 'Steps';
        items.push({ label: `${mark} ${name} · ${done}/${section.count}`, act: { t: 'section', index: start + offset } });
      });
      // The glasses always highlight the first row, so the paging rows go last and the current section first.
      if (start + STEPS_PAGE_SIZE < sections.length) items.push({ label: '▼ Later sections', act: { t: 'page', delta: 1 } });
      if (start > 0) items.push({ label: '▲ Earlier sections', act: { t: 'page', delta: -1 } });
      return items;
    }
    case 'steps': {
      const protocol = getProtocol(state, screen.protocolId);
      if (!protocol) return [{ label: '◀ Home', act: { t: 'home' } }];
      const run = activeRun(state, protocol.id);
      const section = screen.section !== undefined ? sectionsOf(protocol)[screen.section] : undefined;
      const first = section ? section.first : 0;
      const end = section ? section.first + section.count : protocol.steps.length;
      const start = Math.min(Math.max(screen.from, first), Math.max(first, end - 1));
      const items: Item[] = stepRows(state, protocol, run, start, Math.min(start + STEPS_PAGE_SIZE, end));
      if (start + STEPS_PAGE_SIZE < end) items.push({ label: '▼ Later steps', act: { t: 'page', delta: 1 } });
      if (start > first) items.push({ label: '▲ Earlier steps', act: { t: 'page', delta: -1 } });
      if (!items.length) items.push({ label: '◀ Back', act: { t: 'menu' } });
      return items;
    }
    case 'confirmRestart':
      return [
        { label: '◀ Keep going', act: { t: 'menu' } },
        { label: 'Yes, restart from step 1', act: { t: 'restart' } },
      ];
    case 'confirmStart': {
      const protocol = getProtocol(state, screen.protocolId);
      const step = protocol?.steps[screen.index];
      if (!protocol || !step) return [{ label: '◀ Home', act: { t: 'home' } }];
      return [
        { label: '◀ Back to the list', act: { t: 'steps' } },
        { label: `▶ Start here: ${stepLabel(viewStep(state, protocol, screen.index), screen.index)}`, act: { t: 'startAt', index: screen.index } },
      ];
    }
    case 'flag':
      return [
        ...FLAG_REASONS.map((reason) => ({ label: reason, act: { t: 'flag', reason } as Act })),
        { label: '◀ Back', act: { t: 'resume' } },
      ];
    case 'timerNew': {
      const items: Item[] = TIMER_PRESETS_MIN.map((minutes) => ({
        label: `Start ${minutes} min`,
        act: { t: 'quickStart', seconds: minutes * 60 } as Act,
      }));
      const finished = state.quickTimers.filter((q) => q.status === 'done').length;
      if (finished) items.unshift({ label: `Clear finished (${finished})`, act: { t: 'quickClear' } });
      for (const quick of state.quickTimers.filter((q) => q.status === 'running').slice(0, 6)) {
        items.push({ label: `Stop: ${quick.label}`, act: { t: 'quickStop', id: quick.id } });
      }
      return items;
    }
    case 'today': {
      const today = localDate(now);
      const due = dueEvents(state, now);
      const start = screen.page * TODAY_PAGE_SIZE;
      const items: Item[] = [];
      if (screen.page > 0) items.push({ label: '▲ Earlier', act: { t: 'page', delta: -1 } });
      for (const event of due.slice(start, start + TODAY_PAGE_SIZE)) {
        const mark = event.done ? '■' : event.date < today ? '▲' : '□';
        const when = event.date < today ? `${event.date.slice(5)} ` : event.time ? `${event.time} ` : '';
        items.push({ label: `${mark} ${when}${event.title}`, act: { t: 'event', id: event.id } });
      }
      if (start + TODAY_PAGE_SIZE < due.length) items.push({ label: '▼ More', act: { t: 'page', delta: 1 } });
      return items;
    }
    case 'event': {
      const event = state.events.find((e) => e.id === screen.eventId);
      if (!event) return [{ label: '◀ Today', act: { t: 'today' } }];
      const items: Item[] = [];
      const protocol = event.protocolId ? getProtocol(state, event.protocolId) : undefined;
      if (protocol) items.push({ label: `▶ Open ${protocol.title}`, act: { t: 'eventOpen', id: event.id } });
      items.push({ label: event.done ? 'Mark not done' : '■ Mark done', act: { t: 'eventToggle', id: event.id } });
      items.push({ label: '◀ Today', act: { t: 'today' } });
      return items;
    }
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
  { id: 2, label: 'Undo last check-off', act: { t: 'undo' } },
  { id: 3, label: 'Flag this step', act: { t: 'flagPick' } },
  { id: 4, label: 'Jump to step', act: { t: 'steps' } },
  { id: 5, label: 'Show materials', act: { t: 'materials' } },
];

/* ---------- state construction ---------- */

export function initialState(protocols: Protocol[]): AppState {
  return {
    protocols,
    runs: {},
    history: {},
    values: {},
    builtins: protocols.flatMap((p) => (p.builtin ? [p.builtin] : [])),
    scales: {},
    quickTimers: [],
    events: [],
    recent: [],
    settings: { ...DEFAULT_SETTINGS },
    screen: HOME,
  };
}

/**
 * Brings the shipped built-ins into a saved library: adds the ones it has never been given,
 * and replaces unedited copies whose shipped text has changed (a protocol keeps its
 * `builtin` mark only until it is edited, so an edited copy is never overwritten). A
 * protocol with a run in progress is left alone until that run is over.
 */
export function withBuiltins(state: AppState, builtins: Protocol[]): AppState {
  const fresh = builtins.filter((p) => p.builtin && !state.builtins.includes(p.builtin));
  let next = state;
  if (fresh.length) {
    next = normalize({
      ...state,
      protocols: [...fresh, ...state.protocols],
      builtins: [...state.builtins, ...fresh.map((p) => p.builtin!)],
    });
  }
  for (const shipped of builtins) {
    const stored = next.protocols.find((p) => p.builtin !== undefined && p.builtin === shipped.builtin);
    if (!stored || stored.source === shipped.source || activeRun(next, stored.id)) continue;
    next = saveProtocol(next, { ...shipped, id: stored.id });
  }
  return next;
}

function clampPage(page: number, count: number, size: number): number {
  return Math.min(Math.max(page || 0, 0), Math.max(0, Math.ceil(count / size) - 1));
}

function normalizeScreen(state: AppState): Screen {
  const screen = state.screen as Screen | undefined;
  if (!screen || typeof screen.kind !== 'string') return HOME;
  switch (screen.kind) {
    case 'home':
    case 'timerNew':
    case 'confirmExit':
      return screen;
    case 'note': {
      if (!Array.isArray(screen.lines)) return HOME;
      // The covered screen is checked like any other; a note never covers a note.
      const back = screen.back && screen.back.kind !== 'note' ? normalizeScreen({ ...state, screen: screen.back }) : undefined;
      return { kind: 'note', title: screen.title, lines: screen.lines, ...(back && back.kind !== 'home' ? { back } : {}) };
    }
    case 'library': {
      const list: LibraryKind = screen.list === 'recipe' ? 'recipe' : 'protocol';
      return { kind: 'library', list, page: clampPage(screen.page, libraryOf(state, list).length, LIBRARY_PAGE_SIZE) };
    }
    case 'timers':
      return { kind: 'timers', page: clampPage(screen.page, allTimers(state).length, TIMER_LINES) };
    case 'today':
      return { kind: 'today', page: Math.max(0, screen.page || 0) };
    case 'event':
      return state.events.some((e) => e.id === screen.eventId) ? screen : { kind: 'today', page: 0 };
    default:
      break;
  }

  if (!('protocolId' in screen)) return HOME;
  const protocol = getProtocol(state, screen.protocolId);
  if (!protocol) return HOME;
  const id = protocol.id;
  const run = state.runs[id];
  const active = activeRun(state, id);
  const running = !!active;
  const menu: Screen = { kind: 'menu', protocolId: id };
  switch (screen.kind) {
    case 'menu':
      return screen;
    case 'scale':
      return running ? menu : screen;
    case 'step': {
      if (!active) return menu;
      const pages = pageCount(state, protocol, active.stepIndex);
      return { ...screen, page: Math.min(Math.max(screen.page || 0, 0), pages - 1) };
    }
    case 'flag':
    case 'confirmRestart':
      return running ? screen : menu;
    case 'finished':
      return run ? screen : menu;
    case 'confirmStart':
      return !running && screen.index >= 0 && screen.index < protocol.steps.length ? screen : menu;
    case 'sections': {
      const count = sectionsOf(protocol).length;
      return count ? { kind: 'sections', protocolId: id, from: Math.min(Math.max(screen.from || 0, 0), count - 1) } : menu;
    }
    case 'steps': {
      if (!protocol.steps.length) return menu;
      const sections = sectionsOf(protocol);
      const section = screen.section !== undefined && screen.section < sections.length ? screen.section : undefined;
      const first = section !== undefined ? sections[section].first : 0;
      const end = section !== undefined ? first + sections[section].count : protocol.steps.length;
      const next: Screen = { kind: 'steps', protocolId: id, from: Math.min(Math.max(screen.from || 0, first), end - 1) };
      if (section !== undefined) next.section = section;
      return next;
    }
    case 'materials':
      return { ...screen, page: Math.min(Math.max(screen.page || 0, 0), materialPages(protocol, scaleOf(state, id), state.values[id]).length - 1) };
    default:
      // A screen this version does not know (a damaged save, or one from a newer build).
      return HOME;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** A saved timer that can be used: one of the known states, and an end time while it counts. */
function usableTimer(timer: unknown): timer is TimerState {
  if (!isObject(timer)) return false;
  if (timer.status === 'running') return typeof timer.endsAt === 'number' && Number.isFinite(timer.endsAt);
  return timer.status === 'roundDone' || timer.status === 'done';
}

/**
 * Repairs the shape of a saved run without looking at the protocol: entries that are not
 * there at all (null) are dropped, everything else is kept as it is. A run that is not even
 * an object is given up.
 */
function repairRun(run: unknown): Run | undefined {
  if (!isObject(run)) return undefined;
  const saved = run as unknown as Run;
  const timers: Record<number, TimerState> = {};
  for (const [key, timer] of Object.entries(isObject(saved.timers) ? saved.timers : {})) {
    // A counting timer without an end time would show "0:00 left" for good and swallow every tap.
    if (usableTimer(timer)) timers[Number(key)] = timer;
  }
  const events = Array.isArray(saved.events) ? saved.events : [];
  const kept = events.every(isObject) ? events : events.filter(isObject);
  const whole = kept === saved.events && isObject(saved.timers) && Object.keys(timers).length === Object.keys(saved.timers).length;
  return whole ? saved : { ...saved, timers, events: kept };
}

/** Fits a run to the protocol text as it is now: indices in range, nothing left on a step that cannot have it. */
function normalizeRun(protocol: Protocol, run: Run): Run {
  const last = protocol.steps.length - 1;
  const inRange = <T,>(record: Record<number, T> | undefined, keep: (index: number, value: T) => T | undefined): Record<number, T> => {
    const out: Record<number, T> = {};
    for (const [key, value] of Object.entries(record ?? {})) {
      const index = Number(key);
      if (!(index >= 0 && index <= last)) continue;
      const kept = keep(index, value as T);
      if (kept !== undefined) out[index] = kept;
    }
    return out;
  };
  const scale = typeof run.scale === 'number' && Number.isFinite(run.scale) && run.scale > 0 ? run.scale : 1;
  const done = inRange(run.done, (_i, at) => at);
  // Anything but a whole number cannot be a place in the list: fall back to where the work stands.
  const firstOpen = protocol.steps.findIndex((_step, i) => done[i] === undefined);
  const stepIndex = Number.isInteger(run.stepIndex) ? run.stepIndex : Math.max(firstOpen, 0);
  return {
    ...run,
    stepIndex: Math.min(Math.max(stepIndex, 0), last),
    done,
    timers: inRange(run.timers, (i, timer) => (protocol.steps[i].timer ? timer : undefined)),
    counts: inRange(run.counts, (i, count) => {
      const target = protocol.steps[i].count;
      return target ? Math.min(count, target) : undefined;
    }),
    held: inRange(run.held, (i, at) => (protocol.steps[i].hold ? at : undefined)),
    scale,
    events: Array.isArray(run.events) ? run.events : [],
  };
}

/** Makes loaded/edited state self-consistent: fills in defaults, drops runs of deleted protocols, clamps indices. */
export function normalize(input: AppState): AppState {
  const state: AppState = {
    ...input,
    runs: input.runs ?? {},
    history: input.history ?? {},
    values: input.values ?? {},
    builtins: input.builtins ?? [],
    scales: input.scales ?? {},
    // An entry that is not there at all (null in a damaged save) is dropped; the others are kept.
    quickTimers: Array.isArray(input.quickTimers) ? input.quickTimers.filter(isObject) : [],
    events: Array.isArray(input.events) ? input.events.filter(isObject) : [],
    recent: Array.isArray(input.recent) ? input.recent : [],
    settings: { ...DEFAULT_SETTINGS, ...(input.settings ?? {}) },
  };
  const ids = new Set(state.protocols.map((p) => p.id));
  const runs: Record<string, Run> = {};
  const history: Record<string, Run[]> = {};
  const values: Record<string, string[]> = {};
  const scales: Record<string, number> = {};
  for (const protocol of state.protocols) {
    const id = protocol.id;
    const kept = state.values[id];
    if (kept?.length && blankTotal(protocol) > 0) values[id] = kept.slice(0, blankTotal(protocol));
    const scale = state.scales[id];
    if (typeof scale === 'number' && Number.isFinite(scale) && scale > 0 && scale !== 1) scales[id] = scale;
    // A text that has no steps right now (a slip in the editor) must not cost the run or the
    // records: with no step to fit them to, they are kept exactly as they are.
    const fit = (run: Run): Run => (protocol.steps.length ? normalizeRun(protocol, run) : run);
    const current = repairRun(state.runs[id]);
    if (current) runs[id] = fit(current);
    const past = (Array.isArray(state.history[id]) ? state.history[id] : []).flatMap((run) => repairRun(run) ?? []);
    // An earlier run without stored values had none filled in. Saying so here keeps the
    // values typed for the next run out of its record.
    if (past.length) history[id] = past.slice(0, HISTORY_LIMIT).map((run) => fit(run.values ? run : { ...run, values: [] }));
  }
  const next: AppState = {
    ...state,
    runs,
    history,
    values,
    scales,
    recent: state.recent.filter((id, i, all) => ids.has(id) && all.indexOf(id) === i).slice(0, RECENT_LIMIT),
    // A calendar entry outlives its protocol; it just loses the link.
    events: state.events.map((e) => (e.protocolId && !ids.has(e.protocolId) ? { ...e, protocolId: undefined, stepIndex: undefined } : e)),
  };
  return ackVisible({ ...next, screen: normalizeScreen(next) });
}

/* ---------- run helpers ---------- */

function withRun(state: AppState, run: Run): AppState {
  return { ...state, runs: { ...state.runs, [run.protocolId]: run } };
}

/**
 * Appends to the run's record, keeping it in time order: a timer that ended while the phone
 * slept is logged late (`t` earlier than `now`) and belongs before what was logged since.
 * If the clock itself was set back (`now` earlier than the last entry), nothing is sorted:
 * the record stays in the order things happened.
 */
function log(state: AppState, protocol: Protocol, run: Run, t: number, step: number, kind: RunEvent['kind'], info?: string, now = t): Run {
  const target = protocol.steps[step];
  const event: RunEvent = { t, step, kind };
  if (info) event.info = info;
  // A finished run names its steps with its own values; the live ones are already the next run's.
  const values = run.finishedAt !== undefined ? run.values : state.values[protocol.id];
  if (target) event.label = stepLabel(resolved(target, values, run.scale), step);
  const events = [...run.events];
  let at = events.length;
  const last = events[at - 1];
  if (!last || now >= last.t) while (at > 0 && events[at - 1].t > t) at--;
  events.splice(at, 0, event);
  return { ...run, events };
}

/** The lines of a protocol that have a fill-in blank, as they read with the given values. */
function valueLines(protocol: Protocol, values: readonly string[] | undefined, scale: number): string[] {
  const lines: string[] = [];
  for (const step of protocol.steps) {
    if (!step.blankCount) continue;
    const original = stepLines(step);
    stepLines(resolveStep(step, values, scale)).forEach((line, i) => {
      if (original[i].text.match(BLANK)) lines.push(line.text);
    });
  }
  return lines;
}

function summarize(protocol: Protocol, run: Run, values: readonly string[]): RunSummary {
  const scale = run.scale ?? 1;
  const unchecked: string[] = [];
  protocol.steps.forEach((step, index) => {
    if (run.done[index] === undefined) unchecked.push(stepLabel(resolveStep(step, values, scale), index));
  });
  return { title: protocol.title, valueLines: valueLines(protocol, values, scale), stepCount: protocol.steps.length, unchecked };
}

/**
 * Closes a run's record: it gets its own copy of the values and the summary, taken from the
 * protocol text as it is at this moment. From here on neither an edit of the text nor values
 * typed for the next run can change what the record says.
 */
function seal(protocol: Protocol, run: Run, values: readonly string[]): Run {
  return { ...run, values: [...values], summary: summarize(protocol, run, values) };
}

/**
 * Seals a run that is over (finished, or filed under history) but has no summary yet, as
 * runs saved by earlier versions do. Such a run without stored values had none filled in.
 */
function sealPast(protocol: Protocol, run: Run): Run {
  return run.summary || !protocol.steps.length ? run : seal(protocol, run, run.values ?? []);
}

function newRun(state: AppState, protocol: Protocol, now: number, stepIndex = 0): Run {
  const scale = state.scales[protocol.id] ?? 1;
  const makes = makesText(protocol, scale);
  const info = scale !== 1 ? `scale ${formatScale(scale)}${makes ? `, makes ${makes}` : ''}` : undefined;
  const base: Run = { protocolId: protocol.id, startedAt: now, stepIndex, done: {}, timers: {}, counts: {}, held: {}, scale, events: [] };
  return log(state, protocol, base, now, stepIndex, 'started', info);
}

/**
 * Moves the protocol's current run into its history, with its own record, so a new one can
 * start. A run that was still in progress takes the fill-in values with it: they were typed
 * for that prep, and the next one starts with open blanks. A finished run already has its
 * copy, and what has been typed since then is for the run about to start.
 */
function archive(state: AppState, id: string): AppState {
  const run = state.runs[id];
  const protocol = getProtocol(state, id);
  if (!run || !protocol) return state;
  const inProgress = run.finishedAt === undefined;
  const kept = inProgress ? seal(protocol, run, state.values[id] ?? []) : sealPast(protocol, run);
  const runs = { ...state.runs };
  delete runs[id];
  const values = { ...state.values };
  if (inProgress) delete values[id];
  return { ...state, runs, values, history: { ...state.history, [id]: [kept, ...(state.history[id] ?? [])].slice(0, HISTORY_LIMIT) } };
}

function startTimer(state: AppState, protocol: Protocol, run: Run, index: number, round: number, now: number): Run {
  const step = protocol.steps[index];
  if (!step.timer) return run;
  const timer: TimerState = {
    status: 'running',
    round,
    startedAt: now,
    endsAt: now + step.timer.seconds * 1000,
    acked: true,
  };
  const info = step.timer.rounds > 1 ? `round ${round + 1}/${step.timer.rounds}, ${formatTimer({ ...step.timer, rounds: 1 })}` : formatTimer(step.timer);
  return log(state, protocol, { ...run, timers: { ...run.timers, [index]: timer } }, now, index, 'timer-start', info);
}

/** Checks a timed step off because the work has gone on past it, with the time it really took. */
function checkOffMovedOn(state: AppState, protocol: Protocol, run: Run, index: number, at: number, now: number): Run {
  const started = run.timers[index]?.startedAt;
  const took = started !== undefined ? `${formatClock((at - started) / 1000)} after timer start, ` : '';
  return log(state, protocol, { ...run, done: { ...run.done, [index]: at } }, at, index, 'step-done', `${took}checked off by moving on`, now);
}

/** Whether the work has gone on past a step: a later step is checked off or has had its timer started. */
function movedPast(run: Run, index: number): boolean {
  return [...Object.keys(run.done), ...Object.keys(run.timers)].some((key) => Number(key) > index);
}

/**
 * Starting or finishing a later step means earlier timed steps are over: one whose timer
 * has run out but was never tapped is checked off here, with the time it really took.
 * Without this its "time's up" line would stay up, and a range timer would later claim
 * its limit was passed on a step the user left in time. (A timer that is still counting
 * is left alone, parallel timers being the point; tick closes its step when it ends.)
 */
function settleEarlier(state: AppState, protocol: Protocol, run: Run, upTo: number, now: number): Run {
  let next = run;
  for (const [key, timer] of Object.entries(run.timers)) {
    const index = Number(key);
    const step = protocol.steps[index];
    if (index >= upTo || !step || timer.status !== 'done') continue;
    if (next.done[index] === undefined) {
      if (step.hold && next.held[index] === undefined) continue;
      next = checkOffMovedOn(state, protocol, next, index, now, now);
    }
    // Carrying on is also the answer to "that timer ended": its line comes down.
    if (!timer.acked) next = { ...next, timers: { ...next.timers, [index]: { ...timer, acked: true } } };
  }
  return next;
}

function touch(state: AppState, id: string): AppState {
  if (state.recent[0] === id) return state;
  return { ...state, recent: [id, ...state.recent.filter((r) => r !== id)].slice(0, RECENT_LIMIT) };
}

function goToStep(state: AppState, run: Run, index: number): AppState {
  return ackVisible({
    ...touch(withRun(state, { ...run, stepIndex: index }), run.protocolId),
    screen: { kind: 'step', protocolId: run.protocolId, page: 0 },
  });
}

function finishRun(state: AppState, protocol: Protocol, run: Run, now: number): AppState {
  const id = protocol.id;
  // Always its own copy, also when nothing was filled in: what is typed later is for the next run.
  const used = state.values[id] ?? [];
  const finished = log(state, protocol, { ...run, finishedAt: now, values: [...used] }, now, run.stepIndex, 'finished');
  // The values belong to this prep. The next one starts blank, so an old lot number is never carried over unseen.
  const values = { ...state.values };
  delete values[id];
  return { ...withRun(state, seal(protocol, finished, used)), values, screen: { kind: 'finished', protocolId: id } };
}

/** Marks finished timers the user is now looking at as seen. */
function ackVisible(state: AppState): AppState {
  const screen = state.screen;
  if (screen.kind === 'timers') {
    let next = state;
    if (state.quickTimers.some((q) => q.status === 'done' && !q.acked)) {
      next = { ...next, quickTimers: state.quickTimers.map((q) => (q.status === 'done' && !q.acked ? { ...q, acked: true } : q)) };
    }
    for (const run of Object.values(state.runs)) {
      if (!Object.values(run.timers).some((t) => !t.acked)) continue;
      const timers: Record<number, TimerState> = {};
      for (const [key, timer] of Object.entries(run.timers)) timers[Number(key)] = timer.acked ? timer : { ...timer, acked: true };
      next = withRun(next, { ...run, timers });
    }
    return next;
  }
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
  if (step.blankCount) {
    const original = stepLines(step);
    stepLines(viewStep(state, protocol, index)).forEach((line, i) => {
      if (!original[i].text.match(BLANK)) return;
      parts.push(i === 0 && step.code ? line.text.slice(step.code.length).trim() : line.text);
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
  return { ...touch(state, id), screen: { kind: 'menu', protocolId: id } };
}

/**
 * Opens the protocol a calendar entry points to. With a run in progress that is the run,
 * wherever it stands. Without one, an entry that names a later step ("Feed: replace 0.5 mL"
 * is card 21.1, not the day 1 cards before it) asks whether to start there, exactly as
 * picking that step from the list does; an entry for the whole protocol opens its menu,
 * where open values and the batch scale are shown before "Start".
 */
export function openEvent(state: AppState, eventId: string, _now: number): AppState {
  const event = state.events.find((e) => e.id === eventId);
  const protocol = event?.protocolId ? getProtocol(state, event.protocolId) : undefined;
  if (!event || !protocol) return state;
  const index = event.stepIndex;
  const startsLater = index !== undefined && Number.isInteger(index) && index > 0 && index < protocol.steps.length;
  if (activeRun(state, protocol.id) || !startsLater) return openProtocol(state, protocol.id);
  return { ...touch(state, protocol.id), screen: { kind: 'confirmStart', protocolId: protocol.id, index } };
}

let quickSerial = 0;

/** Starts a free-standing timer. An empty label becomes "Timer 5 min". */
export function addQuickTimer(state: AppState, label: string, seconds: number, now: number): AppState {
  if (!(seconds > 0) || !Number.isFinite(seconds)) return state;
  const base = label.trim() || `Timer ${formatDuration(seconds)}`;
  let name = base;
  for (let n = 2; state.quickTimers.some((q) => q.label === name); n++) name = `${base} (${n})`;
  const quick: QuickTimer = {
    id: `q${now.toString(36)}${(quickSerial++).toString(36)}`,
    label: name,
    seconds: Math.round(seconds),
    startedAt: now,
    endsAt: now + Math.round(seconds) * 1000,
    status: 'running',
    acked: true,
  };
  return { ...state, quickTimers: [...state.quickTimers, quick] };
}

export function stopQuickTimer(state: AppState, id: string): AppState {
  return normalize({ ...state, quickTimers: state.quickTimers.filter((q) => q.id !== id) });
}

export function clearFinishedTimers(state: AppState): AppState {
  return normalize({ ...state, quickTimers: state.quickTimers.filter((q) => q.status !== 'done') });
}

function startFresh(state: AppState, protocol: Protocol, now: number, index: number): AppState {
  if (!protocol.steps.length) return state;
  const cleared = archive(state, protocol.id);
  return goToStep(cleared, newRun(cleared, protocol, now, index), index);
}

export function applyAct(state: AppState, act: Act, now: number): AppState {
  const screen = state.screen;
  switch (act.t) {
    case 'home':
      return { ...state, screen: HOME };
    case 'library':
      return { ...state, screen: { kind: 'library', list: act.list, page: 0 } };
    case 'open':
      return openProtocol(state, act.id);
    case 'page':
      if (screen.kind === 'sections' || screen.kind === 'steps') {
        return normalize({ ...state, screen: { ...screen, from: Math.max(0, screen.from + act.delta * STEPS_PAGE_SIZE) } });
      }
      if (screen.kind === 'library' || screen.kind === 'materials' || screen.kind === 'timers' || screen.kind === 'today') {
        return normalize({ ...state, screen: { ...screen, page: Math.max(0, screen.page + act.delta) } });
      }
      return state;
    case 'timers':
      return ackVisible({ ...state, screen: { kind: 'timers', page: 0 } });
    case 'timerNew':
      return { ...state, screen: { kind: 'timerNew' } };
    case 'quickStart':
      return ackVisible({ ...addQuickTimer(state, '', act.seconds, now), screen: { kind: 'timers', page: 0 } });
    case 'quickStop':
      return ackVisible({ ...stopQuickTimer(state, act.id), screen: { kind: 'timers', page: 0 } });
    case 'quickClear':
      return ackVisible({ ...clearFinishedTimers(state), screen: { kind: 'timers', page: 0 } });
    case 'today':
      return { ...state, screen: { kind: 'today', page: 0 } };
    case 'event':
      return state.events.some((e) => e.id === act.id) ? { ...state, screen: { kind: 'event', eventId: act.id } } : state;
    case 'eventToggle':
      return { ...toggleEvent(state, act.id), screen: { kind: 'today', page: 0 } };
    case 'eventOpen':
      return openEvent(state, act.id, now);
    case 'handsFree':
      return setSettings(state, { handsFree: !state.settings.handsFree });
    default:
      break;
  }

  if (!('protocolId' in screen)) return state;
  const protocol = getProtocol(state, screen.protocolId);
  if (!protocol) return { ...state, screen: HOME };
  const id = protocol.id;
  const run = activeRun(state, id);
  const stepScreen: Screen = { kind: 'step', protocolId: id, page: 0 };

  switch (act.t) {
    case 'menu':
      return { ...state, screen: { kind: 'menu', protocolId: id } };
    case 'start':
    case 'restart':
      return startFresh(state, protocol, now, 0);
    case 'startAt':
      return run || act.index < 0 || act.index >= protocol.steps.length ? state : startFresh(state, protocol, now, act.index);
    case 'resume':
      return run ? goToStep(state, run, run.stepIndex) : state;
    case 'todo': {
      const todo = run ? nextTodo(run, protocol) : undefined;
      return run && todo !== undefined ? goToStep(state, run, todo) : state;
    }
    case 'valuesHelp': {
      const open = blankTotal(protocol) - filledCount(state, protocol);
      return showNote(state, protocol.title, [
        `${open} value${open === 1 ? '' : 's'} still blank.`,
        'Open the phone app, find this',
        'protocol and tap "Fill in values".',
        'Do it before putting gloves on.',
      ]);
    }
    case 'scalePick':
      return run ? state : { ...state, screen: { kind: 'scale', protocolId: id } };
    case 'scale':
      return run ? state : { ...setScale(state, id, act.factor), screen: { kind: 'menu', protocolId: id } };
    case 'steps': {
      const current = run?.stepIndex ?? 0;
      if (usesSectionList(protocol)) {
        return { ...state, screen: { kind: 'sections', protocolId: id, from: sectionIndexOf(protocol, current) } };
      }
      return { ...state, screen: { kind: 'steps', protocolId: id, from: current } };
    }
    case 'section': {
      const section = sectionsOf(protocol)[act.index];
      if (!section) return state;
      const inside = run && run.stepIndex >= section.first && run.stepIndex < section.first + section.count;
      return { ...state, screen: { kind: 'steps', protocolId: id, from: inside ? run.stepIndex : section.first, section: act.index } };
    }
    case 'materials':
      return { ...state, screen: { kind: 'materials', protocolId: id, page: 0 } };
    case 'askRestart':
      return run ? { ...state, screen: { kind: 'confirmRestart', protocolId: id } } : state;
    case 'jump': {
      if (act.index < 0 || act.index >= protocol.steps.length) return state;
      // Without a run the step list is for reading; starting in the middle is asked for explicitly.
      if (!run) return { ...state, screen: { kind: 'confirmStart', protocolId: id, index: act.index } };
      const moved = run.stepIndex !== act.index ? log(state, protocol, run, now, act.index, 'jump') : run;
      return goToStep(state, moved, act.index);
    }
    case 'next':
      if (!run || run.stepIndex >= protocol.steps.length - 1) return state;
      return goToStep(state, run, run.stepIndex + 1);
    case 'prev':
      if (!run || run.stepIndex <= 0) return state;
      return goToStep(state, run, run.stepIndex - 1);
    case 'timerExtend': {
      const index = run ? timerTarget(run) : undefined;
      const timer = run && index !== undefined ? run.timers[index] : undefined;
      if (!run || index === undefined || !timer || run.done[index] !== undefined) return state;
      // A running timer gets a minute more; one that has run out starts counting one more minute.
      const base = timer.status === 'running' && timer.endsAt !== undefined ? Math.max(timer.endsAt, now) : now;
      // `over` stays: a limit that has been passed (and logged) is not passed a second time.
      const { endedAt: _endedAt, ...rest } = timer;
      const extended: TimerState = { ...rest, status: 'running', endsAt: base + EXTEND_SECONDS * 1000, acked: true };
      return withRun(state, log(state, protocol, { ...run, timers: { ...run.timers, [index]: extended } }, now, index, 'timer-extend', '+1 min'));
    }
    case 'reset': {
      if (!run) return state;
      const index = run.stepIndex;
      if (!run.timers[index] && !run.counts[index]) return state;
      const timers = { ...run.timers };
      const counts = { ...run.counts };
      delete timers[index];
      delete counts[index];
      return withRun(state, log(state, protocol, { ...run, timers, counts }, now, index, 'timer-reset'));
    }
    case 'undo': {
      if (!run) return state;
      const here = run.stepIndex;
      if (run.done[here] === undefined && (run.counts[here] ?? 0) > 0) {
        const counts = { ...run.counts, [here]: run.counts[here] - 1 };
        return { ...withRun(state, log(state, protocol, { ...run, counts }, now, here, 'undo', 'one count taken back')), screen: stepScreen };
      }
      let last: number | undefined;
      for (const [key, at] of Object.entries(run.done)) {
        if (last === undefined || at >= run.done[last]) last = Number(key);
      }
      if (last === undefined) return state;
      const done = { ...run.done };
      delete done[last];
      let undone: Run = { ...run, done };
      // A limit that passed while the step was checked off was not overrun: the card shows
      // how long it has been, but nothing is logged or announced for that time.
      const max = protocol.steps[last]?.timer?.maxSeconds;
      const timer = run.timers[last];
      if (timer && !timer.over && timer.status !== 'running' && max !== undefined && timer.startedAt !== undefined && now >= timer.startedAt + max * 1000) {
        undone = { ...undone, timers: { ...undone.timers, [last]: { ...timer, over: true } } };
      }
      return goToStep(state, log(state, protocol, undone, now, last, 'undo', 'check-off taken back'), last);
    }
    case 'flagPick':
      return run ? { ...state, screen: { kind: 'flag', protocolId: id } } : state;
    case 'flag':
      if (!run) return state;
      return { ...withRun(state, log(state, protocol, run, now, run.stepIndex, 'flag', act.reason)), screen: stepScreen };
    default:
      return state;
  }
}

type StepScreen = Extract<Screen, { kind: 'step' }>;

/**
 * A timer of this run that is counting right now, if any. One that waits between rounds is
 * not: it needs a tap to go on, ending the run cancels nothing, and blocking on it would
 * lock the run until every round had been tapped through.
 */
export function countingTimer(run: Run): number | undefined {
  const entry = Object.entries(run.timers).find(([, t]) => t.status === 'running');
  return entry ? Number(entry[0]) : undefined;
}

/**
 * The main action on a step. In order: turn the page of a long step until its last page is
 * up, confirm a stop point (two taps), start its timer, count a repetition, check it off
 * and move on. On the last step the first tap checks it off and a further tap ends the
 * run, but never while one of the run's timers is still counting: ending the run would
 * silently cancel that timer.
 */
function tapStep(state: AppState, protocol: Protocol, run: Run, screen: StepScreen, now: number): AppState {
  const index = run.stepIndex;
  const step = protocol.steps[index];
  const isLast = index >= protocol.steps.length - 1;
  const here: StepScreen = { kind: 'step', protocolId: protocol.id, page: screen.page };
  const stay = (next: Run, extra: Partial<StepScreen> = {}): AppState => ({ ...withRun(state, next), screen: { ...here, ...extra } });
  let current = run;

  if (current.done[index] === undefined) {
    // Warnings and notes sit at the end of a long step. Until its last page is up a tap only
    // turns the page: no stop point is confirmed, no timer started and nothing checked off unread.
    if (screen.page < pageCount(state, protocol, index) - 1) return { ...state, screen: { ...here, page: screen.page + 1 } };

    if (step.hold && current.held[index] === undefined) {
      if (!isArmed(screen, now)) return { ...state, screen: { ...here, armedAt: now } };
      const open = openBlanks(state, protocol, step);
      const info = open ? `${open} value${open === 1 ? '' : 's'} left blank` : undefined;
      current = log(state, protocol, { ...current, held: { ...current.held, [index]: now } }, now, index, 'stop-confirmed', info);
      // With a timer or tally still to do, confirming is its own step; otherwise it is also the check-off.
      if (step.timer || step.count) return stay(current);
    }

    const timer = current.timers[index];
    if (step.timer) {
      if (!timer) return stay(startTimer(state, protocol, settleEarlier(state, protocol, current, index, now), index, 0, now));
      if (timer.status === 'roundDone') return stay(startTimer(state, protocol, current, index, timer.round + 1, now));
      // While it counts, a tap does nothing: a second touch must not carry the user to a card that looks the same.
      if (timer.status === 'running') return state;
    }

    if (step.count && (current.counts[index] ?? 0) < step.count) {
      return stay({ ...current, counts: { ...current.counts, [index]: (current.counts[index] ?? 0) + 1 } });
    }

    const info = doneInfo(state, protocol, current, index, now);
    current = settleEarlier(state, protocol, current, index, now);
    current = log(state, protocol, { ...current, done: { ...current.done, [index]: now } }, now, index, 'step-done', info);
    if (!isLast) return goToStep(state, current, index + 1);
    return stay(current, countingTimer(current) !== undefined ? { blocked: 'timers' } : {});
  }

  // Already checked off: a tap only moves on, and writes nothing more into the record.
  if (!isLast) return goToStep(state, current, index + 1);
  if (countingTimer(current) !== undefined) return stay(current, { blocked: 'timers' });
  return finishRun(state, protocol, current, now);
}

/** Handles one input from the glasses (or the phone preview). */
export function reduceGesture(state: AppState, gesture: Gesture, now: number): AppState {
  const screen = state.screen;

  if (gesture.type === 'select') {
    const item = screenItems(state, now)[gesture.index];
    return item ? applyAct(state, item.act, now) : state;
  }
  if (gesture.type === 'menu') {
    if (screen.kind !== 'step') return state;
    const entry = STEP_MENU.find((m) => m.id === gesture.id);
    return entry ? applyAct(state, entry.act, now) : state;
  }

  switch (screen.kind) {
    case 'home':
      return state; // double-tap on the home screen is handled by the host (exit prompt)
    case 'confirmExit':
      return gesture.type === 'tap' || gesture.type === 'double' ? { ...state, screen: HOME } : state;
    case 'library':
    case 'today':
      return gesture.type === 'double' || (gesture.type === 'tap' && screen.kind === 'today') ? { ...state, screen: HOME } : state;
    case 'note': {
      if (gesture.type !== 'tap' && gesture.type !== 'double') return state;
      // Back to what the note covered (the step of a run in progress, usually), not to the home screen.
      const uncovered = { ...state, screen: screen.back ?? HOME };
      return { ...uncovered, screen: normalizeScreen(uncovered) };
    }
    case 'timers': {
      const pages = Math.max(1, Math.ceil(allTimers(state).length / TIMER_LINES));
      if (gesture.type === 'double') return { ...state, screen: HOME };
      if (gesture.type === 'tap') return { ...state, screen: { kind: 'timerNew' } };
      if (gesture.type === 'down' && screen.page < pages - 1) return { ...state, screen: { kind: 'timers', page: screen.page + 1 } };
      if (gesture.type === 'up' && screen.page > 0) return { ...state, screen: { kind: 'timers', page: screen.page - 1 } };
      return state;
    }
    case 'timerNew':
      return gesture.type === 'double' ? ackVisible({ ...state, screen: { kind: 'timers', page: 0 } }) : state;
    case 'event':
      return gesture.type === 'double' ? { ...state, screen: { kind: 'today', page: 0 } } : state;
    default:
      break;
  }

  if (!('protocolId' in screen)) return state;
  const protocol = getProtocol(state, screen.protocolId);
  if (!protocol) return { ...state, screen: HOME };
  const id = protocol.id;
  const menu: Screen = { kind: 'menu', protocolId: id };

  switch (screen.kind) {
    case 'step': {
      const run = activeRun(state, id);
      if (!run) return { ...state, screen: menu };
      const step = protocol.steps[run.stepIndex];
      const pages = pageCount(state, protocol, run.stepIndex);
      const plain: StepScreen = { kind: 'step', protocolId: id, page: screen.page };
      if (gesture.type === 'double') return { ...state, screen: menu };
      if (gesture.type === 'down') {
        if (screen.page < pages - 1) return { ...state, screen: { ...plain, page: screen.page + 1 } };
        if (step.hold && run.held[run.stepIndex] === undefined && run.done[run.stepIndex] === undefined) {
          return { ...state, screen: { ...plain, blocked: 'stop' } };
        }
        return applyAct({ ...state, screen: plain }, { t: 'next' }, now);
      }
      if (gesture.type === 'up') {
        if (screen.page > 0) return { ...state, screen: { ...plain, page: screen.page - 1 } };
        return applyAct({ ...state, screen: plain }, { t: 'prev' }, now);
      }
      return tapStep(state, protocol, run, screen, now);
    }
    case 'materials': {
      const pages = materialPages(protocol, scaleOf(state, id), state.values[id]).length;
      if (gesture.type === 'down' && screen.page < pages - 1) return { ...state, screen: { ...screen, page: screen.page + 1 } };
      if (gesture.type === 'up' && screen.page > 0) return { ...state, screen: { ...screen, page: screen.page - 1 } };
      if (gesture.type === 'tap' || gesture.type === 'double') return activeRun(state, id) ? applyAct(state, { t: 'resume' }, now) : { ...state, screen: menu };
      return state;
    }
    case 'finished':
      if (gesture.type === 'tap') return { ...state, screen: HOME };
      if (gesture.type === 'double') return { ...state, screen: menu };
      return state;
    case 'menu':
      return gesture.type === 'double'
        ? { ...state, screen: { kind: 'library', list: isRecipe(protocol) ? 'recipe' : 'protocol', page: 0 } }
        : state;
    case 'steps':
      if (gesture.type !== 'double') return state;
      return screen.section !== undefined ? applyAct(state, { t: 'steps' }, now) : { ...state, screen: menu };
    case 'confirmStart':
      return gesture.type === 'double' ? applyAct(state, { t: 'steps' }, now) : state;
    case 'flag':
      return gesture.type === 'double' ? applyAct(state, { t: 'resume' }, now) : state;
    case 'scale':
    case 'sections':
    case 'confirmRestart':
      return gesture.type === 'double' ? { ...state, screen: menu } : state;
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
      const viewing = next.screen.kind === 'timers' ||
        (next.screen.kind === 'step' && next.screen.protocolId === protocol.id && run.stepIndex === stepIndex);
      const open: Run = run;
      let current = timer;

      if (current.status === 'running' && current.endsAt !== undefined && current.endsAt <= now) {
        const lastRound = current.round >= step.timer.rounds - 1;
        const { endsAt, ...rest } = current;
        current = { ...rest, status: lastRound ? 'done' : 'roundDone', endedAt: endsAt, acked: viewing };
        const info = step.timer.rounds > 1 ? `round ${current.round + 1}/${step.timer.rounds}` : step.timer.maxSeconds !== undefined ? 'minimum reached' : undefined;
        run = log(next, protocol, { ...run, timers: { ...run.timers, [stepIndex]: current } }, endsAt, stepIndex, 'timer-end', info, now);
        // The wearer has already gone on to a later step: this one was left before its timer
        // ended, so it is over now. Left open it would later claim its limit was passed.
        const confirmed = !step.hold || run.held[stepIndex] !== undefined;
        if (lastRound && confirmed && run.done[stepIndex] === undefined && movedPast(run, stepIndex)) {
          run = checkOffMovedOn(next, protocol, run, stepIndex, endsAt, now);
        }
      }
      // Not "else": a page that slept through both the minimum and the limit records both.
      if (
        current.status !== 'running' && !current.over && step.timer.maxSeconds !== undefined && run.done[stepIndex] === undefined &&
        current.startedAt !== undefined && now >= current.startedAt + step.timer.maxSeconds * 1000
      ) {
        // A range timer ("2–3 min") has now passed its upper bound without being checked off.
        const limit = current.startedAt + step.timer.maxSeconds * 1000;
        current = { ...current, over: true, acked: viewing };
        run = log(next, protocol, { ...run, timers: { ...run.timers, [stepIndex]: current } }, limit, stepIndex, 'timer-over', undefined, now);
      }
      if (run === open) continue;
      next = withRun(next, run);
      // One alert per timer and pass, for the state it has ended up in.
      finished.push({ label: `${protocol.title} ${stepShort(step, stepIndex)}`, timer: current, protocol, stepIndex, step });
    }
  }
  if (next.quickTimers.some((q) => q.status === 'running' && q.endsAt <= now)) {
    const seen = next.screen.kind === 'timers';
    const quickTimers = next.quickTimers.map((q) => {
      if (q.status !== 'running' || q.endsAt > now) return q;
      const done: QuickTimer = { ...q, status: 'done', endedAt: q.endsAt, acked: seen };
      finished.push(quickRef(done));
      return done;
    });
    next = { ...next, quickTimers };
  }
  return { state: next, finished };
}

/* ---------- phone-side actions ---------- */

/** What identifies a step across an edit: its own text and lines. */
const signature = (step: Step) => [step.text, ...step.body].join('\n');

/** A step's words, lower-cased and without the punctuation around them. */
function wordsOf(step: Step): string[] {
  return signature(step).toLowerCase().split(/\s+/).map((word) => word.replace(/^[.,;:!?()"']+|[.,;:!?()"']+$/g, '')).filter(Boolean);
}

/** Whether two steps read like one step reworded: at least half the words of the longer one are in both. */
function alike(a: Step, b: Step): boolean {
  const pool = wordsOf(b);
  const mine = wordsOf(a);
  const longer = Math.max(mine.length, pool.length);
  let shared = 0;
  for (const word of mine) {
    const at = pool.indexOf(word);
    if (at < 0) continue;
    pool.splice(at, 1);
    shared++;
  }
  return longer > 0 && shared * 2 >= longer;
}

/**
 * Where each old step went: old index -> new index; steps that are gone are missing.
 * Steps are matched by content and order first. A step whose wording was touched has no
 * such match, so it is then looked for by position: when the old and the new text have the
 * same number of unmatched steps between two matched neighbours, they pair up in order.
 * That keeps a running timer through a typo fix. A pair that does not read alike is a
 * different step in the same place, which must not inherit a check-off.
 */
function stepMoves(before: Protocol, after: Protocol): Map<number, number> {
  const free = new Map<string, number[]>();
  after.steps.forEach((step, index) => {
    const key = signature(step);
    free.set(key, [...(free.get(key) ?? []), index]);
  });
  const moves = new Map<number, number>();
  before.steps.forEach((step, index) => {
    const next = free.get(signature(step))?.shift();
    if (next !== undefined) moves.set(index, next);
  });

  const taken = new Set(moves.values());
  const count = before.steps.length;
  let first = 0;
  while (first < count) {
    if (moves.has(first)) {
      first++;
      continue;
    }
    let last = first;
    while (last + 1 < count && !moves.has(last + 1)) last++;
    const below = first > 0 ? moves.get(first - 1)! : -1;
    const above = last + 1 < count ? moves.get(last + 1)! : after.steps.length;
    const gap: number[] = [];
    for (let index = below + 1; index < above; index++) if (!taken.has(index)) gap.push(index);
    if (gap.length === last - first + 1 && gap.length === above - below - 1) {
      gap.forEach((to, n) => {
        if (alike(before.steps[first + n], after.steps[to])) moves.set(first + n, to);
      });
    }
    first = last + 1;
  }
  return moves;
}

const sameTimer = (a: Step['timer'], b: Step['timer']): boolean =>
  !!a && !!b && a.seconds === b.seconds && a.rounds === b.rounds && a.maxSeconds === b.maxSeconds;

/**
 * Carries a run over an edit of its protocol. `dropped` names what could not follow, by old
 * step index: progress on a step that is gone, and a timer whose step now asks for another
 * length (it would go on counting for the old one).
 */
function remapRun(run: Run, before: Protocol, after: Protocol): { run: Run; dropped: { step: number; what: string }[] } {
  const moves = stepMoves(before, after);
  const dropped: { step: number; what: string }[] = [];
  const done: Run['done'] = {};
  const timers: Run['timers'] = {};
  const counts: Run['counts'] = {};
  const held: Run['held'] = {};
  const touched = new Set([run.done, run.timers, run.counts, run.held].flatMap((record) => Object.keys(record ?? {}).map(Number)));
  for (const from of [...touched].sort((a, b) => a - b)) {
    const to = moves.get(from);
    const wasDone = run.done[from] !== undefined;
    const timer = run.timers[from];
    if (to === undefined) {
      const what = wasDone ? 'check-off' : timer ? 'timer' : run.counts[from] ? 'count' : run.held[from] !== undefined ? 'stop confirmation' : undefined;
      if (what) dropped.push({ step: from, what });
      continue;
    }
    if (wasDone) done[to] = run.done[from];
    if (run.counts[from] !== undefined) counts[to] = run.counts[from];
    if (run.held[from] !== undefined) held[to] = run.held[from];
    if (!timer) continue;
    if (sameTimer(before.steps[from]?.timer, after.steps[to].timer)) timers[to] = timer;
    else if (!wasDone) dropped.push({ step: from, what: 'timer' });
  }
  const stepIndex = moves.get(run.stepIndex) ?? Math.min(run.stepIndex, after.steps.length - 1);
  return { run: { ...run, stepIndex, done, timers, counts, held }, dropped };
}

/** A name for each blank that survives an edit: the line it sits in and its position in that line. */
function blankKeys(protocol: Protocol): string[] {
  const keys: string[] = [];
  const seen = new Map<string, number>();
  for (const step of protocol.steps) {
    for (const line of stepLines(step)) {
      const count = line.text.match(BLANK)?.length ?? 0;
      for (let n = 0; n < count; n++) {
        const base = `${line.text}\u0000${n}`;
        const repeat = seen.get(base) ?? 0;
        seen.set(base, repeat + 1);
        keys.push(`${base}\u0000${repeat}`);
      }
    }
  }
  return keys;
}

/**
 * Saves an edited (or new) protocol. A run in progress follows its steps to their new
 * positions, and fill-in values follow their blanks, so inserting a line above a running
 * timer neither drops the timer nor checks off the wrong step. What an edit does take
 * from the run is written into its record. Runs that are over do not follow: their record
 * is closed against the text they ran on.
 */
export function saveProtocol(state: AppState, protocol: Protocol): AppState {
  const previous = getProtocol(state, protocol.id);
  if (!previous) return normalize({ ...state, protocols: [...state.protocols, protocol] });

  const protocols = state.protocols.map((p) => (p.id === protocol.id ? protocol : p));
  const values = { ...state.values };
  const old = values[protocol.id];
  if (old?.length) {
    const position = new Map(blankKeys(protocol).map((key, index) => [key, index]));
    const carried: string[] = [];
    blankKeys(previous).forEach((key, index) => {
      const to = position.get(key);
      if (to !== undefined && old[index]) carried[to] = old[index];
    });
    if (carried.length) values[protocol.id] = Array.from({ length: blankTotal(protocol) }, (_v, i) => carried[i] ?? '');
    else delete values[protocol.id];
  }

  const id = protocol.id;
  const runs = { ...state.runs };
  const history = { ...state.history };
  // Runs saved by an earlier version have no summary yet: this is the last moment the text they ran on is known.
  if (history[id]?.length) history[id] = history[id].map((past) => sealPast(previous, past));
  const run = runs[id];
  // With no steps on one side there is nothing to follow: the run stays as it is (see normalize).
  if (run && protocol.steps.length && previous.steps.length) {
    const inProgress = run.finishedAt === undefined;
    const moved = remapRun(inProgress ? run : sealPast(previous, run), previous, protocol);
    // The entries carry the step's old name; they are stamped with the time of the edit.
    runs[id] = inProgress
      ? moved.dropped.reduce((next, lost) => log(state, previous, next, protocol.updatedAt, lost.step, 'edit-drop', lost.what), moved.run)
      : moved.run;
  }
  return normalize({ ...state, protocols, values, runs, history });
}

export function deleteProtocol(state: AppState, id: string): AppState {
  return normalize({ ...state, protocols: state.protocols.filter((p) => p.id !== id) });
}

/**
 * Throws the protocol's current run away. With a run that was still in progress go the
 * fill-in values typed for it, so the next prep starts with open blanks; after a finished
 * run the values are already those of the next one and stay.
 */
export function discardRun(state: AppState, id: string): AppState {
  const run = state.runs[id];
  const runs = { ...state.runs };
  delete runs[id];
  const values = { ...state.values };
  if (run && run.finishedAt === undefined) delete values[id];
  return normalize({ ...state, runs, values });
}

/** Removes one earlier run from a protocol's history. */
export function discardPastRun(state: AppState, id: string, startedAt: number): AppState {
  const kept = (state.history[id] ?? []).filter((run) => run.startedAt !== startedAt);
  return normalize({ ...state, history: { ...state.history, [id]: kept } });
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

/** The values the most recent run of a protocol used, to offer as a starting point for the next. */
export function lastUsedValues(state: AppState, id: string): string[] | undefined {
  const runs = [state.runs[id], ...(state.history[id] ?? [])];
  return runs.find((run) => run?.values?.some((v) => v.trim()))?.values;
}

export function setValues(state: AppState, id: string, values: string[]): AppState {
  return getProtocol(state, id) ? normalize({ ...state, values: { ...state.values, [id]: [...values] } }) : state;
}

/** Sets the batch scale for the next run of a protocol or recipe. A run in progress keeps its own. */
export function setScale(state: AppState, id: string, factor: number): AppState {
  if (!getProtocol(state, id) || !Number.isFinite(factor) || factor <= 0 || factor > 1000) return state;
  return normalize({ ...state, scales: { ...state.scales, [id]: factor } });
}

export function setSettings(state: AppState, patch: Partial<Settings>): AppState {
  const settings = { ...state.settings, ...patch };
  if (!settings.headCalibration) settings.handsFree = false;
  return { ...state, settings };
}

/** Puts a short note on the glasses (a calculator result, for instance). */
export function showNote(state: AppState, title: string, lines: string[]): AppState {
  const covered = state.screen.kind === 'note' ? state.screen.back : state.screen;
  return { ...state, screen: { kind: 'note', title, lines, ...(covered && covered.kind !== 'home' ? { back: covered } : {}) } };
}

/** Adds a typed note to the current (or just finished) run's record, stamped with the time and the step in view. */
export function addNote(state: AppState, id: string, text: string, now: number): AppState {
  const run = state.runs[id];
  const protocol = getProtocol(state, id);
  const note = text.trim();
  if (!run || !protocol || !note) return state;
  return withRun(state, log(state, protocol, run, now, run.stepIndex, 'note', note));
}

/* ---------- calendar actions ---------- */

export function addEvents(state: AppState, events: PlanEvent[]): AppState {
  const known = new Set(state.events.map((e) => e.id));
  return normalize({ ...state, events: [...state.events, ...events.filter((e) => !known.has(e.id))] });
}

export function updateEvent(state: AppState, id: string, patch: Partial<PlanEvent>): AppState {
  return normalize({ ...state, events: state.events.map((e) => (e.id === id ? { ...e, ...patch, id } : e)) });
}

export function toggleEvent(state: AppState, id: string): AppState {
  return normalize({ ...state, events: state.events.map((e) => (e.id === id ? { ...e, done: !e.done } : e)) });
}

export function removeEvent(state: AppState, id: string): AppState {
  return normalize({ ...state, events: state.events.filter((e) => e.id !== id) });
}

/** Removes every entry that was created together as one plan. */
export function removePlan(state: AppState, planId: string): AppState {
  return normalize({ ...state, events: state.events.filter((e) => e.planId !== planId) });
}

/* ---------- run log ---------- */

/**
 * Plain-text record of a run, for pasting into a lab notebook. A run that finished or was
 * archived prints its own stored summary and values. `values` are the live fill-ins of the
 * protocol; only a run in progress reads them, since after that they belong to the next run.
 * (Runs saved by earlier versions have no summary and are read against today's text.)
 */
export function runLog(protocol: Protocol, run: Run, formatTime: (t: number) => string, values?: readonly string[]): string {
  const frozen = run.summary;
  const used = run.values ?? (run.finishedAt === undefined ? values : undefined);
  const scale = run.scale ?? 1;
  const name = (index: number) => {
    const step = protocol.steps[index];
    return step ? stepLabel(resolveStep(step, used, scale), index) : `Step ${index + 1}`;
  };
  const lines = [`${frozen?.title ?? protocol.title}`, `Started ${formatTime(run.startedAt)}`];

  const filled = frozen ? frozen.valueLines : valueLines(protocol, used, scale);
  if (filled.length) lines.push('Values:', ...filled.map((line) => `  ${line}`));

  for (const event of run.events) {
    const label = event.label ?? name(event.step);
    const extra = event.info ? ` (${event.info})` : '';
    const what: Record<RunEvent['kind'], string> = {
      started: `Run started${extra}`,
      'step-done': `Done: ${label}${event.info ? ` [${event.info}]` : ''}`,
      'stop-confirmed': `Stop point confirmed${extra}: ${label}`,
      'timer-start': `Timer started${extra}: ${label}`,
      'timer-end': `Timer finished${extra}: ${label}`,
      'timer-reset': `Timer or count reset: ${label}`,
      'timer-extend': `Timer ${event.info ?? 'extended'}: ${label}`,
      'timer-over': `Past the upper time limit: ${label}`,
      undo: `Undone${extra}: ${label}`,
      jump: `Jumped to: ${label}`,
      flag: `FLAGGED${extra}: ${label}`,
      note: `Note at ${label}: ${event.info ?? ''}`,
      'edit-drop': `Protocol edited, ${event.info ?? 'progress'} dropped: ${label}`,
      finished: 'Run finished',
    };
    lines.push(`${formatTime(event.t)}  ${what[event.kind]}`);
  }
  if (run.finishedAt !== undefined) {
    const total = frozen ? frozen.stepCount : protocol.steps.length;
    const unchecked = frozen ? frozen.unchecked : protocol.steps.map((_step, i) => i).filter((i) => run.done[i] === undefined).map(name);
    lines.push(`Total ${formatDuration((run.finishedAt - run.startedAt) / 1000)}, ${total - unchecked.length}/${total} steps checked off`);
    if (unchecked.length) lines.push('Not checked off:', ...unchecked.map((label) => `  ${label}`));
  }
  return lines.join('\n');
}
