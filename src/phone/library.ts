import { doneCount, isRecipe } from '../core/app';
import { formatDuration } from '../core/duration';
import { makesText } from '../core/parse';
import type { AppState, LibraryKind, Protocol, Run } from '../core/types';
import { clockText } from './views/timers';

/*
 * The decisions of the library tabs (Protocols, Recipes) that do not need a page to be made:
 * what a typed batch size means, what a card says, which run a button acts on. They are kept
 * apart from ui.ts so each one can be tested on its own.
 */

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/* ---------- batch size ---------- */

export type BatchNumber = { ok: true; value: number } | { ok: false; message: string };

/**
 * Reads a number typed into a batch field. A comma is a decimal comma, except that "1,000" is
 * not read at all: it could be one thousand or one, and a wrong guess is a batch a thousand
 * times off. (The same rule the step timers follow for "1,500 min".)
 */
export function readBatchNumber(text: string): BatchNumber {
  const typed = text.trim();
  const ambiguous = /^(\d+),(\d{3})$/.exec(typed);
  if (ambiguous) {
    const decimals = ambiguous[2].replace(/0+$/, '') || '0';
    return { ok: false, message: `Write ${ambiguous[1]}${ambiguous[2]} or ${ambiguous[1]}.${decimals}: "${typed}" could mean either.` };
  }
  const value = typed === '' ? NaN : Number(typed.replace(',', '.'));
  if (!Number.isFinite(value) || value <= 0) return { ok: false, message: 'Scale has to be a number above 0.' };
  return { ok: true, value };
}

/**
 * Whether a batch field's "change" event is the user entering the number (Enter, or leaving
 * the field). Taking a focused field off the page makes some browsers fire the same event:
 * that is the page being redrawn, and the digits typed so far were not entered.
 */
export function isUserCommit(event: { drawing: boolean; onPage: boolean }): boolean {
  return !event.drawing && event.onPage;
}

/**
 * What a store change does to the library list: nothing when the list would read the same,
 * a redraw later while one of its fields is in use (a redraw now would take the field away),
 * else a redraw now.
 */
export function listRedraw(change: { same: boolean; fieldInUse: boolean }): 'none' | 'later' | 'now' {
  if (change.same) return 'none';
  return change.fieldInUse ? 'later' : 'now';
}

/** The scale factor as the field shows it: three significant digits, so a small factor never reads "0". */
export function factorText(scale: number): string {
  return String(Number(scale.toPrecision(3)));
}

/** The batch amount as the field shows it, in the unit the recipe states. */
export function batchAmountText(base: number, scale: number): string {
  return String(Number((base * scale).toPrecision(4)));
}

/* ---------- cards ---------- */

function totalTimed(protocol: Protocol): number {
  return protocol.steps.reduce((sum, step) => sum + (step.timer ? step.timer.seconds * step.timer.rounds : 0), 0);
}

/** Written steps: the ones that are not ticked-off ingredients. They are told apart by what they are, not by where they stand. */
export function writtenStepCount(protocol: Pick<Protocol, 'steps'>): number {
  return protocol.steps.filter((step) => !step.ingredient).length;
}

/** The grey line of a card: what the protocol holds, and the batch it makes at this scale. */
export function cardMeta(protocol: Protocol, scale: number): string {
  const timers = protocol.steps.filter((s) => s.timer).length;
  return [
    isRecipe(protocol) ? plural(protocol.ingredients.length, 'ingredient') : '',
    plural(writtenStepCount(protocol), 'step'),
    timers ? `${plural(timers, 'timer')} (${formatDuration(totalTimed(protocol))})` : '',
    protocol.materials.length ? plural(protocol.materials.length, 'material') : '',
    protocol.makes ? `makes ${makesText(protocol, scale)}` : '',
  ].filter(Boolean).join(' · ');
}

/**
 * "2/3 checked" for a run. A run that is over says it from its own summary: the text may have
 * gained or lost steps since, and the record must not change with it.
 */
export function checkedText(run: Run, protocol: Pick<Protocol, 'steps'>): string {
  const summary = run.summary;
  if (summary) return `${summary.stepCount - summary.unchecked.length}/${summary.stepCount} checked`;
  return `${doneCount(run, protocol as Protocol)}/${protocol.steps.length} checked`;
}

/** The chip of a finished run. It names the day when that is not today: "Finished 28 Dec 23:59" must not read like this evening. */
export function finishedChip(run: Run, protocol: Pick<Protocol, 'steps'>, now: number): string {
  return `Finished ${clockText(run.finishedAt ?? now, now)} · ${checkedText(run, protocol)}`;
}

