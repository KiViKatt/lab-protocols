import './calendar.css';
import {
  addEvents, getProtocol, isRecipe, localDate, openEvent, removeEvent, removePlan, toggleEvent, updateEvent,
} from '../../core/app';
import {
  agendaText, applyTemplate, eventsOn, formatDay, isValidDate, isValidTime, monthGrid, NEURON_CULTURE_PLAN, overdue,
  planProtocol, sortEvents, toIcs,
} from '../../core/schedule';
import type { AppState, PlanEvent, Protocol } from '../../core/types';
import { h } from '../dom';
import { openedText, type PhoneView, type ViewContext } from './context';

/* ====================================================================================
 * Pure parts (no DOM): grouping, counts, ids, validation. Unit-tested in
 * tests/calendarView.test.ts.
 * ==================================================================================== */

export interface AgendaGroup {
  /**
   * overdue: not done and before today · today · day: one coming day · earlier: done and
   * before today · undated: entries whose date is damaged (kept visible so they can be deleted).
   */
  kind: 'overdue' | 'today' | 'day' | 'earlier' | 'undated';
  /** The day, for 'today' and 'day'. */
  date?: string;
  label: string;
  events: PlanEvent[];
}

/**
 * The agenda in reading order: Overdue (only if there is any), Today (always, so an empty
 * day says so), every coming day that has entries, then what was done earlier (newest
 * first) and anything without a usable date. Every event lands in exactly one group.
 */
export function agendaGroups(events: PlanEvent[], today: string): AgendaGroup[] {
  const groups: AgendaGroup[] = [];
  const late = overdue(events, today);
  if (late.length) groups.push({ kind: 'overdue', label: 'Overdue', events: late });
  groups.push({ kind: 'today', date: today, label: 'Today', events: eventsOn(events, today) });

  for (const event of sortEvents(events.filter((e) => isValidDate(e.date) && e.date > today))) {
    const last = groups[groups.length - 1];
    if (last.kind === 'day' && last.date === event.date) last.events.push(event);
    else groups.push({ kind: 'day', date: event.date, label: formatDay(event.date, today), events: [event] });
  }

  const earlier = sortEvents(events.filter((e) => e.done && isValidDate(e.date) && e.date < today))
    .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1));
  if (earlier.length) groups.push({ kind: 'earlier', label: 'Done earlier', events: earlier });

  const undated = events.filter((e) => !isValidDate(e.date));
  if (undated.length) groups.push({ kind: 'undated', label: 'No valid date', events: undated });
  return groups;
}

/** The agenda narrowed to one day (a day tapped in the month grid): everything on it, done or not. */
export function dayGroup(events: PlanEvent[], date: string, today: string): AgendaGroup {
  return { kind: date === today ? 'today' : 'day', date, label: formatDay(date, today), events: eventsOn(events, date) };
}

export interface DayCount {
  total: number;
  /** Entries not ticked off. */
  open: number;
}

/** Entries per day, for the dots in the month grid. */
export function dayCounts(events: readonly PlanEvent[]): Map<string, DayCount> {
  const counts = new Map<string, DayCount>();
  for (const event of events) {
    const count = counts.get(event.date) ?? { total: 0, open: 0 };
    count.total++;
    if (!event.done) count.open++;
    counts.set(event.date, count);
  }
  return counts;
}

/**
 * Ids for new entries: the time, a per-page salt and a counter. The counter keeps ids made in
 * the same millisecond apart; the salt keeps two copies of the page (the Even app runs one in
 * the background) from handing out the same id.
 */
export function createIdMaker(now: () => number, salt: string = Math.random().toString(36).slice(2, 6)): () => string {
  let counter = 0;
  return () => {
    const t = now();
    const stamp = Number.isFinite(t) ? Math.max(0, Math.floor(t)).toString(36) : '0';
    return ['ev', stamp, salt, (counter++).toString(36)].filter(Boolean).join('-');
  };
}

export const TITLE_MAX = 120;
export const NOTE_MAX = 500;

/** What the add form holds, exactly as typed. */
export interface EntryDraft {
  date: string;
  time: string;
  title: string;
  protocolId: string;
  note: string;
}

export interface EntryFields {
  date: string;
  time?: string;
  title: string;
  protocolId?: string;
  note?: string;
}

export interface EntryErrors {
  date?: string;
  time?: string;
  title?: string;
  note?: string;
}

export type EntryResult = { ok: true; fields: EntryFields } | { ok: false; errors: EntryErrors };

