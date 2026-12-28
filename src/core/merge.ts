import { stepShort } from './app';
import type { AppState, PlanEvent, Protocol, QuickTimer, Run, TimerState } from './types';

/**
 * Saved data that could only be read after the app had started (the Even app did not answer
 * at launch) arrives while the wearer may already be in the middle of something. Replacing
 * the page's state with it would drop a run, its record and its running timer without a
 * word. So the two are joined: the saved data is the base, and whatever this page has that
 * the saved data lacks is kept on top of it.
 *
 * Both states are expected normalized (core/app normalize). The result should be normalized
 * again: it can hold more past runs per protocol than are kept.
 */
export interface LateMerge {
  state: AppState;
  /** Titles of protocols whose run on this page was kept although the saved data did not have it. */
  kept: string[];
  /** Titles of protocols with two different runs; the one that is not current now is under the protocol's past runs. */
  filed: string[];
  /** Titles of protocols with two runs in progress where the saved one stayed current because it was further along. */
  resumed: string[];
  /** Quick timers started on this page and kept. */
  timers: number;
  /** Names of the free-standing timers that go on for timers of a filed run (see carryTimers). */
  carried: string[];
  /** One short sentence for the user. */
  message: string;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** True when `longer` is `shorter` with more entries after it: a later version of the same record. */
function extendsLog(longer: Run, shorter: Run): boolean {
  if (longer.startedAt !== shorter.startedAt || longer.events.length < shorter.events.length) return false;
  return shorter.events.every((event, i) => same(event, longer.events[i]));
}

const active = (run: Run | undefined): boolean => !!run && run.finishedAt === undefined;

/** A run that leaves the "current" slot takes its fill-in values along, so the values typed for the other run stay out of its record. */
const withValues = (run: Run, values: string[] | undefined): Run => (run.values ? run : { ...run, values: [...(values ?? [])] });

function byId<T extends { id: string }>(base: readonly T[], extra: readonly T[]): { all: T[]; added: T[] } {
  const known = new Set(base.map((item) => item.id));
  const added = extra.filter((item) => !known.has(item.id));
  return { all: [...base, ...added], added };
}

const list = (titles: string[]): string => titles.map((title) => `“${title}”`).join(', ');

/**
 * How far along a run is: its check-offs, its timer records and its tally taps. Of two runs
 * of one protocol that are both in progress, the one with more of these stays current.
 */
export function progress(run: Run): number {
  const taps = Object.values(run.counts ?? {}).reduce((sum, count) => sum + (count > 0 ? count : 0), 0);
  return Object.keys(run.done ?? {}).length + Object.keys(run.timers ?? {}).length + taps;
}

/** A title this long is cut in a carried timer's name, so that the step after it stays on the glasses' line. */
const TITLE_MAX = 30;

/**
 * A run in progress that is filed under the past runs must not take a counting timer with
 * it: nothing ends a timer in the history, so it would never be announced. Every timer of
 * the run that is still counting, or waiting between rounds, on a step not checked off goes
 * on as a free-standing timer named after the protocol and the step ("HotSHOT genotyping
 * step 2 (other run)"), with its real end time. The run's own timer entries are closed, and its record says where the timer went.
 * `taken` holds the names in use and is added to.
 */
function carryTimers(run: Run, protocol: Protocol | undefined, title: string, taken: Set<string>, now: number): { run: Run; quick: QuickTimer[] } {
  const quick: QuickTimer[] = [];
  const timers: Record<number, TimerState> = {};
  const events = [...run.events];
  let closed = false;
  for (const [key, timer] of Object.entries(run.timers ?? {})) {
    const index = Number(key);
    timers[index] = timer;
    const counting = timer.status === 'running' && typeof timer.endsAt === 'number';
    if (!counting && timer.status !== 'roundDone') continue;
    const { endsAt, ...rest } = timer;
    timers[index] = { ...rest, status: 'done', acked: true };
    closed = true;
    // A step that was checked off has no use for its timer any more (it is not shown either).
    if (run.done?.[index] !== undefined) continue;
    const step = protocol?.steps[index];
    const rounds = step?.timer?.rounds ?? 1;
    const short = title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX).trimEnd()}...` : title;
    // "(other run)" tells it from the same step's timer in the run that stays current, which reads the same otherwise.
    const base = `${short} ${step ? stepShort(step, index) : `step ${index + 1}`}${rounds > 1 ? ` round ${timer.round + 1}/${rounds}` : ''} (other run)`;
    let label = base;
    for (let n = 2; taken.has(label); n++) label = `${base} (${n})`;
    taken.add(label);
    const end = counting ? endsAt! : timer.endedAt ?? now;
    const startedAt = timer.startedAt ?? end - (step?.timer?.seconds ?? 0) * 1000;
    quick.push({
      // The same timer always gets the same id: saved data that arrives twice adds it once.
      id: `carried-${run.protocolId}-${run.startedAt.toString(36)}-${index}-${timer.round}`,
      label,
      seconds: Math.max(1, Math.round(step?.timer?.seconds ?? (end - startedAt) / 1000)),
      startedAt,
      endsAt: end,
      status: counting ? 'running' : 'done',
      ...(counting ? {} : { endedAt: end }),
      // One that is waiting between rounds has ended: it stays up until it has been seen.
      acked: counting,
    });
    events.push({ t: now, step: index, kind: 'note', info: `run set aside; its timer goes on under Timers as “${label}”` });
  }
  return closed ? { run: { ...run, timers, events }, quick } : { run, quick };
}

/**
 * `now` is only used for the record of a run that is filed with a timer still counting.
 */
export function mergeLate(current: AppState, saved: AppState, now = Date.now()): LateMerge {
  const protocolOf = (id: string): Protocol | undefined => current.protocols.find((p) => p.id === id) ?? saved.protocols.find((p) => p.id === id);
  const titleOf = (id: string): string => protocolOf(id)?.title ?? id;

  const runs: Record<string, Run> = { ...saved.runs };
  const history: Record<string, Run[]> = {};
  const values: Record<string, string[]> = { ...current.values, ...saved.values };
  const kept: string[] = [];
  const filed: string[] = [];
  const resumed: string[] = [];
  const carriedOver: QuickTimer[] = [];
  const names = new Set([...saved.quickTimers, ...current.quickTimers].map((q) => q.label));
  let screen = current.screen;

  const ids = new Set([...Object.keys(saved.runs), ...Object.keys(current.runs), ...Object.keys(saved.history), ...Object.keys(current.history)]);
  for (const id of ids) {
    const mine = current.runs[id];
    const theirs = saved.runs[id];
    let past: Run[] = [];
    if (mine && !theirs) {
      runs[id] = mine;
      if (current.values[id]) values[id] = current.values[id];
      kept.push(titleOf(id));
    } else if (mine && theirs && !same(mine, theirs)) {
      if (extendsLog(mine, theirs)) {
        // The saved run is an earlier state of the one on this page: nothing of it is missing here.
        runs[id] = mine;
        if (current.values[id]) values[id] = current.values[id];
      } else if (!extendsLog(theirs, mine)) {
        // Two different runs of one protocol: one stays current, the other is filed, never
        // dropped. A run in progress stays before a finished one. Of two in progress the one
        // that is further along stays (this page's when they are level): the wearer who found
        // the page without the run and started the protocol again has done little in the new
        // one, and the saved one may have a timer counting.
        const mineStays = active(mine) && active(theirs) ? progress(mine) >= progress(theirs) : active(mine) || !active(theirs);
        runs[id] = mineStays ? mine : theirs;
        let other = mineStays ? withValues(theirs, saved.values[id]) : withValues(mine, current.values[id]);
        // The same run may have been filed already (the same saved data read a second time).
        const known = [...(saved.history[id] ?? []), ...(current.history[id] ?? [])].some((run) => extendsLog(run, other));
        if (!known) {
          if (active(other)) {
            const moved = carryTimers(other, protocolOf(id), titleOf(id), names, now);
            other = moved.run;
            carriedOver.push(...moved.quick);
          }
          past = [other];
        }
        if (mineStays) {
          if (current.values[id]) values[id] = current.values[id];
          kept.push(titleOf(id));
        } else {
          // The values typed here were for the run that is filed now, and went with it.
          if (saved.values[id]) values[id] = saved.values[id];
          else delete values[id];
          if (active(mine)) resumed.push(titleOf(id));
          // The step on the glasses is the saved run's now: a page number or a stop point's first tap do not carry over to it.
          if (screen.kind === 'step' && screen.protocolId === id) screen = { kind: 'step', protocolId: id, page: 0 };
        }
        filed.push(titleOf(id));
      }
    }
    // Past runs of both sides, newest first, each once.
    for (const run of [...past, ...(saved.history[id] ?? []), ...(current.history[id] ?? [])]) {
      if (!history[id]?.some((other) => same(other, run))) (history[id] ??= []).push(run);
    }
    history[id]?.sort((a, b) => b.startedAt - a.startedAt);
  }

  // A run needs its protocol, and a protocol written on this page must not vanish either.
  const screenId = 'protocolId' in current.screen ? current.screen.protocolId : undefined;
  const needed = (p: Protocol): boolean => !p.builtin || !!runs[p.id] || !!history[p.id]?.length || p.id === screenId;
  const protocols = byId(saved.protocols, current.protocols.filter(needed));
  const builtins = [...saved.builtins];
  for (const p of protocols.added) if (p.builtin && !builtins.includes(p.builtin)) builtins.push(p.builtin);

  const own = byId<QuickTimer>(saved.quickTimers, current.quickTimers);
  const quickTimers = { all: byId<QuickTimer>(own.all, carriedOver).all, added: own.added };
  const carried = carriedOver.map((q) => q.label);
  const events = byId<PlanEvent>(saved.events, current.events);

  // A page nobody has used yet simply becomes the saved session, screen included, as at a normal start.
  const untouched = current.screen.kind === 'home' && !kept.length && !filed.length && !quickTimers.added.length;
  const state: AppState = {
    ...saved,
    protocols: protocols.all,
    builtins,
    runs,
    history,
    values,
    scales: { ...current.scales, ...saved.scales },
    quickTimers: quickTimers.all,
    events: events.all,
    recent: [...current.recent, ...saved.recent].filter((id, i, all) => all.indexOf(id) === i),
    screen: untouched ? saved.screen : screen,
  };

  // Which run was kept comes first: that is what the wearer has to know.
  const parts: string[] = [];
  if (kept.length) parts.push(`Your run of ${list(kept)} is kept.`);
  const others = filed.filter((title) => !resumed.includes(title));
  if (others.length) parts.push(`The other run of ${list(others)} is in its run log.`);
  if (resumed.length) parts.push(`The saved run of ${list(resumed)} is kept: it is further along. The run started here is in its run log.`);
  if (carried.length) parts.push(`${carried.length === 1 ? 'Its timer goes' : 'Their timers go'} on under Timers as ${list(carried)}.`);
  if (quickTimers.added.length) parts.push(quickTimers.added.length === 1 ? 'Your timer is kept.' : 'Your timers are kept.');
  const message = ['Saved data was read from the Even app.', ...parts].join(' ');
  return { state, kept, filed, resumed, timers: quickTimers.added.length, carried, message };
}
