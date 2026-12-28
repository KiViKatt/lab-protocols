/**
 * Calendar core: multi-day protocols laid out on calendar days, and export to any calendar
 * app as iCalendar. No DOM, no storage, no clock.
 *
 * Days are local calendar dates written 'YYYY-MM-DD' and times are 'HH:MM'. Nothing in here
 * touches the platform's date object: "feed on day 3" means the third calendar day wherever
 * the phone happens to be, and day arithmetic done through local timestamps slips by a day
 * around daylight-saving changes. Everything is integer arithmetic on the proleptic Gregorian
 * calendar, so the results are the same in every time zone.
 */

export interface PlanEvent {
  id: string;
  /** Local calendar day, 'YYYY-MM-DD'. */
  date: string;
  /** Local time 'HH:MM'. Without it the event is for some time that day. */
  time?: string;
  title: string;
  /** Protocol to open from this event. */
  protocolId?: string;
  /** Step of that protocol to open at. */
  stepIndex?: number;
  done?: boolean;
  note?: string;
  /** Shared by all events planned together, so a plan can be removed as a whole. */
  planId?: string;
}

export interface PlanTemplateItem {
  /** Days from the anchor day; negative for preparation ahead of it. */
  offset: number;
  title: string;
  /** Built-in protocol this item opens (the `builtin` key, not a library id). */
  builtin?: string;
  /** Code of the card of that protocol to open at ('21.1'). Without it the event opens the protocol as a whole. */
  card?: string;
  note?: string;
  /** Repeat every this many days … */
  repeatEvery?: number;
  /** … this many times in all, the first one at `offset`. */
  repeatCount?: number;
  time?: string;
}

export interface PlanTemplate {
  id: string;
  title: string;
  /** What the anchor day is, for the date picker ("Plating day"). */
  anchorLabel: string;
  items: PlanTemplateItem[];
}

const DAY_MS = 86_400_000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

type Civil = [year: number, month: number, day: number];

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

const isLeapYear = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/**
 * Day number of a calendar date, counted from 1970-01-01 = 0. The year is taken to start
 * in March so the leap day falls at its end and needs no special case.
 */
function dayNumber(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const dayOfYear = Math.floor((153 * (month > 2 ? month - 3 : month + 9) + 2) / 5) + day - 1;
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146_097 + dayOfEra - 719_468;
}

/** Inverse of dayNumber. */
function civilOf(dayNo: number): Civil {
  const z = dayNo + 719_468;
  const era = Math.floor(z / 146_097);
  const dayOfEra = z - era * 146_097;
  const yearOfEra = Math.floor(
    (dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36_524) - Math.floor(dayOfEra / 146_096)) / 365,
  );
  const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const m = Math.floor((5 * dayOfYear + 2) / 153);
  const day = dayOfYear - Math.floor((153 * m + 2) / 5) + 1;
  const month = m < 10 ? m + 3 : m - 9;
  return [yearOfEra + era * 400 + (month <= 2 ? 1 : 0), month, day];
}

function parseDate(date: string): Civil | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return undefined;
  return [year, month, day];
}

/** Arithmetic on a date that does not exist would quietly move a feed to the wrong day, so it throws. */
function civil(date: string): Civil {
  const parts = parseDate(date);
  if (!parts) throw new RangeError(`Not a calendar date: ${JSON.stringify(date)}`);
  return parts;
}