/** 'HH:MM' from what a time field gives ('09:30', '09:30:00', '09:30:00.000'); '' for empty; undefined if it is no time. */
export function normalizeTime(value: string): string | undefined {
  const text = value.trim();
  if (!text) return '';
  const match = /^(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(text);
  return match && isValidTime(match[1]) ? match[1] : undefined;
}

/**
 * Checks the add form. The date must be a real calendar day; the time is optional; the
 * title may be left empty when a protocol is linked (the entry is then named after it).
 * A link to a protocol that is not in the library is dropped rather than saved dangling.
 */
export function validateEntry(draft: EntryDraft, protocols: readonly { id: string; title: string }[]): EntryResult {
  const errors: EntryErrors = {};
  const date = draft.date.trim();
  if (!date) errors.date = 'Pick a date.';
  else if (!isValidDate(date)) errors.date = 'That is not a calendar date.';

  const time = normalizeTime(draft.time);
  if (time === undefined) errors.time = 'Use a 24-hour time like 09:30, or leave it empty.';

  const linked = draft.protocolId ? protocols.find((p) => p.id === draft.protocolId) : undefined;
  const title = draft.title.replace(/\s+/g, ' ').trim() || (linked?.title ?? '').slice(0, TITLE_MAX);
  if (!title) errors.title = 'Give the entry a title, or link a protocol.';
  else if (title.length > TITLE_MAX) errors.title = `Keep the title under ${TITLE_MAX} characters.`;

  const note = draft.note.replace(/\r\n?/g, '\n').trim();
  if (note.length > NOTE_MAX) errors.note = `Keep the note under ${NOTE_MAX} characters.`;

  if (errors.date || errors.time || errors.title || errors.note) return { ok: false, errors };
  const fields: EntryFields = { date, title };
  if (time) fields.time = time;
  if (linked) fields.protocolId = linked.id;
  if (note) fields.note = note;
  return { ok: true, fields };
}

/** How many different days a plan covers. Two entries on the same day are one day: "2 days" has to mean two days. */
export function planDays(events: readonly Pick<PlanEvent, 'date'>[]): number {
  return new Set(events.map((e) => e.date)).size;
}

export type PlanPreview =
  | { ok: true; events: PlanEvent[]; /** How many of them fall before today. */ past: number }
  | { ok: false; reason: 'empty' | 'invalid' | 'range' };

/**
 * What a plan would put on the calendar, in date order, without saving anything. `build`
 * gets throw-away ids; the real ones are made when the plan is added.
 */
export function previewPlan(
  day0: string,
  today: string,
  build: (day0: string, makeId: () => string) => PlanEvent[],
): PlanPreview {
  const date = day0.trim();
  if (!date) return { ok: false, reason: 'empty' };
  if (!isValidDate(date)) return { ok: false, reason: 'invalid' };
  let n = 0;
  try {
    const events = sortEvents(build(date, () => `preview-${n++}`));
    return { ok: true, events, past: events.filter((e) => e.date < today).length };
  } catch {
    // Day arithmetic refuses dates outside years 0-9999.
    return { ok: false, reason: 'range' };
  }
}

export interface PlanSummary {
  planId: string;
  /** Best name for the plan: the template's, the protocol's, or its first entry's title. */
  label: string;
  /** True when `label` is only the first entry's title. */
  generic: boolean;
  count: number;
  done: number;
  /** First and last day, '' if no entry has a usable date. */
  first: string;
  last: string;
  /** The neuron culture's plating day, when the plan is one. */
  anchor?: string;
}

const NEURON_TITLES = new Set(NEURON_CULTURE_PLAN.items.map((item) => item.title));
const NEURON_ANCHOR_TITLE = NEURON_CULTURE_PLAN.items.find((item) => item.offset === 0)?.title;

/** The plans on the calendar (entries that share a planId), earliest first. */
export function planSummaries(events: PlanEvent[], protocols: readonly { id: string; title: string }[]): PlanSummary[] {
  const byPlan = new Map<string, PlanEvent[]>();
  for (const event of sortEvents(events)) {
    if (!event.planId) continue;
    byPlan.set(event.planId, [...(byPlan.get(event.planId) ?? []), event]);
  }
  const plans: PlanSummary[] = [];
  for (const [planId, members] of byPlan) {
    const dates = members.map((e) => e.date).filter(isValidDate).sort();
    const summary: PlanSummary = {
      planId,
      label: members[0].title,
      generic: true,
      count: members.length,
      done: members.filter((e) => e.done).length,
      first: dates[0] ?? '',
      last: dates[dates.length - 1] ?? '',
    };
    const fromTemplate = members.filter((e) => NEURON_TITLES.has(e.title)).length;
    const sharedProtocol = members.every((e) => e.protocolId && e.protocolId === members[0].protocolId)
      ? protocols.find((p) => p.id === members[0].protocolId)
      : undefined;
    if (members.length > 1 && fromTemplate * 2 >= members.length) {
      summary.label = NEURON_CULTURE_PLAN.title;
      summary.generic = false;
      const anchor = members.find((e) => e.title === NEURON_ANCHOR_TITLE)?.date;
      if (anchor && isValidDate(anchor)) summary.anchor = anchor;
    } else if (sharedProtocol) {
      summary.label = sharedProtocol.title;
      summary.generic = false;
    }
    plans.push(summary);
  }
  return plans.sort((a, b) => (a.first === b.first ? 0 : a.first < b.first ? -1 : 1));
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December',
];

export function monthTitle(year: number, month: number, short = false): string {
  const name = MONTH_NAMES[month - 1] ?? '';
  return `${short ? name.slice(0, 3) : name} ${year}`;
}

/** The month `delta` months away, kept inside the years the calendar arithmetic handles. */
export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const index = Math.min(Math.max(year * 12 + (month - 1) + delta, 12), 9998 * 12 + 11);
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const entries = (n: number) => plural(n, 'entry', 'entries');
/** formatDay's 'Today', 'Tomorrow', 'Yesterday' for the middle of a sentence. */
const inSentence = (label: string) => (/^(Today|Tomorrow|Yesterday)$/.test(label) ? label.toLowerCase() : label);
/** A clock for tap timing that a pinned ctx.now() (tests, the harness) cannot stop. */
const tapClock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/* ====================================================================================
 * The view
 * ==================================================================================== */

/** How long a "tap again" button stays armed. */
const ARM_MS = 4000;
/** A second tap sooner than this is a double-tap by accident, not a confirmation. */
const ARM_GUARD_MS = 400;
const ICS_FILE = 'lab-calendar.ics';
/** How long a clipboard write may take before the older way of copying is tried. */
const COPY_WAIT_MS = 1500;

let instances = 0;

interface Field<T extends HTMLElement> {
  wrap: HTMLElement;
  input: T;
  setError(message: string | undefined): void;
}

export function createCalendarView(ctx: ViewContext): PhoneView {
  const uid = `calendar-${++instances}`;
  const makeId = createIdMaker(ctx.now);
  const started = localDate(ctx.now());

  const ui = {
    year: Number(started.slice(0, 4)),
    month: Number(started.slice(5, 7)),
    /** Day the agenda is narrowed to. */
    selected: undefined as string | undefined,
    armed: undefined as string | undefined,
    armedAt: 0,
    editingId: undefined as string | undefined,
    showEarlier: false,
    /** Something only this view knows about changed (month, selection …) and needs a redraw. */
    dirty: true,
    /** When the form last saved, to tell the second tap of a double-tap from a real try at saving an empty form. */
    savedAt: -Infinity,
  };
  /** What the last redraw was made from, to tell a real change from a tick. */
  const seen = { events: undefined as PlanEvent[] | undefined, protocols: undefined as Protocol[] | undefined, today: '', eventsKey: '', protocolsKey: '' };
  let armTimer: ReturnType<typeof setTimeout> | undefined;
  /** What the next redraw keeps in place on the screen, when an action knows better than `holdPage` does. */
  let held: HTMLElement | undefined;
  let icsUrl: string | undefined;
  let exportKey = '';
  /** The exports exactly as made. A text box turns the calendar file's CRLF line ends into LF, so Copy uses these. */
  const exported = { agenda: '', ics: '' };

  const today = () => localDate(ctx.now());
  const state = () => ctx.store.get();
  /** For changes of this view's own (month, chosen day, a fold): the page moves as the browser sees fit. */
  const redraw = () => {
    ui.dirty = true;
    sync(state(), false);
  };

  /* ---------- small builders ---------- */

  function field<T extends HTMLElement>(label: string, input: T, name: string, hint?: string): Field<T> {
    const id = `${uid}-${name}`;
    input.id = id;
    const error = h('p', { class: 'calendar-error', id: `${id}-error`, role: 'alert', hidden: true });
    const wrap = h('div', { class: 'calendar-field' },
      h('label', { class: 'calendar-label', for: id }, label),
      input,
      hint ? h('p', { class: 'meta' }, hint) : false,
      error,
    );
    return {
      wrap,
      input,
      setError(message) {
        error.textContent = message ?? '';
        error.hidden = !message;
        if (message) {
          input.setAttribute('aria-invalid', 'true');
          input.setAttribute('aria-describedby', error.id);
        } else {
          input.removeAttribute('aria-invalid');
          input.removeAttribute('aria-describedby');
        }
      },
    };
  }

  function fold(title: string, name: string, open: boolean, ...body: (Node | false)[]): HTMLDetailsElement {
    return h('details', { class: 'calendar-fold', 'data-fold': name, open },
      h('summary', {}, h('span', {}, title)),
      h('div', { class: 'calendar-fold-body' }, ...body),
    );
  }

  /** Inline two-step confirm: the first tap arms the button for a few seconds, the second one acts. */
  function confirmButton(key: string, label: string, armedLabel: string, announce: string, act: () => void, compact: boolean): HTMLButtonElement {
    const button = h('button', {
      class: `btn danger calendar-confirm${compact ? ' is-compact' : ''}${ui.armed === key ? ' is-armed' : ''}`,
      type: 'button', 'data-confirm': key, 'data-fk': key,
      onClick: () => {
        if (ui.armed !== key) {
          arm(key, announce);
          return;
        }
        if (tapClock() - ui.armedAt < ARM_GUARD_MS) return;
        disarm();
        act();
      },
    },
      h('span', { class: 'calendar-confirm-idle' }, label),
      h('span', { class: 'calendar-confirm-armed' }, armedLabel),
    );
    return button;
  }

  function paintArmed(): void {
    root.querySelectorAll<HTMLElement>('[data-confirm]').forEach((button) => {
      button.classList.toggle('is-armed', button.dataset.confirm === ui.armed);
    });
  }

  function arm(key: string, announce: string): void {
    ui.armed = key;
    ui.armedAt = tapClock();
    clearTimeout(armTimer);
    armTimer = setTimeout(disarm, ARM_MS);
    live.textContent = announce;
    paintArmed();
  }

  function disarm(): void {
    clearTimeout(armTimer);
    armTimer = undefined;
    if (ui.armed === undefined) return;
    ui.armed = undefined;
    live.textContent = '';
    paintArmed();
  }

  /* ---------- month grid ---------- */

  // Two spellings; the style sheet shows the short one where the long one would not fit beside the buttons.
  const monthFull = h('span', { class: 'calendar-month-full' });
  const monthShort = h('span', { class: 'calendar-month-short' });
  const monthName = h('h3', { class: 'calendar-month-name', 'aria-live': 'polite' }, monthFull, monthShort);
  const todayButton = h('button', {
    class: 'btn calendar-today', type: 'button', 'data-action': 'month-today',
    onClick: () => {
      const now = today();
      ui.year = Number(now.slice(0, 4));
      ui.month = Number(now.slice(5, 7));
      redraw();
    },
  }, 'Today');
  const step = (delta: number) => () => {
    const next = shiftMonth(ui.year, ui.month, delta);
    ui.year = next.year;
    ui.month = next.month;
    redraw();
  };
  const grid = h('div', { class: 'calendar-grid calendar-bleed' });
  const monthBox = h('section', { class: 'calendar-month', 'aria-label': 'Month' },
    h('div', { class: 'calendar-month-head' },
      monthName,
      h('div', { class: 'row' },
        todayButton,
        h('button', { class: 'btn calendar-nav', type: 'button', 'aria-label': 'Previous month', 'data-action': 'month-prev', onClick: step(-1) }, '‹'),
        h('button', { class: 'btn calendar-nav', type: 'button', 'aria-label': 'Next month', 'data-action': 'month-next', onClick: step(1) }, '›'),
      ),
    ),
    h('div', { class: 'calendar-weekdays calendar-bleed', 'aria-hidden': 'true' },
      ...['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => h('span', {}, day)),
    ),
    grid,
  );

  function selectDay(date: string): void {
    if (ui.selected === date) {
      ui.selected = undefined;
      redraw();
      return;
    }
    ui.selected = date;
    // The next thing after looking at a day is usually adding to it. An entry that is being
    // edited keeps its own date.
    if (ui.editingId === undefined) {
      dateField.input.value = date;
      dateField.setError(undefined);
    }
    redraw();
    // Bring the day's entries into view if they are below the fold; no move if they already show.
    agenda.firstElementChild?.scrollIntoView({ block: 'nearest' });
  }

  function renderGrid(events: PlanEvent[], now: string): void {
    // An entry can be dated December 9999, whose last week runs past what the day arithmetic handles.
    const shown = shiftMonth(ui.year, ui.month, 0);
    ui.year = shown.year;
    ui.month = shown.month;
    monthFull.textContent = monthTitle(ui.year, ui.month);
    monthShort.textContent = monthTitle(ui.year, ui.month, true);
    const onThisMonth = now.slice(0, 7) === `${String(ui.year).padStart(4, '0')}-${String(ui.month).padStart(2, '0')}`;
    todayButton.classList.toggle('is-here', onThisMonth);
    todayButton.disabled = onThisMonth;
    const counts = dayCounts(events);
    const cells = monthGrid(ui.year, ui.month, 1).flat().map((date) => {
      const count = counts.get(date);
      const classes = ['calendar-day'];
      if (Number(date.slice(5, 7)) !== ui.month) classes.push('is-out');
      if (date === now) classes.push('is-today');
      if (date === ui.selected) classes.push('is-selected');
      const late = !!count?.open && date < now;
      const label = [
        formatDay(date, ''),
        date === now ? 'today' : '',
        count ? `${entries(count.total)}, ${count.open ? `${count.open} open` : 'all done'}` : 'nothing planned',
      ].filter(Boolean).join(', ');
      return h('button', {
        class: classes.join(' '), type: 'button', 'data-date': date, 'data-fk': `day:${date}`, 'aria-label': label,
        'aria-pressed': String(date === ui.selected), 'aria-current': date === now ? 'date' : undefined,
        onClick: () => selectDay(date),
      },
        h('span', { class: 'calendar-daynum' }, String(Number(date.slice(8)))),
        h('span', { class: 'calendar-mark' },
          count ? h('span', { class: `calendar-dot${count.open ? '' : ' is-done'}${late ? ' is-late' : ''}` }) : false,
          count ? String(count.total) : false,
        ),
      );
    });
    grid.replaceChildren(...cells);
  }

  /* ---------- agenda ---------- */

  const filterText = h('span', {});
  const filterBar = h('div', { class: 'calendar-filter', hidden: true },
    filterText,
    h('button', {
      class: 'btn', type: 'button', 'data-action': 'show-all', 'data-fk': 'show-all',
      onClick: () => {
        ui.selected = undefined;
        redraw();
      },
    }, 'Show all'),
  );
  const agenda = h('div', { class: 'calendar-agenda' });
  const agendaBox = h('section', { class: 'stack', 'aria-label': 'Agenda' },
    h('div', { class: 'row between' },
      h('h3', {}, 'Agenda'),
      h('button', { class: 'btn', type: 'button', 'data-action': 'add-jump', onClick: () => showForm(true) }, 'Add entry'),
    ),
    filterBar,
    agenda,
  );

  function entryEl(appState: AppState, event: PlanEvent, group: AgendaGroup, now: string): HTMLElement {
    const protocol = event.protocolId ? getProtocol(appState, event.protocolId) : undefined;
    const time = event.time !== undefined && isValidTime(event.time) ? event.time : undefined;
    const checkbox = h('input', {
      type: 'checkbox', class: 'calendar-checkbox', 'aria-label': `Done: ${event.title}`, 'data-fk': `done:${event.id}`,
      onChange: () => ctx.store.set(toggleEvent(state(), event.id)),
    });
    checkbox.checked = !!event.done;
    // In a group that is not one day, each entry has to say which day it is for.
    const dated = group.kind === 'overdue' || group.kind === 'earlier' || group.kind === 'undated';
    return h('li', { class: `calendar-entry${event.done ? ' is-done' : ''}${group.kind === 'overdue' ? ' is-late' : ''}`, 'data-id': event.id },
      h('label', { class: 'calendar-check' }, checkbox),
      h('div', { class: 'calendar-entry-text' },
        h('p', { class: 'calendar-entry-title' },
          time ? h('span', { class: 'calendar-time' }, time) : false,
          h('span', { class: 'calendar-title-text' }, event.title),
        ),
        dated ? h('p', { class: 'meta calendar-entry-date' }, formatDay(event.date, now)) : false,
        event.note ? h('p', { class: 'calendar-note' }, event.note) : false,
      ),
      h('div', { class: 'calendar-entry-actions' },
        protocol ? h('button', {
          class: 'btn calendar-open', type: 'button', 'data-action': 'open', 'data-fk': `open:${event.id}`,
          'aria-label': `Open ${protocol.title} on glasses`,
          onClick: () => {
            // Through the entry, not the protocol: an entry that names a later step ("Feed: replace
            // 0.5 mL") asks on the glasses whether to start there, instead of leading through the cards before it.
            ctx.store.set(openEvent(state(), event.id, ctx.now()));
            // The app may have been closed on the glasses: bring it back before saying where it is.
            ctx.showOnGlasses();
            ctx.toast(openedText(ctx.glassesState(), protocol.title));
          },
        },
          h('span', { class: 'calendar-open-label' }, 'Open on glasses'),
          h('span', { class: 'calendar-open-name' }, protocol.title),
        ) : false,
        h('button', {
          class: 'btn calendar-edit', type: 'button', 'data-action': 'edit', 'data-fk': `edit:${event.id}`,
          'aria-label': `Edit ${event.title}`, onClick: () => startEdit(event.id),
        }, 'Edit'),
        confirmButton(`delete:${event.id}`, 'Delete', 'Tap again to delete', `Tap again to delete ${event.title}.`, () => {
          // Its text must not stay behind in the form, one tap away from being added again.
          if (ui.editingId === event.id) endEdit(true);
          ctx.store.set(removeEvent(state(), event.id));
          ctx.toast('Entry deleted.');
        }, true),
      ),
    );
  }

  function groupEl(appState: AppState, group: AgendaGroup, now: string, filtered: boolean): HTMLElement {
    const open = group.events.filter((e) => !e.done).length;
    const absolute = group.date ? formatDay(group.date, '') : '';
    const detail = [
      absolute && absolute !== group.label ? absolute : '',
      group.events.length ? (open ? `${open} open` : 'all done') : '',
    ].filter(Boolean).join(' · ');
    const list = group.events.length
      ? h('ul', { class: 'calendar-entries' }, ...group.events.map((event) => entryEl(appState, event, group, now)))
      : h('p', { class: 'meta calendar-none' }, filtered ? 'Nothing planned for this day.' : 'Nothing planned for today.');

    if (group.kind === 'earlier') {
      const id = `${uid}-earlier`;
      return h('section', { class: 'calendar-group', 'data-group': group.kind },
        h('button', {
          class: 'btn calendar-earlier', type: 'button', 'aria-expanded': String(ui.showEarlier), 'aria-controls': id,
          'data-action': 'earlier', 'data-fk': 'earlier',
          onClick: () => {
            ui.showEarlier = !ui.showEarlier;
            redraw();
          },
        }, `${ui.showEarlier ? 'Hide' : 'Show'} done earlier (${group.events.length})`),
        h('div', { id, hidden: !ui.showEarlier }, list),
      );
    }
    return h('section', { class: 'calendar-group', 'data-group': group.kind, 'data-date': group.date },
      h('h4', { class: `calendar-group-head${group.kind === 'overdue' ? ' is-late' : ''}` },
        h('span', {}, group.label),
        detail ? h('span', { class: 'meta' }, detail) : false,
      ),
      list,
    );
  }

  function renderAgenda(appState: AppState, now: string): void {
    const events = appState.events;
    if (ui.selected) {
      filterBar.hidden = false;
      filterText.textContent = `Only ${formatDay(ui.selected, '')}`;
      agenda.replaceChildren(groupEl(appState, dayGroup(events, ui.selected, now), now, true));
      return;
    }
    filterBar.hidden = true;
    if (!events.length) {
      agenda.replaceChildren(h('p', { class: 'empty' }, 'Nothing planned yet. Add an entry, or plan a protocol or a neuron culture below.'));
      return;
    }
    agenda.replaceChildren(...agendaGroups(events, now).map((group) => groupEl(appState, group, now, false)));
  }

  /* ---------- plans ---------- */

  const plansList = h('ul', { class: 'cards' });
  const plansBox = h('section', { class: 'stack', 'aria-label': 'Plans', hidden: true },
    h('h3', {}, 'Plans'),
    h('p', { class: 'meta' }, 'Entries that were planned together. Removing a plan removes all of its entries, done ones included.'),
    plansList,
  );

  function renderPlans(appState: AppState): void {
    const plans = planSummaries(appState.events, appState.protocols).filter((plan) => plan.count > 1);
    plansBox.hidden = plans.length === 0;
    plansList.replaceChildren(...plans.map((plan) => {
      const name = plan.generic ? `${plan.label} and ${plan.count - 1} more` : plan.label;
      const span = plan.first ? (plan.first === plan.last ? formatDay(plan.first, '') : `${formatDay(plan.first, '')} to ${formatDay(plan.last, '')}`) : '';
      const detail = [
        entries(plan.count),
        plan.done ? `${plan.done} done` : '',
        span,
        plan.anchor ? `plating ${formatDay(plan.anchor, '')}` : '',
      ].filter(Boolean).join(' · ');
      return h('li', { class: 'card calendar-plan', 'data-plan': plan.planId },
        h('div', { class: 'calendar-plan-text' }, h('h4', {}, name), h('p', { class: 'meta' }, detail)),
        confirmButton(`plan:${plan.planId}`, 'Remove whole plan', 'Tap again to remove', `Tap again to remove all ${entries(plan.count)} of ${name}.`, () => {
          const editing = state().events.find((e) => e.id === ui.editingId);
          if (editing && editing.planId === plan.planId) endEdit(true);
          ctx.store.set(removePlan(state(), plan.planId));
          ctx.toast(`Removed ${entries(plan.count)}.`);
        }, false),
      );
    }));
  }

  /* ---------- add / edit entry ---------- */

  const dateField = field('Date', h('input', { class: 'field calendar-input', type: 'date', 'aria-required': 'true', value: started }), 'date');
  const timeField = field('Time (optional)', h('input', { class: 'field calendar-input', type: 'time' }), 'time');
  const titleField = field('Title', h('input', {
    class: 'field calendar-input', type: 'text', maxlength: TITLE_MAX, autocomplete: 'off', autocapitalize: 'sentences', enterkeyhint: 'done',
  }), 'title');
  const linkField = field('Protocol or recipe (optional)', h('select', { class: 'field calendar-input' }), 'link',
    'Linked entries get an "Open on glasses" button. Without a title the entry is named after the protocol.');
  const noteField = field('Note (optional)', h('textarea', { class: 'field calendar-input calendar-textarea', rows: 2, maxlength: NOTE_MAX }), 'note');
  const submitButton = h('button', { class: 'btn primary', type: 'submit', 'data-action': 'entry-save' }, 'Add entry');
  const cancelButton = h('button', { class: 'btn', type: 'button', 'data-action': 'entry-cancel', hidden: true,
    onClick: () => {
      const id = ui.editingId;
      endEdit(true);
      if (id !== undefined) revealEntry(id);
    },
  }, 'Cancel');
  const formTitle = h('span', {}, 'Add entry');

  const form = h('form', {
    class: 'calendar-form', novalidate: true,
    onSubmit: (event: Event) => {
      event.preventDefault();
      saveEntry();
    },
  },
    h('div', { class: 'calendar-pair' }, dateField.wrap, timeField.wrap),
    titleField.wrap,
    linkField.wrap,
    noteField.wrap,
    h('div', { class: 'row end wrap' }, cancelButton, submitButton),
  );
  const addFold = h('details', { class: 'calendar-fold', 'data-fold': 'add', open: true },
    h('summary', {}, formTitle),
    h('div', { class: 'calendar-fold-body' }, form),
  );

  function clearErrors(): void {
    for (const f of [dateField, timeField, titleField, noteField]) f.setError(undefined);
  }

  function showForm(focusTitle: boolean): void {
    addFold.open = true;
    addFold.scrollIntoView({ block: 'start' });
    if (focusTitle) titleField.input.focus({ preventScroll: true });
  }

  function startEdit(id: string): void {
    const event = state().events.find((e) => e.id === id);
    if (!event) return;
    ui.editingId = id;
    dateField.input.value = isValidDate(event.date) ? event.date : '';
    timeField.input.value = event.time !== undefined && isValidTime(event.time) ? event.time : '';
    titleField.input.value = event.title;
    linkField.input.value = event.protocolId && getProtocol(state(), event.protocolId) ? event.protocolId : '';
    noteField.input.value = event.note ?? '';
    clearErrors();
    paintFormMode();
    showForm(true);
  }

  function endEdit(clear: boolean): void {
    const wasEditing = ui.editingId !== undefined;
    ui.editingId = undefined;
    if (clear) {
      titleField.input.value = '';
      noteField.input.value = '';
      timeField.input.value = '';
      linkField.input.value = '';
      // The edited entry's day (often a past one) is not where the next new entry belongs.
      if (wasEditing) dateField.input.value = ui.selected ?? today();
      clearErrors();
    }
    paintFormMode();
  }

  /** After an edit the page is down at the form: go back to the entry, where the reader was. */
  function revealEntry(id: string): void {
    let entry = entryById(id);
    if (!entry) return;
    if (!entry.getClientRects().length && !ui.showEarlier && entry.closest('[data-group="earlier"]')) {
      ui.showEarlier = true;
      redraw();
      entry = entryById(id);
    }
    if (!entry || !entry.getClientRects().length) return;
    entry.scrollIntoView({ block: 'center' });
    entry.querySelector<HTMLElement>('[data-action="edit"]')?.focus({ preventScroll: true });
  }

  function paintFormMode(): void {
    const editing = ui.editingId !== undefined;
    formTitle.textContent = editing ? 'Edit entry' : 'Add entry';
    submitButton.textContent = editing ? 'Save changes' : 'Add entry';
    cancelButton.hidden = !editing;
    addFold.classList.toggle('is-editing', editing);
  }

  function saveEntry(): void {
    // The second tap of a double-tap lands on the form the first one has just emptied: not a request to add nothing.
    if (tapClock() - ui.savedAt < ARM_GUARD_MS && !titleField.input.value.trim() && !linkField.input.value) return;
    const appState = state();
    const result = validateEntry({
      date: dateField.input.value,
      time: timeField.input.value,
      title: titleField.input.value,
      protocolId: linkField.input.value,
      note: noteField.input.value,
    }, appState.protocols);
    if (!result.ok) {
      dateField.setError(result.errors.date);
      timeField.setError(result.errors.time);
      titleField.setError(result.errors.title);
      noteField.setError(result.errors.note);
      const first = result.errors.date ? dateField : result.errors.time ? timeField : result.errors.title ? titleField : noteField;
      first.input.focus();
      return;
    }
    clearErrors();
    const fields = result.fields;
    const editing = ui.editingId;
    const existing = editing ? appState.events.find((e) => e.id === editing) : undefined;

    // Show where the entry went: its month, and no filter that would hide it.
    ui.year = Number(fields.date.slice(0, 4));
    ui.month = Number(fields.date.slice(5, 7));
    if (ui.selected && ui.selected !== fields.date) ui.selected = undefined;
    ui.dirty = true;

    if (editing && existing) {
      const patch: Partial<PlanEvent> = {
        date: fields.date, time: fields.time, title: fields.title, protocolId: fields.protocolId, note: fields.note,
      };
      // The step to open at belonged to the protocol that was linked before.
      if (existing.protocolId !== fields.protocolId) patch.stepIndex = undefined;
      endEdit(true);
      ctx.store.set(updateEvent(appState, editing, patch));
      ctx.toast('Entry updated.');
      sync(state());
      revealEntry(editing);
    } else {
      endEdit(true);
      // The form stays where it is on the screen, ready for the next entry, while the agenda above it grows.
      held = addFold;
      ctx.store.set(addEvents(appState, [{ id: makeId(), ...fields }]));
      ctx.toast(`Added for ${inSentence(formatDay(fields.date, today()))}.`);
      sync(state());
      held = undefined;
    }
    ui.savedAt = tapClock();
  }

  /* ---------- plan a protocol / a neuron culture ---------- */

  function previewList(events: PlanEvent[], appState: AppState, now: string, showLink: boolean): HTMLElement {
    return h('ol', { class: 'calendar-preview' }, ...events.map((event) => {
      const protocol = event.protocolId ? getProtocol(appState, event.protocolId) : undefined;
      const relative = formatDay(event.date, now);
      const absolute = formatDay(event.date, '');
      const past = event.date < now;
      // Past days say so in words, not only by their colour.
      const when = relative !== absolute ? relative : past ? 'Before today' : '';
      return h('li', { class: past ? 'is-past' : '', 'data-date': event.date },
        h('span', { class: 'calendar-preview-date' }, h('span', {}, absolute), when ? h('span', { class: 'meta' }, when) : false),
        h('span', { class: 'calendar-preview-text' },
          h('span', {}, event.title),
          event.note ? h('span', { class: 'meta' }, event.note) : false,
          showLink ? h('span', { class: 'meta' }, protocol ? `Opens ${protocol.title}` : 'No protocol linked (not in the library)') : false,
        ),
      );
    }));
  }

  function previewBody(preview: PlanPreview, appState: AppState, now: string, emptyHint: string, showLink: boolean): Node[] {
    if (!preview.ok) {
      const text = preview.reason === 'empty' ? emptyHint
        : preview.reason === 'invalid' ? 'That is not a calendar date.'
        : 'That date is too far away to plan from.';
      return [h('p', { class: preview.reason === 'empty' ? 'meta' : 'calendar-error' }, text)];
    }
    const nodes: Node[] = [h('p', { class: 'sub calendar-preview-head' }, `Will add ${entries(preview.events.length)}`)];
    if (preview.past) {
      nodes.push(h('p', { class: 'calendar-warn' },
        `▲ ${plural(preview.past, 'entry falls', 'entries fall')} before today and will show as overdue.`));
    }
    nodes.push(previewList(preview.events, appState, now, showLink));
    return nodes;
  }

  // Plan a protocol
  const planSelect = field('Protocol', h('select', { class: 'field calendar-input', onChange: () => renderPlanPreview() }), 'plan-protocol');
  const planDate = field('Day 0', h('input', {
    class: 'field calendar-input', type: 'date', onInput: () => renderPlanPreview(), onChange: () => renderPlanPreview(),
  }), 'plan-day0');
  const planPreviewBox = h('div', { class: 'calendar-preview-box', 'data-preview': 'protocol', 'aria-live': 'polite' });
  const planAdd = h('button', { class: 'btn primary', type: 'button', 'data-action': 'plan-add', disabled: true, onClick: () => addPlan('protocol') }, 'Add to calendar');
  const planFold = fold('Plan a protocol', 'plan', false,
    h('p', { class: 'meta' }, 'Sections named "Day 1", "Day 2" … become entries on those days, counted from day 0. A protocol without such sections becomes one entry.'),
    planSelect.wrap, planDate.wrap, planPreviewBox,
    h('div', { class: 'row end' }, planAdd),
  );

  // Plan a neuron culture
  const neuronDate = field(NEURON_CULTURE_PLAN.anchorLabel, h('input', {
    class: 'field calendar-input', type: 'date', onInput: () => renderNeuronPreview(), onChange: () => renderNeuronPreview(),
  }), 'neuron-day0');
  const neuronPreviewBox = h('div', { class: 'calendar-preview-box', 'data-preview': 'neuron', 'aria-live': 'polite' });
  const neuronAdd = h('button', { class: 'btn primary', type: 'button', 'data-action': 'neuron-add', disabled: true, onClick: () => addPlan('neuron') }, 'Add to calendar');
  const neuronFold = fold('Plan a neuron culture', 'neuron', false,
    h('p', { class: 'meta' }, 'Conditioned medium, reagents, glass, plating and the feeds, laid out around the plating day. The feeds fall on fixed days; move one with Edit if your cells need it.'),
    neuronDate.wrap, neuronPreviewBox,
    h('div', { class: 'row end' }, neuronAdd),
  );

  type PlanKind = 'protocol' | 'neuron';

  function buildPlan(kind: PlanKind, appState: AppState): ((day0: string, ids: () => string) => PlanEvent[]) | undefined {
    if (kind === 'neuron') {
      const resolve = (builtin: string) => appState.protocols.find((p) => p.builtin === builtin)?.id;
      // The steps too: an item that names a card (the later feeds start at 21.1) opens its protocol at that card.
      const stepsOf = (id: string) => appState.protocols.find((p) => p.id === id)?.steps;
      return (day0, ids) => applyTemplate(NEURON_CULTURE_PLAN, day0, resolve, ids, stepsOf);
    }
    const protocol = getProtocol(appState, planSelect.input.value);
    return protocol ? (day0, ids) => planProtocol(protocol, day0, ids) : undefined;
  }

  const previewShown = new WeakMap<HTMLElement, string>();

  /** Fills a preview box, but only when it would read differently: it is a live region, and a rebuilt one is read out again. */
  function showPreview(box: HTMLElement, key: string, build: () => Node[]): void {
    if (previewShown.get(box) === key) return;
    previewShown.set(box, key);
    box.replaceChildren(...build());
  }

  function renderPlanPreview(): void {
    const appState = state();
    const now = today();
    const build = buildPlan('protocol', appState);
    if (!build) {
      const text = appState.protocols.length ? 'Pick a protocol.' : 'There are no protocols in the library yet.';
      showPreview(planPreviewBox, text, () => [h('p', { class: 'meta' }, text)]);
      planAdd.disabled = true;
      planAdd.textContent = 'Add to calendar';
      return;
    }
    const preview = previewPlan(planDate.input.value, now, build);
    showPreview(planPreviewBox, JSON.stringify([preview, now]), () => previewBody(preview, appState, now, 'Pick day 0 to see the dates.', false));
    planAdd.disabled = !preview.ok;
    planAdd.textContent = preview.ok ? `Add ${entries(preview.events.length)}` : 'Add to calendar';
  }

  function renderNeuronPreview(): void {
    const appState = state();
    const now = today();
    const preview = previewPlan(neuronDate.input.value, now, buildPlan('neuron', appState)!);
    // The list names the linked protocols, so their titles are part of what it says.
    const linked = preview.ok ? preview.events.map((e) => (e.protocolId ? getProtocol(appState, e.protocolId)?.title : undefined) ?? '') : [];
    showPreview(neuronPreviewBox, JSON.stringify([preview, now, linked]), () => previewBody(preview, appState, now, 'Pick the plating day to see the dates.', true));
    neuronAdd.disabled = !preview.ok;
    neuronAdd.textContent = preview.ok ? `Add ${entries(preview.events.length)}` : 'Add to calendar';
  }

  function addPlan(kind: PlanKind): void {
    const appState = state();
    const dateInput = kind === 'neuron' ? neuronDate.input : planDate.input;
    const build = buildPlan(kind, appState);
    const day0 = dateInput.value.trim();
    // Checked again here: the button could be tapped in the moment before the preview caught up.
    if (!build || !previewPlan(day0, today(), build).ok) {
      (kind === 'neuron' ? renderNeuronPreview : renderPlanPreview)();
      return;
    }
    const events = build(day0, makeId);
    // Emptied so a second tap cannot add the same plan twice.
    dateInput.value = '';
    ui.year = Number(day0.slice(0, 4));
    ui.month = Number(day0.slice(5, 7));
    ui.selected = undefined;
    ui.dirty = true;
    ctx.store.set(addEvents(appState, events));
    ctx.toast(`Added ${entries(events.length)}. Remove them together under Plans.`);
    sync(state());
    monthBox.scrollIntoView({ block: 'start' });
  }

  /* ---------- export ---------- */

  const exportCount = h('p', { class: 'meta' });
  const agendaArea = h('textarea', {
    class: 'field calendar-input calendar-textarea calendar-export-text', rows: 6, readonly: true, 'data-export': 'agenda',
    onFocus: () => agendaArea.select(),
  });
  const icsArea = h('textarea', {
    class: 'field calendar-input calendar-textarea calendar-export-text', rows: 6, readonly: true, 'data-export': 'ics',
    spellcheck: 'false', onFocus: () => icsArea.select(),
  });
  const agendaField = field('Agenda as text', agendaArea, 'export-agenda');
  const icsField = field('Calendar file as text', icsArea, 'export-ics',
    `If the file does not download here, copy this text and save it as ${ICS_FILE}, or e-mail it to yourself and open it there.`);
  const copyAgenda = h('button', { class: 'btn primary', type: 'button', 'data-action': 'copy-agenda', onClick: () => void copy(exported.agenda, agendaArea, 'Agenda copied.') }, 'Copy agenda');
  const copyIcs = h('button', { class: 'btn', type: 'button', 'data-action': 'copy-ics', onClick: () => void copy(exported.ics, icsArea, 'Calendar text copied.') }, 'Copy calendar text');
  // A new window, so a WebView that ignores `download` and follows the link instead does not replace the app's page with it.
  const icsLink = h('a', { class: 'btn calendar-download', download: ICS_FILE, target: '_blank', rel: 'noopener', 'data-action': 'download-ics' }, 'Calendar file (.ics)');
  const exportBody = h('div', { class: 'calendar-export' },
    exportCount,
    agendaField.wrap,
    h('div', { class: 'row end' }, copyAgenda),
    h('p', { class: 'meta' }, 'The calendar file opens in any calendar app. Entries without a time are all-day; "done" is not part of the file.'),
    h('div', { class: 'row wrap' }, icsLink, copyIcs),
    icsField.wrap,
  );
  const exportEmpty = h('p', { class: 'meta' }, 'Nothing to export yet.');
  const exportFold = fold('Export', 'export', false, exportEmpty, exportBody);
  exportFold.addEventListener('toggle', () => renderExport(state(), today()));

  async function copy(text: string, area: HTMLTextAreaElement, done: string): Promise<void> {
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        // A WebView that neither allows nor refuses the write must not leave the button dead.
        ok = await Promise.race([
          navigator.clipboard.writeText(text).then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), COPY_WAIT_MS)),
        ]);
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      // The older route copies whatever is selected, and leaves the text selected if it fails too.
      try {
        area.focus({ preventScroll: true });
        area.select();
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
    }
    ctx.toast(ok ? done : 'Could not copy here. The text is selected: copy it by hand.');
  }

  function releaseIcs(): void {
    if (icsUrl) URL.revokeObjectURL(icsUrl);
    icsUrl = undefined;
  }

  function renderExport(appState: AppState, now: string): void {
    if (!exportFold.open) return;
    const key = `${seen.eventsKey}\u0000${now}`;
    // Also when the link could not be made: rewriting the text every second would undo a selection made by hand.
    if (key === exportKey) return;
    exportKey = key;
    const events = appState.events;
    const has = events.length > 0;
    exportEmpty.hidden = has;
    exportBody.hidden = !has;
    releaseIcs();
    if (!has) return;
    const exportable = events.filter((e) => isValidDate(e.date)).length;
    exportCount.textContent = exportable === events.length
      ? `${entries(events.length)}, done ones included.`
      : `${entries(events.length)}; ${events.length - exportable} without a valid date ${events.length - exportable === 1 ? 'is' : 'are'} left out of the calendar file.`;
    const ics = toIcs(events, { nowMs: ctx.now(), calendarName: 'Lab Protocols' });
    exported.agenda = agendaText(events, now);
    exported.ics = ics;
    agendaArea.value = exported.agenda;
    icsArea.value = ics;
    try {
      icsUrl = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
      icsLink.href = icsUrl;
      icsLink.hidden = false;
    } catch {
      // No Blob URLs in this WebView: the text below is the way out.
      icsLink.removeAttribute('href');
      icsLink.hidden = true;
    }
  }

  /* ---------- protocol pickers ---------- */

  function fillSelect(select: HTMLSelectElement, appState: AppState, placeholder: string, describe: (p: Protocol) => string): void {
    const keep = select.value;
    const option = (p: Protocol) => h('option', { value: p.id }, describe(p));
    const protocols = appState.protocols.filter((p) => !isRecipe(p));
    const recipes = appState.protocols.filter((p) => isRecipe(p));
    const children: Node[] = [h('option', { value: '' }, placeholder)];
    if (protocols.length) children.push(h('optgroup', { label: 'Protocols' }, ...protocols.map(option)));
    if (recipes.length) children.push(h('optgroup', { label: 'Recipes' }, ...recipes.map(option)));
    select.replaceChildren(...children);
    select.value = appState.protocols.some((p) => p.id === keep) ? keep : '';
  }

  function renderPickers(appState: AppState, now: string): void {
    fillSelect(linkField.input, appState, 'No link', (p) => p.title);
    fillSelect(planSelect.input, appState, 'Choose…', (p) => {
      let days = 1;
      try {
        days = planDays(planProtocol(p, now, () => ''));
      } catch {
        days = 1;
      }
      return days > 1 ? `${p.title} · ${days} days` : p.title;
    });
  }

  /* ---------- assembly ---------- */

  /** Opens a section further down the page and goes to it. */
  function jumpTo(fold: HTMLDetailsElement): void {
    fold.open = true;
    fold.scrollIntoView({ block: 'start' });
    fold.querySelector('summary')?.focus({ preventScroll: true });
  }
  const jump = (label: string, name: string, fold: HTMLDetailsElement) =>
    h('button', { class: 'btn', type: 'button', 'data-action': `jump-${name}`, onClick: () => jumpTo(fold) }, label);

  const live = h('p', { class: 'calendar-sr', role: 'status', 'aria-live': 'polite' });
  const root = h('section', { class: 'stack calendar' },
    h('div', { class: 'stack calendar-intro' },
      h('h2', {}, 'Calendar'),
      h('p', { class: 'meta' }, 'The glasses show today\'s and overdue entries on their own Today screen.'),
    ),
    // With a few weeks planned, these sections are many screens below the agenda.
    h('nav', { class: 'calendar-jump', 'aria-label': 'Go to' },
      jump('Plan a protocol', 'plan', planFold),
      jump('Neuron culture', 'neuron', neuronFold),
      jump('Export', 'export', exportFold),
    ),
    monthBox,
    agendaBox,
    plansBox,
    addFold,
    planFold,
    neuronFold,
    exportFold,
    live,
  );

  function focusKeyOf(node: Element | null): string | undefined {
    return node instanceof HTMLElement && root.contains(node) ? node.dataset.fk : undefined;
  }

  const sections = [monthBox, agendaBox, plansBox, addFold, planFold, neuronFold, exportFold];
  const groupOf = (entry: HTMLElement) => {
    const group = entry.closest<HTMLElement>('.calendar-group');
    return `${group?.dataset.group ?? ''} ${group?.dataset.date ?? ''}`;
  };
  const entryById = (id: string) => Array.from(agenda.querySelectorAll<HTMLElement>('.calendar-entry')).find((el) => el.dataset.id === id);

  /**
   * WebKit, so every iPhone, has no scroll anchoring: when a redraw makes the agenda taller or
   * shorter, everything below it jumps, the field being typed in included. This notes where the
   * things on screen are (the field in use first), and the function it returns scrolls by however
   * far the first of them that is still there has moved. Where the browser has already kept the
   * page still, that distance is zero.
   */
  function holdPage(): () => void {
    if (!root.isConnected) return () => undefined;
    const height = window.innerHeight;
    const marks: { node?: HTMLElement; id?: string; group?: string; top: number }[] = [];
    /** Notes a node that is on screen (`whole`: its top edge is; otherwise any part of it). True if it lies below the screen. */
    const note = (node: HTMLElement, id?: string, whole = true): boolean => {
      const rect = node.getBoundingClientRect();
      if (rect.height > 0 && rect.top < height && (whole ? rect.top >= 0 : rect.bottom > 0)) {
        marks.push(id === undefined ? { node, top: rect.top } : { id, group: groupOf(node), top: rect.top });
      }
      return rect.height > 0 && rect.top >= height;
    };
    const focused = document.activeElement;
    if (held) note(held, undefined, false);
    else if (focused instanceof HTMLElement && root.contains(focused)) note(focused, undefined, false);
    for (const section of sections) {
      // Everything further down is below the screen as well.
      if (note(section)) break;
      if (section !== agendaBox) continue;
      for (const entry of agenda.querySelectorAll<HTMLElement>('.calendar-entry')) {
        if (note(entry, entry.dataset.id)) break;
      }
    }
    return () => {
      for (const mark of marks) {
        const node = mark.node ?? entryById(mark.id ?? '');
        // An entry that was ticked off and moved to another part of the agenda is not followed there.
        if (!node?.isConnected || (mark.id !== undefined && groupOf(node) !== mark.group)) continue;
        const rect = node.getBoundingClientRect();
        if (rect.height === 0) continue;
        if (Math.abs(rect.top - mark.top) >= 1) window.scrollBy(0, rect.top - mark.top);
        return;
      }
    };
  }

  /**
   * Redraws what depends on the store or the date, and only when one of them (or this view's own
   * state) changed. `hold` keeps what is on screen in place while the page above it changes height.
   */
  function sync(appState: AppState, hold = true): void {
    const now = today();
    const sameData = appState.events === seen.events && appState.protocols === seen.protocols && now === seen.today;
    if (sameData && !ui.dirty) return;

    // Unrelated actions hand back a new but equal events array; that must not cost a redraw (or the focus).
    const eventsKey = appState.events === seen.events ? seen.eventsKey : JSON.stringify(appState.events);
    const protocolsKey = appState.protocols === seen.protocols
      ? seen.protocolsKey
      : JSON.stringify(appState.protocols.map((p) => [p.id, p.title, p.updatedAt, p.builtin ?? '']));
    const changed = ui.dirty || eventsKey !== seen.eventsKey || protocolsKey !== seen.protocolsKey || now !== seen.today;
    const protocolsChanged = protocolsKey !== seen.protocolsKey || seen.protocols === undefined;
    if (seen.today && now !== seen.today) {
      // The page stays open inside the Even app for days: the form's date and the month shown follow the day.
      if (ui.editingId === undefined && dateField.input.value === seen.today && document.activeElement !== dateField.input) {
        dateField.input.value = now;
      }
      if (ui.year === Number(seen.today.slice(0, 4)) && ui.month === Number(seen.today.slice(5, 7))) {
        ui.year = Number(now.slice(0, 4));
        ui.month = Number(now.slice(5, 7));
      }
    }
    seen.events = appState.events;
    seen.protocols = appState.protocols;
    seen.today = now;
    seen.eventsKey = eventsKey;
    seen.protocolsKey = protocolsKey;
    ui.dirty = false;
    if (!changed) return;

    const focused = document.activeElement;
    const focusKey = focusKeyOf(focused);
    const settle = hold ? holdPage() : undefined;

    if (ui.editingId !== undefined && !appState.events.some((e) => e.id === ui.editingId)) {
      // Removed somewhere else (a restored backup, another copy of the page). What was typed stays, as a new entry.
      endEdit(false);
      ctx.toast('The entry you were editing is gone. Saving now adds it as a new one.');
    }
    if (protocolsChanged) renderPickers(appState, now);
    renderGrid(appState.events, now);
    renderAgenda(appState, now);
    renderPlans(appState);
    renderPlanPreview();
    renderNeuronPreview();
    renderExport(appState, now);

    // A redraw replaces the buttons of the grid and the agenda; whoever was on one stays on its successor.
    if (focusKey && focused && !root.contains(focused)) {
      for (const candidate of root.querySelectorAll<HTMLElement>('[data-fk]')) {
        if (candidate.dataset.fk !== focusKey) continue;
        candidate.focus({ preventScroll: true });
        break;
      }
    }
    settle?.();
  }

  sync(state());

  return {
    element: root,
    update: (appState) => sync(appState),
    hide() {
      disarm();
      releaseIcs();
      exportKey = '';
      ui.dirty = true;
    },
  };
}