/** The local day, as a key: a card that says "yesterday" has to be drawn again when the day changes. */
export function dayKey(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** Everything the library list is drawn from. Two states with the same key give the same list. */
export function homeKey(state: AppState, list: LibraryKind, day: string): string {
  return JSON.stringify([list, day, state.protocols.map((p) => [p.id, p.updatedAt]), state.runs, state.values, state.scales, Object.keys(state.history)]);
}

/* ---------- leaving typed text ---------- */

export type TabTap = 'ignore' | 'keep' | 'warn' | 'reset';

/**
 * What a tap on a tab does. Typed text that was not saved (`dirty`) is never thrown away by
 * one tap: going to another section keeps it for the way back, and a tap on a library tab
 * while it is on screen needs a second one, as Cancel does.
 */
export function tabTapOutcome(tap: { sameTab: boolean; home: boolean; dirty: boolean; fromLibrary: boolean; toLibrary: boolean; armed: boolean }): TabTap {
  // The tab views (Timers, Setup…) have nothing to go back to: a tap on the one that is showing does nothing.
  if (tap.sameTab && (tap.home || !tap.fromLibrary)) return 'ignore';
  if (!tap.dirty) return 'reset';
  if (!tap.toLibrary || !tap.fromLibrary) return 'keep';
  return tap.armed ? 'reset' : 'warn';
}

/* ---------- run log ---------- */

/** The runs of a protocol, newest first: the current one, then the earlier ones. */
export function runsOf(state: AppState, id: string): Run[] {
  return [...(state.runs[id] ? [state.runs[id]] : []), ...(state.history[id] ?? [])];
}

/** The run the log view shows: the one that was picked, else the newest. */
export function shownRun(state: AppState, id: string, startedAt: number | undefined): Run | undefined {
  const runs = runsOf(state, id);
  return runs.find((r) => r.startedAt === startedAt) ?? runs[0];
}

/** Whether this run is the protocol's current one: the only one a note can be added to. */
export function isCurrentRun(state: AppState, id: string, startedAt: number): boolean {
  return state.runs[id]?.startedAt === startedAt;
}

/**
 * Changes when the list of runs, or which of them is the current one, changes: the moment the
 * log view's picker, note form and buttons have to be built again.
 */
export function logKey(state: AppState, id: string, startedAt: number | undefined): string {
  const current = state.runs[id];
  return JSON.stringify([
    runsOf(state, id).map((r) => r.startedAt),
    current ? [current.startedAt, current.finishedAt !== undefined] : null,
    shownRun(state, id, startedAt)?.startedAt ?? null,
  ]);
}

/* ---------- fill-in values ---------- */

/** Whether the form's fields no longer hold what is stored (the run was finished elsewhere, say). */
export function valuesDiffer(shown: readonly string[], stored: readonly string[] | undefined): boolean {
  return shown.some((value, i) => value !== (stored?.[i] ?? ''));
}

/* ---------- delete ---------- */

function recordsOf(state: AppState, id: string): { running: boolean; records: number } {
  const run = state.runs[id];
  const running = !!run && run.finishedAt === undefined;
  return { running, records: (state.history[id]?.length ?? 0) + (run && !running ? 1 : 0) };
}

function recordsText(state: AppState, id: string, its: string): string {
  const { running, records } = recordsOf(state, id);
  return [running ? `${its} run in progress` : '', records ? plural(records, 'run record') : ''].filter(Boolean).join(' and ');
}

/** The second label of Delete: it names what goes with the text, as things stand when the button is tapped. */
export function deleteConfirmLabel(state: AppState, id: string): string {
  const what = recordsText(state, id, 'the');
  return what ? `Delete with ${what}?` : 'Tap again to delete';
}

/** What to say after a delete. `before` is the state the protocol was deleted from. */
export function deletedMessage(before: AppState, id: string): string {
  const title = before.protocols.find((p) => p.id === id)?.title ?? 'Protocol';
  const what = recordsText(before, id, 'its');
  return what ? `Deleted ${title}, with ${what}.` : `Deleted ${title}.`;
}

/* ---------- save ---------- */

const LIST_NAME: Record<LibraryKind, string> = { protocol: 'Protocols', recipe: 'Recipes' };

/**
 * The tab to show after a save and what to say about it. An item lands in the list its text
 * puts it in (an Ingredients list makes a recipe), which need not be the list it was written from.
 */
export function saveOutcome(saved: { kinds: LibraryKind[]; skipped: number; lostValues: number }, tab: LibraryKind): { tab: LibraryKind; message: string } {
  const { kinds, skipped, lostValues } = saved;
  const other: LibraryKind = tab === 'recipe' ? 'protocol' : 'recipe';
  const elsewhere = kinds.filter((kind) => kind !== tab).length;
  const moved = kinds.length > 0 && elsewhere === kinds.length;
  const parts: string[] = [];
  if (!kinds.length) {
    parts.push(skipped === 1 ? 'Nothing saved: this text is already in the library.' : `Nothing saved: all ${skipped} are already in the library.`);
  } else {
    if (moved && kinds.length === 1) parts.push(other === 'protocol' ? 'Saved under Protocols: no Ingredients list.' : 'Saved under Recipes: it has an Ingredients list.');
    else if (moved) parts.push(`Saved ${kinds.length} under ${LIST_NAME[other]}.`);
    else if (elsewhere) parts.push(`Saved ${kinds.length}, ${elsewhere} of them under ${LIST_NAME[other]}.`);
    else parts.push(kinds.length > 1 ? `Saved ${kinds.length} ${tab === 'recipe' ? 'recipes' : 'protocols'}.` : 'Saved.');
    if (skipped) parts.push(`Skipped ${skipped} already in the library.`);
  }
  if (lostValues > 0) parts.push(`${plural(lostValues, 'filled-in value')} no longer matched a blank and ${lostValues === 1 ? 'was' : 'were'} cleared.`);
  return { tab: moved ? other : tab, message: parts.join(' ') };
}

/* ---------- editor preview ---------- */

export const UNTITLED = 'Untitled protocol';

/** Said under a block that has no name of its own: four pasted note-card files would otherwise all be saved under the same one. */
export function titleNotice(title: string, source: string): string {
  if (title !== UNTITLED) return '';
  // Someone may really have named it that.
  if (source.split('\n').some((line) => /^#\s+Untitled protocol\s*$/.test(line))) return '';
  return `No title line: will be saved as ${UNTITLED}. Add a first line like: # Day 0 isolation`;
}