function dateString(dayNo: number): string {
  const [year, month, day] = civilOf(dayNo);
  if (year < 0 || year > 9999) throw new RangeError(`Year out of range: ${year}`);
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

const dayNumberOf = (date: string) => dayNumber(...civil(date));

/** True for a real calendar day written 'YYYY-MM-DD' (so not 2027-02-29, not 2027-2-9). */
export function isValidDate(date: string): boolean {
  return parseDate(date) !== undefined;
}

/** True for a 24-hour time written 'HH:MM'. */
export function isValidTime(time: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
}

/** The date `days` whole days after `date` (before it, if negative). Throws on an invalid date. */
export function addDays(date: string, days: number): string {
  if (!Number.isInteger(days)) throw new RangeError(`Not a whole number of days: ${days}`);
  return dateString(dayNumberOf(date) + days);
}

/** b − a in whole days: diffDays('2027-03-01', '2027-03-04') is 3. */
export function diffDays(a: string, b: string): number {
  return dayNumberOf(b) - dayNumberOf(a);
}

/**
 * The local calendar date at a moment in time. `utcOffsetMinutes` is minutes east of UTC
 * (Berlin in winter: 60, New York in winter: −300), which is the browser's
 * getTimezoneOffset() for that moment with the sign flipped. It is passed in rather than
 * looked up so this stays a pure function.
 */
export function dateOf(nowMs: number, utcOffsetMinutes: number): string {
  return dateString(Math.floor((nowMs + utcOffsetMinutes * 60_000) / DAY_MS));
}

/** Day of the week, 0 = Sunday … 6 = Saturday. */
export function weekdayOf(date: string): number {
  // Day 0 (1970-01-01) was a Thursday.
  return (((dayNumberOf(date) + 4) % 7) + 7) % 7;
}

/**
 * Short English day label for the glasses and the phone list: 'Today', 'Tomorrow',
 * 'Yesterday', otherwise 'Mon 4 Jan'. In another year than today's the year takes the
 * weekday's place ('4 Jan 2028'), because both do not fit in 12 characters and there the
 * year is what tells two dates apart. Anything that is not a date comes back unchanged, so
 * one damaged event cannot break a whole list.
 */
export function formatDay(date: string, today: string): string {
  const parts = parseDate(date);
  if (!parts) return date;
  const [year, month, day] = parts;
  const now = parseDate(today);
  if (now) {
    const delta = diffDays(today, date);
    if (delta === 0) return 'Today';
    if (delta === 1) return 'Tomorrow';
    if (delta === -1) return 'Yesterday';
    if (now[0] !== year) return `${day} ${MONTHS[month - 1]} ${year}`;
  }
  return `${WEEKDAYS[weekdayOf(date)]} ${day} ${MONTHS[month - 1]}`;
}

// Hyphen, plus, the real minus sign and the en dash that autocorrect turns a hyphen into.
const SIGN = '[+\\-\\u2212\\u2013]';
// "Day 1", "day -1", "DIV 7" (days in vitro). Not inside a word: "Sunday 3" is not day 3.
const DAY_WORD = new RegExp(`(?:day|div)\\s*(${SIGN}?)(\\d{1,3})(?![\\dA-Za-z])`, 'gi');
// "D2", "D-1". Capital only and not glued to other characters: "2D", "CD4", "D2O" are not days.
const DAY_LETTER = new RegExp(`D(${SIGN}?)(\\d{1,3})(?![\\dA-Za-z])`, 'g');
// What may not stand straight before a marker. Checked by hand on the character before the match:
// a lookbehind in the pattern would stop the whole page from loading in older phone WebViews.
const LETTER = /[A-Za-z]/;
const LETTER_OR_DIGIT = /[A-Za-z0-9]/;
// A neurobiologist's titles are full of D1/D2 that are dopamine receptors and mouse lines,
// not days: "D2 receptor", "D1-Cre", "D2-MSN", and "vitamin D3".
const NOT_A_DAY_AFTER = /^(?:-[A-Za-z]|\s*(?:receptors?|agonists?|antagonists?|MSNs?|SPNs?)\b)/i;
const NOT_A_DAY_BEFORE = /vitamin\s*$/i;

function firstMarker(text: string, pattern: RegExp, bare: boolean): { index: number; offset: number } | undefined {
  const glued = bare ? LETTER_OR_DIGIT : LETTER;
  for (const match of text.matchAll(pattern)) {
    if (match.index > 0 && glued.test(text[match.index - 1])) continue;
    const end = match.index + match[0].length;
    if (bare && (NOT_A_DAY_AFTER.test(text.slice(end)) || NOT_A_DAY_BEFORE.test(text.slice(0, match.index)))) continue;
    const value = Number(match[2]);
    const negative = match[1] !== '' && match[1] !== '+';
    // `|| 0` so "Day -0" is plain 0, never negative zero.
    return { index: match.index, offset: (negative ? -value : value) || 0 };
  }
  return undefined;
}

/**
 * Finds the day a section or protocol title is for: 'Day 1' → 1, 'Day -1 glass' → −1,
 * 'D2 wash' → 2, 'DIV 7' → 7. Only a number that follows a day word counts, so the card
 * number in '08 Day 0 checks' is not read as day 8. A sign has to touch its number
 * ('Day -1'; 'Day 1 - 2' is day 1). The first marker in the text wins.
 */
export function dayOffsetOf(text: string): number | undefined {
  const word = firstMarker(text, DAY_WORD, false);
  const letter = firstMarker(text, DAY_LETTER, true);
  if (word && letter) return word.index <= letter.index ? word.offset : letter.offset;
  return (word ?? letter)?.offset;
}

/**
 * Lays a multi-day protocol out on the calendar. Every run of steps under one section
 * heading that names a day ('Day 1', 'Day 2 (morning)') becomes an event on day0 + that
 * day, opening at the section's first step and titled '<protocol> · <section>'. Sections
 * that name no day are part of the day before them, so they get no event of their own.
 * A protocol without any dated section is one event on day0, or on the day its own title
 * names ('Neurons · Day -1 glass' is planned for the day before day0).
 *
 * `makeId` is called once for the plan id the events share, then once per event.
 */
export function planProtocol(
  protocol: { id: string; title: string; steps: { section?: string }[] },
  day0: string,
  makeId: () => string,
): PlanEvent[] {
  const planId = makeId();
  const events: PlanEvent[] = [];
  protocol.steps.forEach((step, stepIndex) => {
    const section = step.section;
    if (section === undefined) return;
    if (stepIndex > 0 && protocol.steps[stepIndex - 1].section === section) return;
    const offset = dayOffsetOf(section);
    if (offset === undefined) return;
    events.push({
      id: makeId(),
      date: addDays(day0, offset),
      title: `${protocol.title} · ${section}`,
      protocolId: protocol.id,
      stepIndex,
      planId,
    });
  });
  if (events.length) return events;
  return [{
    id: makeId(),
    date: addDays(day0, dayOffsetOf(protocol.title) ?? 0),
    title: protocol.title,
    protocolId: protocol.id,
    stepIndex: 0,
    planId,
  }];
}

// A mistyped repeat count must not fill the phone's storage with thousands of events.
const MAX_REPEATS = 366;

/**
 * Index of the step that is the card with this code ('21.1'), or undefined when the
 * protocol has no such card: an edited copy may have renumbered or dropped it, and opening
 * at a guessed step would lead through the wrong cards.
 */
export function cardStepIndex(steps: readonly { code?: string }[] | undefined, card: string): number | undefined {
  const index = steps?.findIndex((step) => step.code === card) ?? -1;
  return index >= 0 ? index : undefined;
}

/**
 * Turns a template into dated events around its anchor day. An item with `repeatEvery`
 * and `repeatCount` becomes that many events, `repeatEvery` days apart, the first at its
 * offset. `resolveProtocolId` maps a built-in key to the id that protocol has in this
 * library; if the protocol was deleted the event is still planned, just without a link.
 * Events come back in template order.
 *
 * An item that names a `card` opens its protocol at that card: the event gets the card's
 * step as `stepIndex`. That needs `stepsOf`, which gives the steps of a protocol in this
 * library by its id. Without it, or when the protocol has no card with that code, the event
 * is planned without a step and opens the protocol as a whole.
 *
 * `makeId` is called once for the plan id the events share, then once per event.
 */
export function applyTemplate(
  template: PlanTemplate,
  anchorDate: string,
  resolveProtocolId: (builtin: string) => string | undefined,
  makeId: () => string,
  stepsOf?: (protocolId: string) => readonly { code?: string }[] | undefined,
): PlanEvent[] {
  const planId = makeId();
  const events: PlanEvent[] = [];
  for (const item of template.items) {
    const every = item.repeatEvery ?? 0;
    const repeats = every >= 1 ? Math.min(Math.max(Math.floor(item.repeatCount ?? 1), 1), MAX_REPEATS) : 1;
    const protocolId = item.builtin === undefined ? undefined : resolveProtocolId(item.builtin);
    const stepIndex = protocolId === undefined || item.card === undefined ? undefined : cardStepIndex(stepsOf?.(protocolId), item.card);
    for (let i = 0; i < repeats; i++) {
      const event: PlanEvent = { id: makeId(), date: addDays(anchorDate, item.offset + i * every), title: item.title };
      if (item.time !== undefined) event.time = item.time;
      if (protocolId !== undefined) event.protocolId = protocolId;
      if (stepIndex !== undefined) event.stepIndex = stepIndex;
      if (item.note !== undefined) event.note = item.note;
      event.planId = planId;
      events.push(event);
    }
  }
  return events;
}

/**
 * Mouse cortical neuron culture (the JoVE 562 card set) around the plating day. The days
 * and wording are the lab's own cards. The cards say to feed "every 2-3 days"; a calendar
 * needs fixed days, so the later feeds start two days after the day 1 feed and then fall
 * on every third day, and each carries the cards' wording as a note.
 *
 * Both kinds of feed are in one protocol, so each item names the card it starts at: the day 1
 * feed adds medium (cards 20.x), the later feeds replace it (cards 21.x, "Use note 21 for
 * later feeds"). A later feed that opened at card 20.1 would lead through the add-only cards.
 */
export const NEURON_CULTURE_PLAN: PlanTemplate = {
  id: 'neuron-culture',
  title: 'Neuron culture',
  anchorLabel: 'Plating day (day 0)',
  items: [
    {
      offset: -14,
      title: 'Start conditioned medium (if not in stock)',
      builtin: 'jove562-cnbm',
      note: 'Needs 10-14 days before plating',
    },
    { offset: -3, title: 'Prepare reagents and stocks', builtin: 'jove562-plan' },
    { offset: -1, title: 'Clean and coat glass (PDL overnight)', builtin: 'jove562-glass' },
    { offset: 0, title: 'Isolate and plate neurons', builtin: 'jove562-day0' },
    { offset: 1, title: 'Day 1 feed: add 0.5 mL cNBM/B27 per well', builtin: 'jove562-feeds', card: '20.1' },
    {
      offset: 3,
      title: 'Feed: replace 0.5 mL per well',
      builtin: 'jove562-feeds',
      card: '21.1',
      repeatEvery: 3,
      repeatCount: 6,
      note: 'Every 2-3 days',
    },
  ],
};

const timeKey = (event: PlanEvent) => (event.time !== undefined && isValidTime(event.time) ? event.time : undefined);

function compareEvents(a: PlanEvent, b: PlanEvent): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  const [ta, tb] = [timeKey(a), timeKey(b)];
  if (ta === tb) return 0;
  if (ta === undefined) return 1;
  if (tb === undefined) return -1;
  return ta < tb ? -1 : 1;
}

