import {
  addQuickTimer, allTimers, clearFinishedTimers, localTime, openProtocol, overtimeSeconds, remainingSeconds, stepLabel,
  stopQuickTimer, TIMER_PRESETS_MIN, viewStep, type TimerRef,
} from '../../core/app';
import { formatClock, formatDuration, parseDuration } from '../../core/duration';
import type { AppState } from '../../core/types';
import { h } from '../dom';
import { openedText, type PhoneView, type ViewContext } from './context';
import './timers.css';

/* ---------- pure parts (unit-tested without a DOM) ---------- */

/** Longest timer the form accepts. Anything longer is far more likely a typing slip than a plan. */
export const MAX_TIMER_SECONDS = 99 * 3600;

/** How long a two-step button stays armed after its first tap. */
export const CONFIRM_MS = 4000;

/** A second tap sooner than this after the first is a double tap (gloves, a shaky hand), not a confirmation. */
export const DOUBLE_TAP_MS = 400;

export type DurationInput =
  | { kind: 'empty' }
  | { kind: 'ok'; seconds: number }
  | { kind: 'error'; message: string };

const fail = (message: string): DurationInput => ({ kind: 'error', message });

/**
 * Reads the custom duration field: everything parseDuration understands ("10m", "1h30m",
 * "90 s", "10:00", "1:30:00"), a plain number as minutes ("5", "1.5", "2,5"), and the smaller
 * unit written straight after the larger one without its letter ("1h30", "5m30").
 */
