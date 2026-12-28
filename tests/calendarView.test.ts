import { describe, expect, it } from 'vitest';
import { NEURON_CULTURE_PLAN, applyTemplate, monthGrid, planProtocol } from '../src/core/schedule';
import type { PlanEvent } from '../src/core/schedule';
import {
  NOTE_MAX, TITLE_MAX, agendaGroups, createIdMaker, dayCounts, dayGroup, monthTitle, normalizeTime, planSummaries,
  plural, previewPlan, shiftMonth, validateEntry,
} from '../src/phone/views/calendar';
import type { EntryDraft } from '../src/phone/views/calendar';
import source from '../src/phone/views/calendar.ts?raw';
// The test runner hands style sheets over empty, '?raw' included, so this one is read from disk.
// @ts-ignore The project has no Node typings; this file only ever runs under Node.
import { readFileSync } from 'node:fs';

const styles: string = readFileSync(new URL('../src/phone/views/calendar.css', import.meta.url), 'utf8');

const TODAY = '2026-12-28';
const event = (id: string, date: string, rest: Partial<PlanEvent> = {}): PlanEvent => ({ id, date, title: id, ...rest });
const ids = (events: PlanEvent[]) => events.map((e) => e.id);
const counter = (prefix: string) => {
  let n = 0;
  return () => `${prefix}${++n}`;
};

describe('agendaGroups', () => {
  const events = [
    event('next-week', '2027-01-04'),
    event('today-untimed', TODAY),
    event('late-old', '2026-12-01'),
    event('today-9', TODAY, { time: '09:00' }),
    event('done-old', '2026-12-10', { done: true }),
    event('tomorrow-b', '2026-12-29'),
    event('late-new', '2026-12-27', { time: '16:00' }),
    event('done-yesterday', '2026-12-27', { done: true }),
    event('tomorrow-a', '2026-12-29', { time: '08:00' }),
    event('today-done', TODAY, { time: '07:00', done: true }),
    event('broken', 'soon'),
  ];
  const groups = agendaGroups(events, TODAY);

  it('orders the groups: overdue, today, coming days, done earlier, undated', () => {
    expect(groups.map((g) => [g.kind, g.date, g.label])).toEqual([
      ['overdue', undefined, 'Overdue'],
      ['today', TODAY, 'Today'],
      ['day', '2026-12-29', 'Tomorrow'],
      ['day', '2027-01-04', '4 Jan 2027'],
      ['earlier', undefined, 'Done earlier'],
      ['undated', undefined, 'No valid date'],
    ]);
  });

  it('lists overdue entries oldest first and leaves done ones out', () => {
    expect(ids(groups[0].events)).toEqual(['late-old', 'late-new']);
  });

  it('keeps done entries in today and puts timed entries first, in clock order', () => {
    expect(ids(groups[1].events)).toEqual(['today-done', 'today-9', 'today-untimed']);
  });

  it('groups coming entries by day', () => {
    expect(ids(groups[2].events)).toEqual(['tomorrow-a', 'tomorrow-b']);
    expect(ids(groups[3].events)).toEqual(['next-week']);
  });

  it('lists what was done earlier newest first', () => {
    expect(ids(groups[4].events)).toEqual(['done-yesterday', 'done-old']);
  });

  it('puts every entry in exactly one group', () => {
    const all = groups.flatMap((g) => ids(g.events));
    expect(all).toHaveLength(events.length);
    expect(new Set(all).size).toBe(events.length);
  });

  it('always has a Today group, and no Overdue group when nothing is late', () => {
    expect(agendaGroups([], TODAY)).toEqual([{ kind: 'today', date: TODAY, label: 'Today', events: [] }]);
    expect(agendaGroups([event('a', '2026-12-30')], TODAY).map((g) => g.kind)).toEqual(['today', 'day']);
  });

  it('moves an entry from today to overdue when the day turns', () => {
    const one = [event('a', TODAY)];
    expect(agendaGroups(one, TODAY)[0].kind).toBe('today');
    expect(agendaGroups(one, '2026-12-29').map((g) => [g.kind, ids(g.events)])).toEqual([['overdue', ['a']], ['today', []]]);
  });

  it('does not change the list it is given', () => {
    const copy = JSON.stringify(events);
    agendaGroups(events, TODAY);
    expect(JSON.stringify(events)).toBe(copy);
  });
});

describe('dayGroup', () => {
  const events = [event('b', '2026-12-20'), event('a', '2026-12-20', { time: '08:00', done: true }), event('c', '2026-12-21')];

  it('holds everything on that day, done or not, sorted', () => {
    expect(dayGroup(events, '2026-12-20', TODAY)).toEqual({ kind: 'day', date: '2026-12-20', label: 'Sun 20 Dec', events: [events[1], events[0]] });
  });

  it('is the today group for today, and empty for a free day', () => {
    expect(dayGroup(events, TODAY, TODAY)).toEqual({ kind: 'today', date: TODAY, label: 'Today', events: [] });
  });
});