/**
 * A new array ordered by date; within a day, events with a time come first in clock order
 * and events without one follow. A time is an appointment with the bench, while "some time
 * today" can wait, and on a display a few lines tall the appointment must not be pushed
 * off the screen. Events that tie keep the order they were given in.
 */
export function sortEvents(events: PlanEvent[]): PlanEvent[] {
  return [...events].sort(compareEvents);
}

/** The events of one day, sorted. */
export function eventsOn(events: PlanEvent[], date: string): PlanEvent[] {
  return sortEvents(events.filter((event) => event.date === date));
}

/** Events dated before today that are not done, oldest first. */
export function overdue(events: PlanEvent[], today: string): PlanEvent[] {
  return sortEvents(events.filter((event) => !event.done && isValidDate(event.date) && event.date < today));
}

/** Events from today through today + days − 1 (done ones included, so they can show ticked), sorted. */
export function upcoming(events: PlanEvent[], today: string, days: number): PlanEvent[] {
  const span = Math.floor(days);
  if (!(span >= 1)) return [];
  const last = addDays(today, span - 1);
  return sortEvents(events.filter((event) => isValidDate(event.date) && event.date >= today && event.date <= last));
}

/**
 * The weeks a month view shows: whole weeks from `weekStartsOn` (0 Sunday, 1 Monday), each
 * cell a date, with the neighbouring months' days filling the first and last week. Four to
 * six rows; `month` is 1-12.
 */