export function parseCustomDuration(input: string): DurationInput {
  const text = input.trim();
  if (!text) return { kind: 'empty' };

  let seconds: number | undefined;
  if (/^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(text)) {
    // "1,500" could be fifteen hundred minutes or one and a half: do not guess.
    if (/^\d+,\d{3}$/.test(text)) return fail('Write 1500 or 1.5, not 1,500.');
    seconds = Math.round(Number(text.replace(',', '.')) * 60);
  } else {
    const clock = /^(\d+):(\d{2})(?::(\d{2}))?$/.exec(text);
    if (clock && (Number(clock[2]) > 59 || (clock[3] !== undefined && Number(clock[3]) > 59))) {
      return fail('After a colon the number only goes up to 59 (10:00, 1:30:00).');
    }
    const hoursThenMinutes = /^(\d+)\s*h\s*(\d{1,2})$/i.exec(text);
    const minutesThenSeconds = /^(\d+)\s*m(?:in)?\s*(\d{1,2})$/i.exec(text);
    if (hoursThenMinutes) seconds = Number(hoursThenMinutes[1]) * 3600 + Number(hoursThenMinutes[2]) * 60;
    else if (minutesThenSeconds) seconds = Number(minutesThenSeconds[1]) * 60 + Number(minutesThenSeconds[2]);
    else seconds = parseDuration(text);
    // parseDuration gives nothing for "0m" or "0h0m": say what is wrong instead of "not a duration".
    if (seconds === undefined && !/[1-9]/.test(text) && parseDuration(text.replace(/0+/g, '1')) !== undefined) seconds = 0;
  }

  if (seconds === undefined || !Number.isFinite(seconds)) return fail('Not a duration. Try 10m, 1h30m, 90s, 10:00 or just 5 for minutes.');
  if (seconds < 1) return fail('A timer needs at least 1 second.');
  if (seconds > MAX_TIMER_SECONDS) return fail('The longest timer is 99 h.');
  return { kind: 'ok', seconds };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function startOfDay(t: number): number {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * A moment as a time of day, relative to now: "14:32", "tomorrow 00:15", "yesterday 23:50",
 * and with the date when it is further away ("30 Dec 09:00").
 */
export function clockText(at: number, now: number): string {
  const time = localTime(at);
  // Rounded, because a day with a clock change is 23 or 25 hours long.
  const days = Math.round((startOfDay(at) - startOfDay(now)) / 86_400_000);
  if (days === 0) return time;
  if (days === 1) return `tomorrow ${time}`;
  if (days === -1) return `yesterday ${time}`;
  const d = new Date(at);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${time}`;
}

/** What the form shows under a valid duration: "1 h 30 min · ends 16:02". */
export function durationPreview(seconds: number, now: number): string {
  return `${formatDuration(seconds)} · ends ${clockText(now + seconds * 1000, now)}`;
}

/**
 * How long ago a timer finished: "+0:42", "+1:05:00", and in days once the hours stop meaning
 * anything ("+61 d 2 h" for one that was forgotten over the holidays).
 */
export function overtimeText(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  if (s < 100 * 3600) return `+${formatClock(s)}`;
  return `+${Math.floor(s / 86_400)} d ${Math.floor((s % 86_400) / 3600)} h`;
}

export type TimerTone = 'running' | 'done' | 'round' | 'minimum' | 'over';

/** One timer as the list shows it. Everything that changes with the clock is plain text or a number. */
export interface TimerRow {
  /** Stable identity of the timer across updates. */
  key: string;
  kind: 'quick' | 'step';
  phase: 'running' | 'finished';
  tone: TimerTone;
  /** The timer's name: a free timer's label, or the step it belongs to. */
  name: string;
  /** For a step timer: which protocol and step ("Free-floating IF · Day 1 · step 2 of 11"). */
  where?: string;
  /** Status in words, so a finished timer is not marked by colour alone. */
  badge: string;
  /** "9:05" while running, "+0:42" once finished ("+61 d 2 h" when that was long ago). */
  clock: string;
  /** Read out after the clock by screen readers: "left" or "over". */
  clockUnit: string;
  /** "ends 14:32", "ended 14:32 · tap on the glasses for round 2". */
  caption: string;
  /** Elapsed share of the current round, 0 to 1 (1 once finished). */
  progress: number;
  quickId?: string;
  protocolId?: string;
  protocolTitle?: string;
}

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

export function timerKey(ref: TimerRef): string {
  return ref.quick ? `q:${ref.quick.id}` : `s:${ref.protocol?.id ?? ''}:${ref.stepIndex ?? -1}`;
}

/** Elapsed share of a running timer. Uses its own start and end, so "+1 min" on the glasses is counted. */
export function progressOf(ref: TimerRef, now: number): number {
  const { timer } = ref;
  if (timer.status !== 'running') return 1;
  if (timer.endsAt === undefined) return 0;
  const plannedMs = (ref.quick?.seconds ?? ref.step?.timer?.seconds ?? 0) * 1000;
  const totalMs = timer.startedAt !== undefined && timer.endsAt > timer.startedAt ? timer.endsAt - timer.startedAt : plannedMs;
  if (!(totalMs > 0)) return 0;
  return clamp01(1 - (timer.endsAt - now) / totalMs);
}

export function timerRow(state: AppState, ref: TimerRef, now: number): TimerRow {
  const { timer, protocol, step, stepIndex, quick } = ref;
  const running = timer.status === 'running';
  const spec = step?.timer;
  const rounds = spec?.rounds ?? 1;
  const max = spec?.maxSeconds;

  let tone: TimerTone = 'running';
  let badge = 'Running';
  if (!running) {
    if (timer.over) [tone, badge] = ['over', '▲ Past limit'];
    else if (timer.status === 'roundDone') [tone, badge] = ['round', `Round ${timer.round + 1}/${rounds} done`];
    else if (max !== undefined) [tone, badge] = ['minimum', 'Minimum reached'];
    else [tone, badge] = ['done', 'Time’s up'];
  }

  const parts: string[] = [];
  if (running) {
    if (timer.endsAt !== undefined) parts.push(`ends ${clockText(timer.endsAt, now)}`);
    if (rounds > 1) parts.push(`round ${timer.round + 1} of ${rounds}`);
    if (max !== undefined) parts.push(`limit ${formatDuration(max)}`);
  } else {
    if (timer.endedAt !== undefined) parts.push(`ended ${clockText(timer.endedAt, now)}`);
    if (tone === 'round') parts.push(`tap on the glasses for round ${timer.round + 2}`);
    if (tone === 'over' && max !== undefined) parts.push(`${formatDuration(max)} limit passed`);
    if (tone === 'minimum' && max !== undefined) {
      parts.push(timer.startedAt !== undefined ? `limit ${clockText(timer.startedAt + max * 1000, now)}` : `limit ${formatDuration(max)}`);
    }
  }

  const row: TimerRow = {
    key: timerKey(ref),
    kind: quick ? 'quick' : 'step',
    phase: running ? 'running' : 'finished',
    tone,
    name: ref.label,
    badge,
    clock: running ? formatClock(remainingSeconds(timer, now)) : overtimeText(overtimeSeconds(timer, now)),
    clockUnit: running ? 'left' : 'over',
    caption: parts.join(' · '),
    progress: progressOf(ref, now),
  };
  if (quick) row.quickId = quick.id;
  if (protocol && step && stepIndex !== undefined) {
    // The step as it reads right now: fill-in values and batch scale applied.
    row.name = stepLabel(viewStep(state, protocol, stepIndex), stepIndex);
    row.where = [protocol.title, step.section, `step ${stepIndex + 1} of ${protocol.steps.length}`].filter(Boolean).join(' · ');
    row.protocolId = protocol.id;
    row.protocolTitle = protocol.title;
  }
  return row;
}

/**
 * Every timer, in the order the list shows them: finished ones first (they need attention),
 * longest overdue on top, then running ones by time left.
 */
export function timerRows(state: AppState, now: number): TimerRow[] {
  return allTimers(state)
    .map((ref) => ({ ref, row: timerRow(state, ref, now) }))
    .sort((a, b) => {
      const rank = (x: { row: TimerRow }) => (x.row.phase === 'finished' ? 0 : 1);
      const when = (x: { ref: TimerRef }) => x.ref.timer.endsAt ?? x.ref.timer.endedAt ?? 0;
      return rank(a) - rank(b) || when(a) - when(b) || a.row.key.localeCompare(b.row.key);
    })
    .map((x) => x.row);
}

/** "2 running · 1 finished", or nothing when there are no timers. */
export function summaryText(rows: readonly TimerRow[]): string {
  const running = rows.filter((row) => row.phase === 'running').length;
  const finished = rows.length - running;
  return [running ? `${running} running` : '', finished ? `${finished} finished` : ''].filter(Boolean).join(' · ');
}

/** Free timers that have finished: what "Clear finished" removes. */
export function clearableCount(rows: readonly TimerRow[]): number {
  return rows.filter((row) => row.kind === 'quick' && row.phase === 'finished').length;
}

/* ---------- the view ---------- */

const HINT = 'For example 10m, 1h30m, 90s or 10:00. A plain number is minutes.';
const NAME_MAX = 40;

let viewSerial = 0;

function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

function setClass(el: Element, name: string, on: boolean): void {
  if (el.classList.contains(name) !== on) el.classList.toggle(name, on);
}

function setHidden(el: HTMLElement, hidden: boolean): void {
  if (el.hidden !== hidden) el.hidden = hidden;
}

interface Card {
  el: HTMLLIElement;
  patch(row: TimerRow): void;
  disarm(): void;
}

export function createTimersView(ctx: ViewContext): PhoneView {
  const uid = `timers-${++viewSerial}`;
  const cards = new Map<string, Card>();

  /** Screen-reader announcements for things that only change a label (an armed button). */
  const live = h('p', { class: 'timers-sr', 'aria-live': 'polite' });
  const say = (message: string): void => {
    live.textContent = message;
  };

  /* ----- new timer ----- */

  const nameInput = h('input', {
    class: 'field timers-input', id: `${uid}-name`, type: 'text', maxlength: NAME_MAX, autocomplete: 'off', autocapitalize: 'sentences',
    placeholder: 'For example Trypsin', enterkeyhint: 'next', 'data-field': 'name',
    onKeydown: (event: Event) => {
      // Enter in the name field moves on to the duration instead of submitting an empty form.
      if ((event as KeyboardEvent).key !== 'Enter') return;
      event.preventDefault();
      durationInput.focus();
    },
  });
  const durationInput = h('input', {
    class: 'field timers-duration', id: `${uid}-duration`, type: 'text', inputmode: 'text', autocomplete: 'off', autocapitalize: 'off',
    autocorrect: 'off', spellcheck: 'false', placeholder: '10m', enterkeyhint: 'go', 'aria-describedby': `${uid}-hint`, 'data-field': 'duration',
  });
  const hint = h('p', { class: 'meta timers-hint', id: `${uid}-hint`, 'aria-live': 'polite' }, HINT);
  /** Errors show once the field has been left or submitted, not while a value is half typed. */
  let complain = false;

  const paintHint = (): void => {
    const parsed = parseCustomDuration(durationInput.value);
    const error = parsed.kind === 'error' && complain;
    if (parsed.kind === 'ok') setText(hint, durationPreview(parsed.seconds, ctx.now()));
    else if (error) setText(hint, parsed.message);
    else if (parsed.kind === 'empty' && complain) setText(hint, 'Type a duration, or tap one of the buttons above.');
    else setText(hint, HINT);
    const invalid = error || (parsed.kind === 'empty' && complain);
    setClass(hint, 'is-error', invalid);
    setClass(hint, 'is-ok', parsed.kind === 'ok');
    if (invalid) durationInput.setAttribute('aria-invalid', 'true');
    else durationInput.removeAttribute('aria-invalid');
  };

  durationInput.addEventListener('input', () => {
    // An empty field is only a complaint right after a failed Start; typing starts afresh.
    if (!durationInput.value.trim()) complain = false;
    paintHint();
  });
  durationInput.addEventListener('blur', () => {
    if (durationInput.value.trim()) complain = true;
    paintHint();
  });

  /** The last timer started here, to tell a double tap from a second timer. The real clock: this is about the finger. */
  let lastStart = { seconds: 0, at: -Infinity };
  const justStarted = (): boolean => Date.now() - lastStart.at < DOUBLE_TAP_MS;

  const start = (seconds: number): void => {
    // The same length twice within a moment is one tap that bounced (gloves), not two timers.
    if (justStarted() && lastStart.seconds === seconds) return;
    const now = ctx.now();
    const before = ctx.store.get();
    const next = addQuickTimer(before, nameInput.value, seconds, now);
    if (next === before) return;
    lastStart = { seconds, at: Date.now() };
    ctx.store.set(next);
    const added = next.quickTimers[next.quickTimers.length - 1];
    nameInput.value = '';
    ctx.toast(`Started ${added.label} · ends ${clockText(added.endsAt, now)}`);
  };

  const presets = TIMER_PRESETS_MIN.map((minutes) =>
    h('button', {
      class: 'btn timers-preset', type: 'button', 'data-preset': minutes, 'aria-label': `Start a ${minutes} minute timer`,
      onClick: () => start(minutes * 60),
    }, h('span', { class: 'timers-preset-num' }, String(minutes)), h('span', { class: 'timers-preset-unit' }, 'min')),
  );

  const form = h('form', {
    class: 'timers-form', novalidate: true, 'aria-labelledby': `${uid}-new`,
    onSubmit: (event: Event) => {
      event.preventDefault();
      const parsed = parseCustomDuration(durationInput.value);
      // A double tap on Start: the first tap started the timer and emptied the field. Not an error.
      if (parsed.kind === 'empty' && justStarted()) return;
      if (parsed.kind !== 'ok') {
        complain = true;
        paintHint();
        durationInput.focus();
        return;
      }
      start(parsed.seconds);
      durationInput.value = '';
      complain = false;
      paintHint();
      // Closes the keyboard so the new timer is in view.
      durationInput.blur();
    },
  },
    h('h3', { class: 'sub timers-sub', id: `${uid}-new` }, 'New timer'),
    h('div', {},
      h('label', { class: 'timers-label', for: `${uid}-name` }, 'Name (optional)'),
      nameInput,
    ),
    h('div', {},
      h('p', { class: 'timers-label', id: `${uid}-presets` }, 'Start now'),
      h('div', { class: 'timers-presets', role: 'group', 'aria-labelledby': `${uid}-presets` }, ...presets),
    ),
    h('div', {},
      h('label', { class: 'timers-label', for: `${uid}-duration` }, 'Or type a duration'),
      h('div', { class: 'row timers-custom' },
        durationInput,
        h('button', { class: 'btn primary timers-start', type: 'submit', 'data-action': 'start' }, 'Start'),
      ),
      hint,
    ),
  );

  /* ----- list ----- */

  const summary = h('span', { class: 'meta timers-summary', 'data-role': 'summary' });
  const clearAll = h('button', {
    class: 'btn timers-clear-all', type: 'button', 'data-action': 'clear-finished', hidden: true,
    onClick: () => {
      const before = ctx.store.get();
      const count = before.quickTimers.filter((q) => q.status === 'done').length;
      if (!count) return;
      ctx.store.set(clearFinishedTimers(before));
      ctx.toast(count === 1 ? 'Cleared 1 finished timer.' : `Cleared ${count} finished timers.`);
    },
  }, 'Clear finished');
  /** Takes the focus when the button that had it is gone (its timer was stopped or cleared), so it does not fall back to the top of the page. */
  const listHeading = h('h3', { class: 'sub timers-sub', id: `${uid}-all`, tabindex: -1 }, 'All timers');
  const moveFocusFrom = (gone: Element): void => {
    if (gone.contains(document.activeElement)) listHeading.focus({ preventScroll: true });
  };
  const list = h('ul', { class: 'cards timers-list', 'aria-labelledby': `${uid}-all` });
  const empty = h('div', { class: 'empty timers-empty', 'data-role': 'empty' },
    h('p', { class: 'timers-empty-title' }, 'No timers right now.'),
    h('p', {}, 'Start one above. Step timers from protocols you are running show up here too, and the glasses have their own Timers screen (Home, then Timers).'),
  );

  function makeCard(first: TimerRow): Card {
    let row = first;
    let armed: ReturnType<typeof setTimeout> | undefined;
    let armedAt = 0;

    const name = h('h4', { class: 'timers-name' });
    const badge = h('span', { class: 'chip timers-badge' });
    const where = h('p', { class: 'meta timers-where' });
    const clock = h('span', { class: 'timers-clock-num' });
    const clockUnit = h('span', { class: 'timers-sr' });
    const caption = h('span', { class: 'timers-caption' });
    const fill = h('div', { class: 'timers-bar-fill' });
    const action = h('button', { class: 'btn timers-action', type: 'button' });
    const show = h('button', { class: 'btn timers-show', type: 'button', 'data-action': 'show' }, 'Show on glasses');

    const paintAction = (): void => {
      const stop = row.phase === 'running';
      setText(action, stop ? (armed !== undefined ? 'Tap again to stop' : 'Stop') : 'Clear');
      action.dataset.action = stop ? 'stop' : 'clear';
      setClass(action, 'danger', stop);
      setClass(action, 'is-armed', armed !== undefined);
    };
    const disarm = (): void => {
      if (armed === undefined) return;
      clearTimeout(armed);
      armed = undefined;
      paintAction();
    };

    action.addEventListener('click', () => {
      const id = row.quickId;
      if (id === undefined) return;
      if (row.phase === 'running' && armed === undefined) {
        armed = setTimeout(disarm, CONFIRM_MS);
        armedAt = Date.now();
        paintAction();
        say(`Tap again to stop ${row.name}.`);
        return;
      }
      // The real clock, not ctx.now(): this is about the finger, not about the timers.
      if (row.phase === 'running' && Date.now() - armedAt < DOUBLE_TAP_MS) return;
      const verb = row.phase === 'running' ? 'Stopped' : 'Cleared';
      disarm();
      ctx.store.set(stopQuickTimer(ctx.store.get(), id));
      ctx.toast(`${verb} ${row.name}.`);
    });
    show.addEventListener('click', () => {
      const id = row.protocolId;
      if (id === undefined) return;
      ctx.store.set(openProtocol(ctx.store.get(), id));
      // The app may have been closed on the glasses: bring it back before saying where the step is.
      ctx.showOnGlasses();
      ctx.toast(openedText(ctx.glassesState(), row.protocolTitle ?? 'the protocol'));
    });

    const el = h('li', { class: 'card timers-card', 'data-key': first.key },
      h('div', { class: 'timers-card-head' }, name, badge),
      where,
      h('div', { class: 'timers-clock', role: 'timer' }, clock, clockUnit, caption),
      h('div', { class: 'timers-bar', 'aria-hidden': 'true' }, fill),
      h('div', { class: 'row wrap timers-actions' }, show, action),
    );

    const patch = (next: TimerRow): void => {
      // Running -> finished turns Stop into Clear: an armed Stop is dropped so the labels stay true.
      if (next.phase !== row.phase) disarm();
      row = next;
      setText(name, row.name);
      setText(badge, row.badge);
      setText(where, row.where ?? '');
      setHidden(where, !row.where);
      setText(clock, row.clock);
      setText(clockUnit, ` ${row.clockUnit}, `);
      setText(caption, row.caption);
      const progress = row.progress.toFixed(4);
      if (fill.style.getPropertyValue('--timers-progress') !== progress) fill.style.setProperty('--timers-progress', progress);
      if (el.dataset.phase !== row.phase) el.dataset.phase = row.phase;
      if (el.dataset.tone !== row.tone) el.dataset.tone = row.tone;
      setHidden(show, row.kind !== 'step');
      setHidden(action, row.kind !== 'quick');
      paintAction();
    };
    patch(first);
    return { el, patch, disarm };
  }

  function reconcile(rows: TimerRow[]): void {
    const wanted: HTMLLIElement[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      let card = cards.get(row.key);
      if (card) card.patch(row);
      else {
        card = makeCard(row);
        cards.set(row.key, card);
      }
      seen.add(row.key);
      wanted.push(card.el);
    }
    for (const [key, card] of cards) {
      if (seen.has(key)) continue;
      card.disarm();
      moveFocusFrom(card.el);
      card.el.remove();
      cards.delete(key);
    }
    // The list is only touched when the set or order of timers changed, and then node by node,
    // so a button that has focus keeps it.
    if (wanted.length === list.children.length && wanted.every((el, i) => list.children[i] === el)) return;
    const focused = document.activeElement;
    wanted.forEach((el, i) => {
      if (list.children[i] !== el) list.insertBefore(el, list.children[i] ?? null);
    });
    if (focused instanceof HTMLElement && list.contains(focused) && document.activeElement !== focused) {
      focused.focus({ preventScroll: true });
    }
  }

  const element = h('section', { class: 'stack timers' },
    h('div', { class: 'row between' }, h('h2', {}, 'Timers'), summary),
    form,
    h('div', { class: 'row between timers-list-head' },
      listHeading,
      clearAll,
    ),
    list,
    empty,
    live,
  );

  function update(state: AppState): void {
    const rows = timerRows(state, ctx.now());
    reconcile(rows);
    setText(summary, summaryText(rows));
    const clearable = clearableCount(rows) > 0;
    if (!clearable) moveFocusFrom(clearAll);
    setHidden(clearAll, !clearable);
    setHidden(list, rows.length === 0);
    setHidden(empty, rows.length > 0);
    // The "ends 14:32" under a typed duration moves with the clock; the field itself is never touched.
    paintHint();
  }

  update(ctx.store.get());

  return {
    element,
    update,
    hide() {
      for (const card of cards.values()) card.disarm();
    },
  };
}