describe('dayCounts', () => {
  it('counts entries and open entries per day', () => {
    const counts = dayCounts([
      event('a', TODAY), event('b', TODAY, { done: true }), event('c', TODAY, { time: '09:00' }),
      event('d', '2026-12-29', { done: true }),
    ]);
    expect(counts.get(TODAY)).toEqual({ total: 3, open: 2 });
    expect(counts.get('2026-12-29')).toEqual({ total: 1, open: 0 });
    expect(counts.get('2026-12-30')).toBeUndefined();
    expect(counts.size).toBe(2);
  });

  it('is empty for an empty calendar', () => {
    expect(dayCounts([]).size).toBe(0);
  });
});

describe('createIdMaker', () => {
  it('gives different ids within the same millisecond', () => {
    const makeId = createIdMaker(() => 1_800_000_000_000, 'salt');
    const made = Array.from({ length: 500 }, makeId);
    expect(new Set(made).size).toBe(500);
    expect(made[0]).toBe(`ev-${(1_800_000_000_000).toString(36)}-salt-0`);
    expect(made[36]).toBe(`ev-${(1_800_000_000_000).toString(36)}-salt-10`);
  });

  it('stays unique when the clock goes backwards', () => {
    let t = 5000;
    const makeId = createIdMaker(() => (t -= 7), 's');
    expect(new Set(Array.from({ length: 200 }, makeId)).size).toBe(200);
  });

  it('keeps two makers apart by their salt, also at the same moment', () => {
    const a = createIdMaker(() => 42, 'aaaa');
    const b = createIdMaker(() => 42, 'bbbb');
    expect(a()).not.toBe(b());
    const [c, d] = [createIdMaker(() => 42), createIdMaker(() => 42)];
    // Random salts: a clash is possible but one in 1.6 million.
    expect(c()).not.toBe(d());
  });

  it('survives a broken clock and makes ids safe for a calendar file', () => {
    const makeId = createIdMaker(() => Number.NaN, 'x');
    expect(makeId()).toBe('ev-0-x-0');
    expect(makeId()).toBe('ev-0-x-1');
    const real = createIdMaker(() => Date.now());
    for (let i = 0; i < 20; i++) expect(real()).toMatch(/^ev-[a-z0-9]+-[a-z0-9]*-?[a-z0-9]+$/);
  });

  it('gives a plan its own id and every entry another', () => {
    const makeId = createIdMaker(() => 1000, 's');
    const events = applyTemplate(NEURON_CULTURE_PLAN, '2027-01-11', () => undefined, makeId);
    expect(new Set(ids(events)).size).toBe(events.length);
    expect(new Set(events.map((e) => e.planId)).size).toBe(1);
    expect(ids(events)).not.toContain(events[0].planId);
  });
});

describe('normalizeTime', () => {
  it.each([['', ''], ['   ', ''], ['09:30', '09:30'], [' 23:59 ', '23:59'], ['09:30:00', '09:30'], ['09:30:15.250', '09:30'], ['00:00', '00:00']])(
    '%j becomes %j', (input, want) => expect(normalizeTime(input)).toBe(want),
  );

  it.each(['24:00', '9:30', '09:60', '0930', 'noon', '09:30 pm', '09:30:'])('%j is not a time', (input) => {
    expect(normalizeTime(input)).toBeUndefined();
  });
});