export function monthGrid(year: number, month: number, weekStartsOn: 0 | 1): string[][] {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError(`Not a month: ${year}-${month}`);
  }
  const first = dayNumber(year, month, 1);
  const lead = (((first + 4 - weekStartsOn) % 7) + 7) % 7;
  const weeks = Math.ceil((lead + daysInMonth(year, month)) / 7);
  return Array.from({ length: weeks }, (_, week) => (
    Array.from({ length: 7 }, (_, day) => dateString(first - lead + week * 7 + day))
  ));
}

/** RFC 5545 TEXT: backslash, semicolon and comma are escaped, a line break is written \n. */
function icsText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/[;,]/g, '\\$&')
    // Other control characters are not allowed in a content line at all.
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
}

function utf8Length(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
}

/**
 * Folds a content line: no line longer than 75 octets, continuation lines start with one
 * space (which counts). The limit is in UTF-8 bytes, and a fold in the middle of a
 * character would corrupt it, so the line is walked one whole character at a time.
 */
function foldLine(line: string): string {
  const lines: string[] = [];
  let current = '';
  let octets = 0;
  for (const char of line) {
    const size = utf8Length(char);
    if (octets + size > 75) {
      lines.push(current);
      current = ' ';
      octets = 1;
    }
    current += char;
    octets += size;
  }
  lines.push(current);
  return lines.join('\r\n');
}