describe('validateEntry', () => {
  const protocols = [{ id: 'p1', title: 'Transcardial perfusion' }, { id: 'p2', title: 'x'.repeat(200) }];
  const draft = (over: Partial<EntryDraft> = {}): EntryDraft => ({ date: TODAY, time: '', title: 'Feed cells', protocolId: '', note: '', ...over });

  it('accepts the smallest entry and leaves the optional fields out', () => {
    expect(validateEntry(draft(), protocols)).toEqual({ ok: true, fields: { date: TODAY, title: 'Feed cells' } });
  });

  it('takes time, link and note, tidied up', () => {
    expect(validateEntry(draft({ time: '09:30:00', title: '  Perfuse \t mice  ', protocolId: 'p1', note: '  line 1\r\nline 2  ' }), protocols)).toEqual({
      ok: true,
      fields: { date: TODAY, time: '09:30', title: 'Perfuse mice', protocolId: 'p1', note: 'line 1\nline 2' },
    });
  });

  it('names an untitled entry after its protocol', () => {
    expect(validateEntry(draft({ title: '  ', protocolId: 'p1' }), protocols)).toEqual({
      ok: true, fields: { date: TODAY, title: 'Transcardial perfusion', protocolId: 'p1' },
    });
    const long = validateEntry(draft({ title: '', protocolId: 'p2' }), protocols);
    expect(long.ok && long.fields.title).toHaveLength(TITLE_MAX);
  });

  it('wants a title when nothing is linked', () => {
    expect(validateEntry(draft({ title: ' ' }), protocols)).toEqual({ ok: false, errors: { title: 'Give the entry a title, or link a protocol.' } });
  });

  it('drops a link to a protocol that is not in the library', () => {
    expect(validateEntry(draft({ protocolId: 'gone' }), protocols)).toEqual({ ok: true, fields: { date: TODAY, title: 'Feed cells' } });
    expect(validateEntry(draft({ title: '', protocolId: 'gone' }), protocols).ok).toBe(false);
  });

  it.each([['', 'Pick a date.'], ['   ', 'Pick a date.'], ['2027-02-29', 'That is not a calendar date.'], ['28.12.2026', 'That is not a calendar date.'], ['2026-12-28T10:00', 'That is not a calendar date.']])(
    'refuses the date %j', (date, message) => {
      expect(validateEntry(draft({ date }), protocols)).toEqual({ ok: false, errors: { date: message } });
    },
  );

  it('accepts a leap day and trims the date', () => {
    const result = validateEntry(draft({ date: ' 2028-02-29 ' }), protocols);
    expect(result.ok && result.fields.date).toBe('2028-02-29');
  });

  it('refuses a time that is none', () => {
    expect(validateEntry(draft({ time: '25:00' }), protocols)).toEqual({
      ok: false, errors: { time: 'Use a 24-hour time like 09:30, or leave it empty.' },
    });
  });

  it('limits the title and the note', () => {
    expect(validateEntry(draft({ title: 'a'.repeat(TITLE_MAX) }), protocols).ok).toBe(true);
    expect(validateEntry(draft({ title: 'a'.repeat(TITLE_MAX + 1) }), protocols)).toEqual({
      ok: false, errors: { title: `Keep the title under ${TITLE_MAX} characters.` },
    });
    expect(validateEntry(draft({ note: 'n'.repeat(NOTE_MAX) }), protocols).ok).toBe(true);
    expect(validateEntry(draft({ note: 'n'.repeat(NOTE_MAX + 1) }), protocols)).toEqual({
      ok: false, errors: { note: `Keep the note under ${NOTE_MAX} characters.` },
    });
  });

  it('reports every problem at once', () => {
    const result = validateEntry({ date: '', time: 'x', title: '', protocolId: '', note: 'n'.repeat(NOTE_MAX + 1) }, protocols);
    expect(result.ok ? [] : Object.keys(result.errors).sort()).toEqual(['date', 'note', 'time', 'title']);
  });
});

describe('previewPlan', () => {
  const protocol = { id: 'if', title: 'IF stain', steps: [{ section: 'Day 1' }, { section: 'Day 1' }, { section: 'Day 2' }, { section: 'Day -1 prep' }] };
  const build = (day0: string, makeId: () => string) => planProtocol(protocol, day0, makeId);

  it('gives the dated entries in date order and counts the ones before today', () => {
    const preview = previewPlan(' 2026-12-28 ', TODAY, build);
    expect(preview.ok && preview.events.map((e) => [e.date, e.title])).toEqual([
      ['2026-12-27', 'IF stain · Day -1 prep'], ['2026-12-29', 'IF stain · Day 1'], ['2026-12-30', 'IF stain · Day 2'],
    ]);
    expect(preview.ok && preview.past).toBe(1);
  });

  it('uses throw-away ids', () => {
    const preview = previewPlan('2027-01-11', TODAY, (day0, makeId) => applyTemplate(NEURON_CULTURE_PLAN, day0, () => undefined, makeId));
    expect(preview.ok && preview.events).toHaveLength(11);
    expect(preview.ok && preview.events.every((e) => e.id.startsWith('preview-'))).toBe(true);
    expect(preview.ok && preview.past).toBe(0);
  });

  it('says why there is nothing to show', () => {
    expect(previewPlan('', TODAY, build)).toEqual({ ok: false, reason: 'empty' });
    expect(previewPlan('2027-02-30', TODAY, build)).toEqual({ ok: false, reason: 'invalid' });
    // Day -1 of the first day of year 0 is outside what the calendar arithmetic handles.
    expect(previewPlan('0000-01-01', TODAY, build)).toEqual({ ok: false, reason: 'range' });
  });
});