/**
 * The same event has to keep the same UID in every export, or importing twice doubles the
 * calendar. Ids are written out character for character, anything outside the plain set as
 * _hex, so two different ids can never end up with the same UID.
 */
function icsUid(id: string): string {
  const safe = Array.from(id, (char) => (
    /[A-Za-z0-9.-]/.test(char) ? char : `_${(char.codePointAt(0) ?? 0).toString(16)}_`
  )).join('');
  return `${safe}@lab-protocols`;
}

const icsDate = (dayNo: number) => dateString(dayNo).replace(/-/g, '');

/** Timed events block half an hour: long enough to show in a day view, short enough not to claim the bench. */
const TIMED_MINUTES = 30;

/**
 * iCalendar (RFC 5545) text for any calendar app: one VEVENT per event. Events without a
 * time are all-day (DTEND is the following day, as the format wants an exclusive end).
 * Events with a time are written as floating local times, with no zone, so 09:30 stays
 * 09:30 on whatever device shows it, and last 30 minutes. `nowMs` stamps the export
 * (DTSTAMP, in UTC). Events whose date is not a real date are left out, since the format
 * has no way to carry them. "Done" is not exported: VEVENT has nothing for it.
 */
export function toIcs(events: PlanEvent[], opts: { nowMs: number; calendarName?: string }): string {
  const seconds = Math.floor(opts.nowMs / 1000);
  const stampDay = Math.floor(seconds / 86_400);
  const secondOfDay = seconds - stampDay * 86_400;
  const stamp = `${icsDate(stampDay)}T${pad(Math.floor(secondOfDay / 3600))}${pad(Math.floor(secondOfDay / 60) % 60)}${pad(secondOfDay % 60)}Z`;

  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Lab Protocols//Lab Protocols for Even G2//EN', 'CALSCALE:GREGORIAN'];
  if (opts.calendarName) lines.push(`X-WR-CALNAME:${icsText(opts.calendarName)}`);

  for (const event of sortEvents(events)) {
    if (!isValidDate(event.date)) continue;
    const day = dayNumberOf(event.date);
    lines.push('BEGIN:VEVENT', `UID:${icsUid(event.id)}`, `DTSTAMP:${stamp}`);
    const time = timeKey(event);
    if (time === undefined) {
      lines.push(`DTSTART;VALUE=DATE:${icsDate(day)}`, `DTEND;VALUE=DATE:${icsDate(day + 1)}`);
    } else {
      const start = Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
      const end = start + TIMED_MINUTES;
      const clock = (minutes: number) => `${pad(Math.floor(minutes / 60) % 24)}${pad(minutes % 60)}00`;
      lines.push(
        `DTSTART:${icsDate(day)}T${clock(start)}`,
        `DTEND:${icsDate(day + Math.floor(end / 1440))}T${clock(end)}`,
      );
    }
    lines.push(`SUMMARY:${icsText(event.title)}`);
    if (event.note) lines.push(`DESCRIPTION:${icsText(event.note)}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

/** Agenda headings carry the full date: pasted into a notebook, "Today" alone is wrong by tomorrow. */
function agendaHeading(date: string, today: string): string {
  const parts = parseDate(date);
  if (!parts) return date;
  const full = `${WEEKDAYS[weekdayOf(date)]} ${parts[2]} ${MONTHS[parts[1] - 1]} ${parts[0]}`;
  const relative = formatDay(date, today);
  return /^(Today|Tomorrow|Yesterday)$/.test(relative) ? `${full} · ${relative}` : full;
}

/**
 * The plan as plain text for copy and paste (lab notebook, chat, e-mail): one block per
 * day in date order, a line per event with [x] for done and [ ] for open, the time if it
 * has one, and its note indented underneath. Empty when there are no events.
 */
export function agendaText(events: PlanEvent[], today: string): string {
  const blocks: string[] = [];
  let date: string | undefined;
  let lines: string[] = [];
  for (const event of sortEvents(events)) {
    if (event.date !== date) {
      if (lines.length) blocks.push(lines.join('\n'));
      date = event.date;
      lines = [agendaHeading(date, today)];
    }
    const time = timeKey(event);
    lines.push(`[${event.done ? 'x' : ' '}] ${time === undefined ? '' : `${time} `}${event.title}`);
    for (const noteLine of (event.note ?? '').split(/\r\n|\r|\n/)) {
      if (noteLine.trim()) lines.push(`    ${noteLine.trim()}`);
    }
  }
  if (lines.length) blocks.push(lines.join('\n'));
  return blocks.join('\n\n');
}