describe('planSummaries', () => {
  const protocols = [{ id: 'if', title: 'IF stain' }];

  it('names a neuron culture, with its plating day and span', () => {
    const events = applyTemplate(NEURON_CULTURE_PLAN, '2027-01-11', () => undefined, counter('n'));
    events[3].done = true;
    expect(planSummaries(events, protocols)).toEqual([{
      planId: 'n1', label: 'Neuron culture', generic: false, count: 11, done: 1, first: '2026-12-28', last: '2027-01-29', anchor: '2027-01-11',
    }]);
  });

  it('names a planned protocol after the protocol', () => {
    const events = planProtocol({ id: 'if', title: 'IF stain', steps: [{ section: 'Day 1' }, { section: 'Day 2' }] }, '2026-12-28', counter('p'));
    expect(planSummaries(events, protocols)).toEqual([{
      planId: 'p1', label: 'IF stain', generic: false, count: 2, done: 0, first: '2026-12-29', last: '2026-12-30',
    }]);
  });

  it('falls back to the first entry, ignores loose entries, and sorts by first day', () => {
    const events = [
      event('loose', '2026-12-01'),
      event('b1', '2027-02-02', { planId: 'B', title: 'Later thing' }),
      event('a2', '2027-01-05', { planId: 'A', title: 'Second' }),
      event('a1', '2027-01-03', { planId: 'A', title: 'First', protocolId: 'gone' }),
    ];
    expect(planSummaries(events, protocols).map((p) => [p.planId, p.label, p.generic, p.count, p.first, p.last])).toEqual([
      ['A', 'First', true, 2, '2027-01-03', '2027-01-05'],
      ['B', 'Later thing', true, 1, '2027-02-02', '2027-02-02'],
    ]);
  });

  it('copes with a plan whose dates are damaged', () => {
    expect(planSummaries([event('x', 'nope', { planId: 'X' })], protocols)[0]).toMatchObject({ planId: 'X', first: '', last: '' });
  });
});

describe('month helpers', () => {
  it('titles a month, long and short', () => {
    expect(monthTitle(2026, 12)).toBe('December 2026');
    expect(monthTitle(2027, 9, true)).toBe('Sep 2027');
  });

  it('steps across year ends', () => {
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth(2027, 1, -1)).toEqual({ year: 2026, month: 12 });
    expect(shiftMonth(2026, 6, 0)).toEqual({ year: 2026, month: 6 });
    expect(shiftMonth(2026, 3, -27)).toEqual({ year: 2023, month: 12 });
  });

  it('stops at the edges of the years the calendar can show', () => {
    expect(shiftMonth(1, 1, -1)).toEqual({ year: 1, month: 1 });
    expect(shiftMonth(9998, 12, 1)).toEqual({ year: 9998, month: 12 });
  });

  it('brings a month the grid cannot draw back to one it can', () => {
    // An entry may be dated December 9999; that month's last week runs into year 10000, which the day arithmetic refuses.
    expect(() => monthGrid(9999, 12, 1)).toThrow();
    const shown = shiftMonth(9999, 12, 0);
    expect(shown).toEqual({ year: 9998, month: 12 });
    expect(monthGrid(shown.year, shown.month, 1).flat()).toContain('9998-12-31');
    const first = shiftMonth(0, 1, 0);
    expect(first).toEqual({ year: 1, month: 1 });
    expect(monthGrid(first.year, first.month, 1).flat()).toContain('0001-01-01');
  });

  it('counts with the right noun', () => {
    expect(plural(1, 'entry', 'entries')).toBe('1 entry');
    expect(plural(0, 'entry', 'entries')).toBe('0 entries');
    expect(plural(11, 'entry', 'entries')).toBe('11 entries');
  });
});

describe('the view file', () => {
  it('uses nothing the WebView may lack or that would let entry text run as HTML', () => {
    expect(source.length).toBeGreaterThan(1000);
    // Regular-expression lookbehind is a syntax error in older iOS WebViews.
    expect(source).not.toMatch(/\(\?<[=!]/);
    expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
    expect(source).not.toMatch(/\b(?:confirm|alert|prompt)\(/);
  });
});

describe('the style sheet', () => {
  // The page loads its own style sheet after the view's, so a view rule that is no more specific
  // than '.btn' or '.field' loses to it. Every selector therefore starts at the view's root class.
  const selectors = styles
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@media[^{]*\{/g, '')
    .split('}')
    .map((rule) => rule.split('{')[0].trim())
    .filter(Boolean)
    .flatMap((prelude) => prelude.split(',').map((selector) => selector.trim()));

  it('scopes every rule to the view', () => {
    expect(selectors.length).toBeGreaterThan(80);
    expect(selectors.filter((selector) => !/^\.calendar[ .]/.test(selector))).toEqual([]);
  });

  it('takes its colours from the page tokens and has no motion to switch off', () => {
    expect(styles).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    expect(styles).not.toMatch(/transition|animation|scroll-behavior/);
  });
});
