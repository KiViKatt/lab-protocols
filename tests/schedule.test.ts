import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NEURON_CULTURE_PLAN, addDays, agendaText, applyTemplate, cardStepIndex, dateOf, dayOffsetOf, diffDays, eventsOn, formatDay,
  isValidDate, isValidTime, monthGrid, overdue, planProtocol, sortEvents, toIcs, upcoming, weekdayOf,
} from '../src/core/schedule';
import type { PlanEvent, PlanTemplate } from '../src/core/schedule';
import source from '../src/core/schedule.ts?raw';

/** Ids in call order: p1, p2, … */
function counter(prefix = 'e'): () => string {
  let n = 0;
  return () => `${prefix}${++n}`;
}

const event = (id: string, date: string, rest: Partial<PlanEvent> = {}): PlanEvent => ({ id, date, title: id, ...rest });
const ids = (events: PlanEvent[]) => events.map((e) => e.id);

/** Independent oracle for the tests only: UTC has no daylight saving, so this is exact. */
const utcDate = (dayNo: number) => new Date(dayNo * 86_400_000).toISOString().slice(0, 10);
const utcDayNo = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

describe('isValidDate', () => {
  it.each(['2027-01-01', '2027-12-31', '2028-02-29', '2000-02-29', '2027-04-30'])('accepts %s', (date) => {
    expect(isValidDate(date)).toBe(true);
  });

  it.each([
    '2027-02-29', '1900-02-29', '2100-02-29', '2027-04-31', '2027-13-01', '2027-00-10', '2027-01-00',
    '2027-1-5', '27-01-05', '2027/01/05', '2027-01-05T00:00', ' 2027-01-05', '', 'tomorrow',
  ])('rejects %j', (date) => expect(isValidDate(date)).toBe(false));

  it('checks times the same way', () => {
    expect(['00:00', '09:30', '23:59'].every(isValidTime)).toBe(true);
    expect(['24:00', '9:30', '09:60', '0930', ''].some(isValidTime)).toBe(false);
  });
});

describe('addDays', () => {
  it.each([
    ['2027-01-31', 1, '2027-02-01'],
    ['2027-02-28', 1, '2027-03-01'],
    ['2028-02-28', 1, '2028-02-29'],
    ['2028-02-29', 1, '2028-03-01'],
    ['2028-03-01', -1, '2028-02-29'],
    ['2027-03-01', -1, '2027-02-28'],
    ['2027-12-31', 1, '2028-01-01'],
    ['2028-01-01', -1, '2027-12-31'],
    ['2027-03-01', -14, '2027-02-15'],
    ['2028-02-29', 365, '2029-02-28'],
    ['2028-02-29', 366, '2029-03-01'],
    ['2028-02-29', 1461, '2032-02-29'],
    ['2100-02-28', 1, '2100-03-01'],
    ['2000-02-28', 1, '2000-02-29'],
    ['2027-06-15', 0, '2027-06-15'],
    ['1969-12-31', 1, '1970-01-01'],
    ['1970-01-01', -1, '1969-12-31'],
  ])('%s %i -> %s', (date, days, expected) => expect(addDays(date, days)).toBe(expected));

  it('agrees with UTC arithmetic for every day from 1899 to 2101', () => {
    const start = utcDayNo('1899-12-25');
    const end = utcDayNo('2101-01-10');
    let date = '1899-12-25';
    for (let day = start; day < end; day++) {
      if (date !== utcDate(day)) throw new Error(`${date} should be ${utcDate(day)}`);
      date = addDays(date, 1);
    }
    expect(date).toBe('2101-01-10');
  });

  it('makes long jumps in one go', () => {
    for (const days of [-40_000, -366, -1, 0, 59, 60, 1000, 36_525, 146_097]) {
      expect(addDays('2027-03-01', days)).toBe(utcDate(utcDayNo('2027-03-01') + days));
    }
  });

  it('refuses dates that do not exist and fractions of a day', () => {
    expect(() => addDays('2027-02-30', 1)).toThrow(RangeError);
    expect(() => addDays('next week', 1)).toThrow(RangeError);
    expect(() => addDays('2027-03-01', 1.5)).toThrow(RangeError);
    expect(() => addDays('9999-12-31', 1)).toThrow(RangeError);
  });
});

describe('diffDays', () => {
  it.each([
    ['2027-03-01', '2027-03-04', 3],
    ['2027-03-04', '2027-03-01', -3],
    ['2027-03-01', '2027-03-01', 0],
    ['2027-12-31', '2028-01-01', 1],
    ['2028-02-28', '2028-03-01', 2],
    ['2027-02-28', '2027-03-01', 1],
    ['2027-01-01', '2028-01-01', 365],
    ['2028-01-01', '2029-01-01', 366],
    ['2000-01-01', '2400-01-01', 146_097],
  ])('%s -> %s is %i', (a, b, days) => expect(diffDays(a, b)).toBe(days));

  it('undoes addDays', () => {
    for (const days of [-800, -1, 0, 1, 31, 366, 5000]) {
      expect(diffDays('2027-10-31', addDays('2027-10-31', days))).toBe(days);
    }
  });
});

describe('dateOf', () => {
  const noonUtc = Date.UTC(2027, 2, 1, 12, 0, 0);

  it('is the UTC date at offset 0', () => {
    expect(dateOf(0, 0)).toBe('1970-01-01');
    expect(dateOf(noonUtc, 0)).toBe('2027-03-01');
    expect(dateOf(Date.UTC(2027, 2, 1, 23, 59, 59, 999), 0)).toBe('2027-03-01');
    expect(dateOf(Date.UTC(2027, 2, 2), 0)).toBe('2027-03-02');
  });

  it('moves the day boundary with the offset', () => {
    const lateEvening = Date.UTC(2027, 2, 1, 23, 30);
    expect(dateOf(lateEvening, 60)).toBe('2027-03-02'); // Berlin: already tomorrow
    expect(dateOf(lateEvening, -300)).toBe('2027-03-01'); // New York
    const earlyMorning = Date.UTC(2027, 2, 1, 2, 0);
    expect(dateOf(earlyMorning, -300)).toBe('2027-02-28'); // New York: still yesterday
    expect(dateOf(earlyMorning, 330)).toBe('2027-03-01'); // India, a half-hour zone
    expect(dateOf(noonUtc, 14 * 60)).toBe('2027-03-02'); // Kiritimati
    expect(dateOf(noonUtc, -12 * 60)).toBe('2027-03-01');
  });

  it('crosses a year and a leap day', () => {
    expect(dateOf(Date.UTC(2027, 11, 31, 23, 30), 60)).toBe('2028-01-01');
    expect(dateOf(Date.UTC(2028, 2, 1, 0, 30), -60)).toBe('2028-02-29');
  });

  it('works before 1970', () => {
    expect(dateOf(-1, 0)).toBe('1969-12-31');
    expect(dateOf(-86_400_000, 0)).toBe('1969-12-31');
    expect(dateOf(-86_400_001, 0)).toBe('1969-12-30');
  });
});

describe('weekdayOf', () => {
  it.each([
    ['1970-01-01', 4],
    ['2000-01-01', 6],
    ['2024-02-29', 4],
    ['2026-12-28', 1],
    ['2027-01-03', 0],
    ['2027-01-04', 1],
    ['2027-03-01', 1],
    ['2027-08-01', 0],
    ['1969-12-31', 3],
    ['1900-01-01', 1],
  ])('%s is weekday %i', (date, weekday) => expect(weekdayOf(date)).toBe(weekday));

  it('agrees with UTC for a few thousand days', () => {
    for (let day = -3000; day < 30_000; day += 7) {
      const dayNo = day + (day % 5);
      expect(weekdayOf(utcDate(dayNo))).toBe(new Date(dayNo * 86_400_000).getUTCDay());
    }
  });
});

describe('formatDay', () => {
  const today = '2027-01-03';

  it('names the days around today', () => {
    expect(formatDay('2027-01-03', today)).toBe('Today');
    expect(formatDay('2027-01-04', today)).toBe('Tomorrow');
    expect(formatDay('2027-01-02', today)).toBe('Yesterday');
  });

  it('writes other days of this year as weekday, day, month', () => {
    expect(formatDay('2027-01-05', today)).toBe('Tue 5 Jan');
    expect(formatDay('2027-01-01', today)).toBe('Fri 1 Jan');
    expect(formatDay('2027-09-29', today)).toBe('Wed 29 Sep');
    expect(formatDay('2027-12-31', today)).toBe('Fri 31 Dec');
    expect(formatDay('2027-01-04', '2027-06-01')).toBe('Mon 4 Jan');
  });

  it('gives the year instead of the weekday when the year differs', () => {
    expect(formatDay('2026-12-25', today)).toBe('25 Dec 2026');
    expect(formatDay('2028-02-29', today)).toBe('29 Feb 2028');
  });

  it('still says Tomorrow and Yesterday across New Year', () => {
    expect(formatDay('2028-01-01', '2027-12-31')).toBe('Tomorrow');
    expect(formatDay('2027-12-31', '2028-01-01')).toBe('Yesterday');
  });

  it('never needs more than 12 characters', () => {
    for (const from of ['2027-01-01', '2026-06-01', '2029-01-01']) {
      for (let i = 0; i < 366; i++) {
        const label = formatDay(addDays(from, i), '2027-06-15');
        if (label.length > 12) throw new Error(`${label} is too long`);
      }
    }
  });

  it('hands back what it cannot read', () => {
    expect(formatDay('soon', today)).toBe('soon');
    expect(formatDay('2027-02-30', today)).toBe('2027-02-30');
    expect(formatDay('2027-01-05', '')).toBe('Tue 5 Jan');
  });
});

describe('dayOffsetOf', () => {
  it.each([
    ['Day 1', 1],
    ['Day -1 glass', -1],
    ['Day \u22121', -1], // real minus sign
    ['Day \u20131 coat', -1], // en dash, as autocorrect writes it
    ['Day 0 isolation', 0],
    ['D2 wash', 2],
    ['DIV 7', 7],
    ['DIV7 feed', 7],
    ['div 14', 14],
    ['Day 2 (morning)', 2],
    ['08 Day 0 checks', 0],
    ['06 Day -1 glass', -1],
    ['07 Day -1 coat', -1],
    ['20 Day 1 feed', 1],
    ['Neurons · Day -1 glass', -1],
    ['Neurons · Day 0 isolation', 0],
    ['Free-floating IF · Day 1', 1],
    ['DAY 3', 3],
    ['day 10: image', 10],
    ['Day1', 1],
    ['Day +2', 2],
    ['Day 1-2 washes', 1],
    ['Day 1 - 2', 1],
    ['Day 2, then Day 3', 2],
    ['D-1 coat', -1],
    ['D0', 0],
    ['Staining (D3)', 3],
    ['D2 wash before Day 5', 2],
    ['Day 21 fix', 21],
    ['Day -0', 0],
  ])('%s -> %i', (text, offset) => expect(dayOffsetOf(text)).toBe(offset));

  it.each([
    'Setup',
    '',
    '08 Checks',
    '15 Digest 30 min',
    '21 Later feeds',
    'Wash 3 × 5 min',
    'Plan the run',
    'Sunday 3 washes',
    'Friday 2',
    'Today 5 plates',
    'Days 2-3',
    'Same day',
    '3-day protocol',
    'Day one',
    'Day - 1',
    'Day 2027',
    '2D culture',
    '3D 7',
    'CD4 sort',
    'D2O exchange',
    'D2 receptor staining',
    'D1 receptors',
    'D1R antibody',
    'D2-MSN recording',
    'D1-Cre genotyping',
    'D1 agonist',
    'Vitamin D3 stock',
    'd2 wash',
    'PBS 10 mL',
    'DIV',
  ])('%j has no day', (text) => expect(dayOffsetOf(text)).toBeUndefined());

  it('never returns negative zero', () => {
    expect(Object.is(dayOffsetOf('Day -0'), 0)).toBe(true);
  });
});

describe('planProtocol', () => {
  const steps = (...sections: (string | undefined)[]) => sections.map((section) => ({ section }));

  it('plans one event per dated section', () => {
    const protocol = { id: 'if', title: 'Free-floating IF', steps: steps('Day 1', 'Day 1', 'Day 1', 'Day 2', 'Day 2') };
    expect(planProtocol(protocol, '2027-03-01', counter())).toEqual([
      { id: 'e2', date: '2027-03-02', title: 'Free-floating IF · Day 1', protocolId: 'if', stepIndex: 0, planId: 'e1' },
      { id: 'e3', date: '2027-03-03', title: 'Free-floating IF · Day 2', protocolId: 'if', stepIndex: 3, planId: 'e1' },
    ]);
  });

  it('plans a protocol without sections as one event on day 0', () => {
    const protocol = { id: 'hot', title: 'HotSHOT genotyping', steps: [{}, {}, {}] };
    expect(planProtocol(protocol, '2027-03-01', counter())).toEqual([
      { id: 'e2', date: '2027-03-01', title: 'HotSHOT genotyping', protocolId: 'hot', stepIndex: 0, planId: 'e1' },
    ]);
  });

  it('plans a protocol whose sections name no day as one event on day 0', () => {
    const protocol = { id: 'slice', title: 'Acute slice prep', steps: steps('Setup', 'Dissection', 'Slicing') };
    const events = planProtocol(protocol, '2027-03-01', counter());
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ date: '2027-03-01', title: 'Acute slice prep', stepIndex: 0 });
  });

  it('uses a day in the protocol title when no section has one', () => {
    const glass = { id: 'glass', title: 'Neurons · Day -1 prep', steps: steps('06 Clean glass', '07 Coat') };
    expect(planProtocol(glass, '2028-03-01', counter())[0]).toMatchObject({
      date: '2028-02-29', title: 'Neurons · Day -1 prep', stepIndex: 0,
    });
    const empty = { id: 'x', title: 'Day 2 imaging', steps: [] };
    expect(planProtocol(empty, '2027-12-30', counter())).toEqual([
      { id: 'e2', date: '2028-01-01', title: 'Day 2 imaging', protocolId: 'x', stepIndex: 0, planId: 'e1' },
    ]);
  });

  it('lets a dated section win over the title', () => {
    const protocol = { id: 'p', title: 'Day 5 thing', steps: steps('Day 1') };
    expect(planProtocol(protocol, '2027-03-01', counter()).map((e) => e.date)).toEqual(['2027-03-02']);
  });

  it('keeps undated sections with the day before them', () => {
    // The day 0 card set: one dated heading, then the rest of the day under plain headings.
    const protocol = {
      id: 'day0',
      title: 'Neurons',
      steps: steps('08 Day 0 checks', '08 Day 0 checks', '09 Rinse and set up', '10 Tubes and washes', '20 Day 1 feed', '21 Later feeds'),
    };
    expect(planProtocol(protocol, '2027-03-01', counter())).toEqual([
      { id: 'e2', date: '2027-03-01', title: 'Neurons · 08 Day 0 checks', protocolId: 'day0', stepIndex: 0, planId: 'e1' },
      { id: 'e3', date: '2027-03-02', title: 'Neurons · 20 Day 1 feed', protocolId: 'day0', stepIndex: 4, planId: 'e1' },
    ]);
  });

  it('gives no event to undated sections or loose steps that come first', () => {
    const protocol = { id: 'p', title: 'P', steps: steps(undefined, 'Setup', 'Day 1', undefined, 'Day 3') };
    const events = planProtocol(protocol, '2027-03-01', counter());
    expect(events.map((e) => [e.date, e.stepIndex])).toEqual([['2027-03-02', 2], ['2027-03-04', 4]]);
  });

  it('handles negative days and month ends', () => {
    const protocol = { id: 'p', title: 'Culture', steps: steps('Day -1 glass', 'Day 0', 'Day 1', 'DIV 7') };
    expect(planProtocol(protocol, '2028-03-01', counter()).map((e) => e.date)).toEqual([
      '2028-02-29', '2028-03-01', '2028-03-02', '2028-03-08',
    ]);
  });

  it('plans each dated section, also two on the same day or one that comes back', () => {
    const protocol = { id: 'p', title: 'P', steps: steps('06 Day -1 glass', '07 Day -1 coat', 'Day 1', 'Wash', 'Day 1') };
    const events = planProtocol(protocol, '2027-01-01', counter());
    expect(events.map((e) => [e.date, e.stepIndex])).toEqual([
      ['2026-12-31', 0], ['2026-12-31', 1], ['2027-01-02', 2], ['2027-01-02', 4],
    ]);
    expect(new Set(events.map((e) => e.planId))).toEqual(new Set(['e1']));
    expect(new Set(ids(events)).size).toBe(4);
  });

  it('refuses a day 0 that is not a date', () => {
    expect(() => planProtocol({ id: 'p', title: 'P', steps: [] }, '2027-02-31', counter())).toThrow(RangeError);
  });
});

describe('applyTemplate', () => {
  const library: Record<string, string> = {
    'jove562-cnbm': 'lib-cnbm',
    'jove562-plan': 'lib-plan',
    'jove562-glass': 'lib-glass',
    'jove562-day0': 'lib-day0',
    'jove562-feeds': 'lib-feeds',
  };
  const resolve = (builtin: string) => library[builtin];

  it('keeps the neuron plan as the cards have it', () => {
    expect(NEURON_CULTURE_PLAN.items).toEqual([
      { offset: -14, title: 'Start conditioned medium (if not in stock)', builtin: 'jove562-cnbm', note: 'Needs 10-14 days before plating' },
      { offset: -3, title: 'Prepare reagents and stocks', builtin: 'jove562-plan' },
      { offset: -1, title: 'Clean and coat glass (PDL overnight)', builtin: 'jove562-glass' },
      { offset: 0, title: 'Isolate and plate neurons', builtin: 'jove562-day0' },
      // Each feed names the card it opens at: the day 1 feed adds (20.x), the later feeds replace (21.x).
      { offset: 1, title: 'Day 1 feed: add 0.5 mL cNBM/B27 per well', builtin: 'jove562-feeds', card: '20.1' },
      { offset: 3, title: 'Feed: replace 0.5 mL per well', builtin: 'jove562-feeds', card: '21.1', repeatEvery: 3, repeatCount: 6, note: 'Every 2-3 days' },
    ]);
    expect(NEURON_CULTURE_PLAN.id).toBeTruthy();
    expect(NEURON_CULTURE_PLAN.title).toBeTruthy();
    expect(NEURON_CULTURE_PLAN.anchorLabel).toMatch(/plating/i);
  });

  it('dates the neuron plan around a plating day', () => {
    const events = applyTemplate(NEURON_CULTURE_PLAN, '2027-03-10', resolve, counter());
    const feed = { title: 'Feed: replace 0.5 mL per well', protocolId: 'lib-feeds', note: 'Every 2-3 days', planId: 'e1' };
    expect(events).toEqual([
      {
        id: 'e2', date: '2027-02-24', title: 'Start conditioned medium (if not in stock)',
        protocolId: 'lib-cnbm', note: 'Needs 10-14 days before plating', planId: 'e1',
      },
      { id: 'e3', date: '2027-03-07', title: 'Prepare reagents and stocks', protocolId: 'lib-plan', planId: 'e1' },
      { id: 'e4', date: '2027-03-09', title: 'Clean and coat glass (PDL overnight)', protocolId: 'lib-glass', planId: 'e1' },
      { id: 'e5', date: '2027-03-10', title: 'Isolate and plate neurons', protocolId: 'lib-day0', planId: 'e1' },
      { id: 'e6', date: '2027-03-11', title: 'Day 1 feed: add 0.5 mL cNBM/B27 per well', protocolId: 'lib-feeds', planId: 'e1' },
      { id: 'e7', date: '2027-03-13', ...feed },
      { id: 'e8', date: '2027-03-16', ...feed },
      { id: 'e9', date: '2027-03-19', ...feed },
      { id: 'e10', date: '2027-03-22', ...feed },
      { id: 'e11', date: '2027-03-25', ...feed },
      { id: 'e12', date: '2027-03-28', ...feed },
    ]);
  });

  it('dates the neuron plan across a leap day and a new year', () => {
    const leap = applyTemplate(NEURON_CULTURE_PLAN, '2028-03-01', resolve, counter());
    expect(leap.map((e) => e.date)).toEqual([
      '2028-02-16', '2028-02-27', '2028-02-29', '2028-03-01', '2028-03-02',
      '2028-03-04', '2028-03-07', '2028-03-10', '2028-03-13', '2028-03-16', '2028-03-19',
    ]);
    const newYear = applyTemplate(NEURON_CULTURE_PLAN, '2027-01-02', resolve, counter());
    expect(newYear.map((e) => e.date)).toEqual([
      '2026-12-19', '2026-12-30', '2027-01-01', '2027-01-02', '2027-01-03',
      '2027-01-05', '2027-01-08', '2027-01-11', '2027-01-14', '2027-01-17', '2027-01-20',
    ]);
  });

  it('gives every event its own id and the whole plan one plan id', () => {
    const events = applyTemplate(NEURON_CULTURE_PLAN, '2027-03-10', resolve, counter());
    expect(new Set(ids(events)).size).toBe(events.length);
    expect(new Set(events.map((e) => e.planId))).toEqual(new Set(['e1']));
    expect(ids(events)).not.toContain('e1');
    const again = applyTemplate(NEURON_CULTURE_PLAN, '2027-04-10', resolve, counter('x'));
    expect(again[0].planId).toBe('x1');
  });

  it('still plans events whose protocol is not in the library', () => {
    const events = applyTemplate(NEURON_CULTURE_PLAN, '2027-03-10', () => undefined, counter());
    expect(events).toHaveLength(11);
    expect(events.every((e) => !('protocolId' in e))).toBe(true);
  });

  it('expands repeats and carries time and note', () => {
    const template: PlanTemplate = {
      id: 't',
      title: 'T',
      anchorLabel: 'Start',
      items: [
        { offset: -2, title: 'Thaw', time: '16:00' },
        { offset: 0, title: 'Image', repeatEvery: 7, repeatCount: 3, time: '09:30', note: 'Same field' },
        { offset: 1, title: 'Count without spacing', repeatCount: 5 },
        { offset: 2, title: 'Spacing without count', repeatEvery: 2 },
        { offset: 3, title: 'Zero spacing', repeatEvery: 0, repeatCount: 4 },
        { offset: 4, title: 'Zero count', repeatEvery: 2, repeatCount: 0 },
      ],
    };
    const called: string[] = [];
    const events = applyTemplate(template, '2027-12-20', (builtin) => { called.push(builtin); return 'x'; }, counter());
    expect(events.map((e) => [e.date, e.title])).toEqual([
      ['2027-12-18', 'Thaw'],
      ['2027-12-20', 'Image'],
      ['2027-12-27', 'Image'],
      ['2028-01-03', 'Image'],
      ['2027-12-21', 'Count without spacing'],
      ['2027-12-22', 'Spacing without count'],
      ['2027-12-23', 'Zero spacing'],
      ['2027-12-24', 'Zero count'],
    ]);
    expect(events[0]).toEqual({ id: 'e2', date: '2027-12-18', time: '16:00', title: 'Thaw', planId: 'e1' });
    expect(events[2]).toEqual({ id: 'e4', date: '2027-12-27', time: '09:30', title: 'Image', note: 'Same field', planId: 'e1' });
    expect(called).toEqual([]);
  });

  it('caps a runaway repeat count', () => {
    const template: PlanTemplate = {
      id: 't', title: 'T', anchorLabel: 'Start', items: [{ offset: 0, title: 'Feed', repeatEvery: 1, repeatCount: 1e9 }],
    };
    const events = applyTemplate(template, '2027-01-01', resolve, counter());
    expect(events).toHaveLength(366);
    expect(events[365].date).toBe('2028-01-01');
  });

  it('plans nothing for an empty template', () => {
    expect(applyTemplate({ id: 't', title: 'T', anchorLabel: 'A', items: [] }, '2027-01-01', resolve, counter())).toEqual([]);
  });

  describe('an item that names a card', () => {
    // The feeding protocol as the parser gives it: three day 1 cards, then the later-feed cards.
    const feedSteps = [{ code: '20.1' }, { code: '20.2' }, { code: '20.3' }, { code: '21.1' }, { code: '21.2' }, { code: '21.3' }];
    const stepsOf = (id: string) => (id === 'lib-feeds' ? feedSteps : undefined);
    const stepOf = (events: PlanEvent[], title: string) => events.filter((e) => e.title === title).map((e) => e.stepIndex);

    it('opens the later feeds of the neuron plan at card 21.1 and the day 1 feed at card 20.1', () => {
      const events = applyTemplate(NEURON_CULTURE_PLAN, '2027-03-10', resolve, counter(), stepsOf);
      expect(stepOf(events, 'Feed: replace 0.5 mL per well')).toEqual([3, 3, 3, 3, 3, 3]);
      expect(stepOf(events, 'Day 1 feed: add 0.5 mL cNBM/B27 per well')).toEqual([0]);
      expect(events[10]).toEqual({
        id: 'e12', date: '2027-03-28', title: 'Feed: replace 0.5 mL per well', protocolId: 'lib-feeds', stepIndex: 3, note: 'Every 2-3 days', planId: 'e1',
      });
      // Items without a card open their protocol as a whole.
      expect(events.slice(0, 4).every((e) => !('stepIndex' in e))).toBe(true);
    });

    it('sets no step when the copy in the library has no card with that code', () => {
      const edited = () => [{ code: '20.1' }, {}, { code: '22.1' }];
      const events = applyTemplate(NEURON_CULTURE_PLAN, '2027-03-10', resolve, counter(), edited);
      expect(stepOf(events, 'Feed: replace 0.5 mL per well')).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
      expect(events.filter((e) => e.title === 'Feed: replace 0.5 mL per well').every((e) => !('stepIndex' in e) && e.protocolId === 'lib-feeds')).toBe(true);
      expect(stepOf(events, 'Day 1 feed: add 0.5 mL cNBM/B27 per well')).toEqual([0]);
    });

    it('sets no step when the caller gives no steps, the steps are unknown or the protocol is gone', () => {
      expect(applyTemplate(NEURON_CULTURE_PLAN, '2027-03-10', resolve, counter()).every((e) => !('stepIndex' in e))).toBe(true);
      expect(applyTemplate(NEURON_CULTURE_PLAN, '2027-03-10', resolve, counter(), () => undefined).every((e) => !('stepIndex' in e))).toBe(true);
      const asked: string[] = [];
      const gone = applyTemplate(NEURON_CULTURE_PLAN, '2027-03-10', () => undefined, counter(), (id) => { asked.push(id); return feedSteps; });
      expect(gone.every((e) => !('stepIndex' in e) && !('protocolId' in e))).toBe(true);
      expect(asked).toEqual([]);
    });

    it('matches the whole code, and the first card when a code is written twice', () => {
      expect(cardStepIndex(feedSteps, '21.1')).toBe(3);
      expect(cardStepIndex(feedSteps, '20.1')).toBe(0);
      expect(cardStepIndex(feedSteps, '1.1')).toBeUndefined();
      expect(cardStepIndex(feedSteps, '21.10')).toBeUndefined();
      expect(cardStepIndex([{ code: '21.1' }, { code: '21.1' }], '21.1')).toBe(0);
      expect(cardStepIndex([], '21.1')).toBeUndefined();
      expect(cardStepIndex(undefined, '21.1')).toBeUndefined();
    });
  });
});

describe('sortEvents', () => {
  it('orders by date, then timed events by time, then untimed ones', () => {
    const events = [
      event('untimed-2', '2027-03-02'),
      event('late-1', '2027-03-01', { time: '14:00' }),
      event('untimed-1', '2027-03-01'),
      event('early-1', '2027-03-01', { time: '09:30' }),
      event('timed-2', '2027-03-02', { time: '08:00' }),
      event('old', '2026-12-31', { time: '23:00' }),
    ];
    expect(ids(sortEvents(events))).toEqual(['old', 'early-1', 'late-1', 'untimed-1', 'timed-2', 'untimed-2']);
  });

  it('is stable for ties', () => {
    const events = [
      event('c', '2027-03-01'), event('a', '2027-03-01'), event('b', '2027-03-01'),
      event('t2', '2027-03-01', { time: '10:00' }), event('t1', '2027-03-01', { time: '10:00' }),
    ];
    expect(ids(sortEvents(events))).toEqual(['t2', 't1', 'c', 'a', 'b']);
  });

  it('treats a time it cannot read as no time', () => {
    const events = [event('bad', '2027-03-01', { time: 'noon' }), event('plain', '2027-03-01'), event('ok', '2027-03-01', { time: '12:00' })];
    expect(ids(sortEvents(events))).toEqual(['ok', 'bad', 'plain']);
  });

  it('returns a new array and leaves the input alone', () => {
    const events = [event('b', '2027-03-02'), event('a', '2027-03-01')];
    const sorted = sortEvents(events);
    expect(sorted).not.toBe(events);
    expect(ids(events)).toEqual(['b', 'a']);
    expect(sorted[0]).toBe(events[1]);
  });
});

describe('eventsOn, overdue, upcoming', () => {
  const events = [
    event('feed-3', '2027-03-04'),
    event('plate', '2027-03-01', { time: '09:00' }),
    event('glass', '2027-02-28', { done: true }),
    event('reagents', '2027-02-26'),
    event('check', '2027-03-01'),
    event('feed-1', '2027-03-02'),
    event('cnbm', '2027-02-15'),
    event('thaw', '2027-03-01', { time: '08:15', done: true }),
    event('broken', 'whenever'),
  ];

  it('eventsOn picks one day, sorted', () => {
    expect(ids(eventsOn(events, '2027-03-01'))).toEqual(['thaw', 'plate', 'check']);
    expect(eventsOn(events, '2027-03-03')).toEqual([]);
  });

  it('overdue is everything open before today, oldest first', () => {
    expect(ids(overdue(events, '2027-03-01'))).toEqual(['cnbm', 'reagents']);
    expect(ids(overdue(events, '2027-03-02'))).toEqual(['cnbm', 'reagents', 'plate', 'check']);
    expect(overdue(events, '2027-02-15')).toEqual([]);
  });

  it('upcoming covers today and the following days, done or not', () => {
    expect(ids(upcoming(events, '2027-03-01', 1))).toEqual(['thaw', 'plate', 'check']);
    expect(ids(upcoming(events, '2027-03-01', 2))).toEqual(['thaw', 'plate', 'check', 'feed-1']);
    expect(ids(upcoming(events, '2027-03-01', 3))).toEqual(['thaw', 'plate', 'check', 'feed-1']);
    expect(ids(upcoming(events, '2027-03-01', 4))).toEqual(['thaw', 'plate', 'check', 'feed-1', 'feed-3']);
    expect(ids(upcoming(events, '2027-02-26', 3))).toEqual(['reagents', 'glass']);
    expect(upcoming(events, '2027-03-01', 0)).toEqual([]);
    expect(upcoming(events, '2027-03-01', -3)).toEqual([]);
  });

  it('upcoming crosses a year end', () => {
    const list = [event('a', '2027-12-31'), event('b', '2028-01-01'), event('c', '2028-01-02')];
    expect(ids(upcoming(list, '2027-12-31', 2))).toEqual(['a', 'b']);
  });
});

describe('monthGrid', () => {
  const flat = (grid: string[][]) => grid.flat();
  const shape = (grid: string[][]) => grid.map((week) => week.map((date) => Number(date.slice(8))).join(' '));

  it('August 2027 starts on a Sunday: week starting Sunday', () => {
    expect(shape(monthGrid(2027, 8, 0))).toEqual([
      '1 2 3 4 5 6 7',
      '8 9 10 11 12 13 14',
      '15 16 17 18 19 20 21',
      '22 23 24 25 26 27 28',
      '29 30 31 1 2 3 4',
    ]);
    expect(monthGrid(2027, 8, 0)[0][0]).toBe('2027-08-01');
    expect(monthGrid(2027, 8, 0)[4][6]).toBe('2027-09-04');
  });

  it('August 2027 starts on a Sunday: week starting Monday', () => {
    expect(shape(monthGrid(2027, 8, 1))).toEqual([
      '26 27 28 29 30 31 1',
      '2 3 4 5 6 7 8',
      '9 10 11 12 13 14 15',
      '16 17 18 19 20 21 22',
      '23 24 25 26 27 28 29',
      '30 31 1 2 3 4 5',
    ]);
    expect(monthGrid(2027, 8, 1)[0][0]).toBe('2027-07-26');
    expect(monthGrid(2027, 8, 1)[5][6]).toBe('2027-09-05');
  });

  it('March 2027 starts on a Monday: week starting Monday', () => {
    expect(shape(monthGrid(2027, 3, 1))).toEqual([
      '1 2 3 4 5 6 7',
      '8 9 10 11 12 13 14',
      '15 16 17 18 19 20 21',
      '22 23 24 25 26 27 28',
      '29 30 31 1 2 3 4',
    ]);
    expect(monthGrid(2027, 3, 1)[4][6]).toBe('2027-04-04');
  });

  it('March 2027 starts on a Monday: week starting Sunday', () => {
    expect(shape(monthGrid(2027, 3, 0))).toEqual([
      '28 1 2 3 4 5 6',
      '7 8 9 10 11 12 13',
      '14 15 16 17 18 19 20',
      '21 22 23 24 25 26 27',
      '28 29 30 31 1 2 3',
    ]);
    expect(monthGrid(2027, 3, 0)[0][0]).toBe('2027-02-28');
  });

  it('fits February 2027 (Monday to Sunday) in four rows', () => {
    expect(monthGrid(2027, 2, 1)).toHaveLength(4);
    expect(flat(monthGrid(2027, 2, 1))[0]).toBe('2027-02-01');
    expect(flat(monthGrid(2027, 2, 1))[27]).toBe('2027-02-28');
    expect(monthGrid(2027, 2, 0)).toHaveLength(5);
  });

  it('reaches into the neighbouring years', () => {
    const january = monthGrid(2027, 1, 1); // 1 Jan 2027 is a Friday
    expect(january[0]).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
    const december = monthGrid(2027, 12, 0);
    expect(december[december.length - 1][6]).toBe('2028-01-01');
  });

  it('includes the leap day', () => {
    expect(flat(monthGrid(2028, 2, 1))).toContain('2028-02-29');
    expect(flat(monthGrid(2027, 2, 1))).not.toContain('2027-02-29');
  });

  it('always gives whole, consecutive weeks that hold the entire month', () => {
    for (let year = 2024; year <= 2030; year++) {
      for (let month = 1; month <= 12; month++) {
        for (const weekStartsOn of [0, 1] as const) {
          const grid = monthGrid(year, month, weekStartsOn);
          const cells = flat(grid);
          const prefix = `${year}-${String(month).padStart(2, '0')}-`;
          const inMonth = cells.filter((date) => date.startsWith(prefix));
          const ok = grid.length >= 4 && grid.length <= 6
            && grid.every((week) => week.length === 7 && weekdayOf(week[0]) === weekStartsOn)
            && cells.every((date, i) => i === 0 || diffDays(cells[i - 1], date) === 1)
            && inMonth[0] === `${prefix}01`
            && inMonth.length === diffDays(`${prefix}01`, addDays(`${prefix}28`, 4).slice(0, 8) + '01')
            // No spare week: the first and the last row both touch the month.
            && grid[0].some((date) => date.startsWith(prefix))
            && grid[grid.length - 1].some((date) => date.startsWith(prefix));
          if (!ok) throw new Error(`bad grid for ${prefix} starting ${weekStartsOn}`);
        }
      }
    }
  });

  it('refuses a month that does not exist', () => {
    expect(() => monthGrid(2027, 0, 1)).toThrow(RangeError);
    expect(() => monthGrid(2027, 13, 1)).toThrow(RangeError);
  });
});

/** Minimal reader for what toIcs writes: unfolds, then splits each content line at its first colon. */
function readIcs(ics: string): { name: string; value: string }[] {
  const unfolded = ics.replace(/\r\n /g, '');
  return unfolded.split('\r\n').filter(Boolean).map((line) => {
    const colon = line.indexOf(':');
    return { name: line.slice(0, colon), value: line.slice(colon + 1) };
  });
}

const unescapeText = (value: string) => value.replace(/\\([\\;,nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
const octets = (text: string) => new TextEncoder().encode(text).length;
const valuesOf = (ics: string, name: string) => readIcs(ics).filter((line) => line.name === name).map((line) => line.value);

describe('toIcs', () => {
  const nowMs = Date.UTC(2026, 11, 28, 7, 5, 9, 500);

  it('writes a complete calendar for an all-day and a timed event', () => {
    const ics = toIcs([
      event('ev-1', '2027-03-01', { title: 'Isolate and plate neurons', time: '09:30', note: 'Bring ice' }),
      event('ev-2', '2027-02-28', { title: 'Clean and coat glass (PDL overnight)' }),
    ], { nowMs, calendarName: 'Lab plan' });
    expect(ics).toBe([
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Lab Protocols//Lab Protocols for Even G2//EN',
      'CALSCALE:GREGORIAN',
      'X-WR-CALNAME:Lab plan',
      'BEGIN:VEVENT',
      'UID:ev-2@lab-protocols',
      'DTSTAMP:20261228T070509Z',
      'DTSTART;VALUE=DATE:20270228',
      'DTEND;VALUE=DATE:20270301',
      'SUMMARY:Clean and coat glass (PDL overnight)',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:ev-1@lab-protocols',
      'DTSTAMP:20261228T070509Z',
      'DTSTART:20270301T093000',
      'DTEND:20270301T100000',
      'SUMMARY:Isolate and plate neurons',
      'DESCRIPTION:Bring ice',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n'));
  });

  it('uses CRLF and nothing else to end lines', () => {
    const ics = toIcs([event('a', '2027-03-01', { note: 'one\ntwo\r\nthree\rfour' })], { nowMs });
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });

  it('is a valid empty calendar without events', () => {
    expect(toIcs([], { nowMs })).toBe(
      'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Lab Protocols//Lab Protocols for Even G2//EN\r\nCALSCALE:GREGORIAN\r\nEND:VCALENDAR\r\n',
    );
  });

  it('ends an all-day event on the next day, across months, years and leap days', () => {
    const ics = toIcs([event('a', '2027-12-31'), event('b', '2028-02-28'), event('c', '2028-02-29'), event('d', '2027-02-28')], { nowMs });
    expect(valuesOf(ics, 'DTSTART;VALUE=DATE')).toEqual(['20270228', '20271231', '20280228', '20280229']);
    expect(valuesOf(ics, 'DTEND;VALUE=DATE')).toEqual(['20270301', '20280101', '20280229', '20280301']);
  });

  it('writes timed events as floating local times lasting 30 minutes', () => {
    const ics = toIcs([
      event('a', '2027-03-01', { time: '00:00' }),
      event('b', '2027-03-01', { time: '09:45' }),
      event('c', '2027-12-31', { time: '23:45' }),
      event('d', '2028-02-28', { time: '23:30' }),
    ], { nowMs });
    expect(valuesOf(ics, 'DTSTART')).toEqual(['20270301T000000', '20270301T094500', '20271231T234500', '20280228T233000']);
    expect(valuesOf(ics, 'DTEND')).toEqual(['20270301T003000', '20270301T101500', '20280101T001500', '20280229T000000']);
    // Floating: no UTC marker and no zone parameter on start or end.
    expect(ics).not.toMatch(/DT(START|END)[^\r]*(Z|TZID)/);
  });

  it('falls back to all-day for a time it cannot read', () => {
    const ics = toIcs([event('a', '2027-03-01', { time: '25:00' })], { nowMs });
    expect(valuesOf(ics, 'DTSTART;VALUE=DATE')).toEqual(['20270301']);
  });

  it('stamps in UTC from nowMs, also before 1970 and on a leap day', () => {
    const stamp = (ms: number) => valuesOf(toIcs([event('a', '2027-03-01')], { nowMs: ms }), 'DTSTAMP')[0];
    expect(stamp(0)).toBe('19700101T000000Z');
    expect(stamp(Date.UTC(2028, 1, 29, 23, 59, 59))).toBe('20280229T235959Z');
    expect(stamp(Date.UTC(2027, 11, 31, 23, 59, 59, 999))).toBe('20271231T235959Z');
    expect(stamp(-1000)).toBe('19691231T235959Z');
  });

  it('escapes commas, semicolons, backslashes and line breaks', () => {
    const title = 'Feed; wash, rinse \\ repeat';
    const note = 'Line one\nLine two\r\nLine three, with 50 µL; done';
    const ics = toIcs([event('a', '2027-03-01', { title, note })], { nowMs, calendarName: 'Neurons, batch 3; A' });
    expect(ics).toContain('SUMMARY:Feed\\; wash\\, rinse \\\\ repeat\r\n');
    expect(ics).toContain('X-WR-CALNAME:Neurons\\, batch 3\\; A\r\n');
    expect(valuesOf(ics, 'DESCRIPTION')[0]).toBe('Line one\\nLine two\\nLine three\\, with 50 µL\\; done');
    expect(unescapeText(valuesOf(ics, 'SUMMARY')[0])).toBe(title);
    expect(unescapeText(valuesOf(ics, 'DESCRIPTION')[0])).toBe(note.replace(/\r\n/g, '\n'));
  });

  it('cannot be broken out of with a title that looks like calendar syntax', () => {
    const ics = toIcs([event('a', '2027-03-01', { title: 'x\r\nEND:VEVENT\r\nBEGIN:VEVENT\u0007', note: '\u0000tab\there' })], { nowMs });
    expect(valuesOf(ics, 'BEGIN')).toEqual(['VCALENDAR', 'VEVENT']);
    expect(valuesOf(ics, 'SUMMARY')).toEqual(['x\\nEND:VEVENT\\nBEGIN:VEVENT']);
    expect(valuesOf(ics, 'DESCRIPTION')).toEqual(['tab\there']);
  });

  it('folds long lines at 75 octets without splitting a character', () => {
    const title = 'Feed 🧠 neurons: replace 500 µL cNBM/B27 per well, 37 °C, check density 🔬 and note it — then again in 2–3 days 🧪🧪🧪';
    const note = `${'µ'.repeat(80)}\n${'🧠'.repeat(40)}\n${'a'.repeat(200)}`;
    const ics = toIcs([event('id-long', '2027-03-01', { title, note })], { nowMs, calendarName: 'Ω'.repeat(60) });
    const lines = ics.split('\r\n');
    for (const line of lines) {
      if (octets(line) > 75) throw new Error(`${octets(line)} octets: ${line}`);
      // A split inside a surrogate pair would leave a lone half, which does not survive UTF-8.
      if (new TextDecoder().decode(new TextEncoder().encode(line)) !== line) throw new Error(`broken character in: ${line}`);
    }
    expect(lines.some((line) => line.startsWith(' '))).toBe(true);
    expect(ics).not.toContain('\uFFFD');
    expect(unescapeText(valuesOf(ics, 'SUMMARY')[0])).toBe(title);
    expect(unescapeText(valuesOf(ics, 'DESCRIPTION')[0])).toBe(note);
    expect(valuesOf(ics, 'X-WR-CALNAME')[0]).toBe('Ω'.repeat(60));
  });

  it('folds exactly at the limit', () => {
    const summaryLines = (title: string) => {
      const ics = toIcs([event('a', '2027-03-01', { title })], { nowMs });
      const start = ics.indexOf('SUMMARY:');
      return ics.slice(start, ics.indexOf('\r\nEND:VEVENT')).split('\r\n');
    };
    // 'SUMMARY:' is 8 octets, so 67 more fit on the first line.
    expect(summaryLines('a'.repeat(67))).toEqual([`SUMMARY:${'a'.repeat(67)}`]);
    expect(summaryLines('a'.repeat(68))).toEqual([`SUMMARY:${'a'.repeat(67)}`, ' a']);
    // The continuation's leading space counts: 74 more octets fit after it.
    expect(summaryLines('a'.repeat(67 + 74 + 1))).toEqual([`SUMMARY:${'a'.repeat(67)}`, ` ${'a'.repeat(74)}`, ' a']);
    // Two-octet characters: 33 fit (74 octets); the 34th would straddle the limit.
    expect(summaryLines('µ'.repeat(40))).toEqual([`SUMMARY:${'µ'.repeat(33)}`, ` ${'µ'.repeat(7)}`]);
    // Four-octet emoji: 16 fit (72 octets).
    expect(summaryLines('🧠'.repeat(20))).toEqual([`SUMMARY:${'🧠'.repeat(16)}`, ` ${'🧠'.repeat(4)}`]);
    // Three-octet characters after an odd prefix.
    expect(summaryLines(`ab${'—'.repeat(30)}`)).toEqual([`SUMMARY:ab${'—'.repeat(21)}`, ` ${'—'.repeat(9)}`]);
  });

  it('derives a stable, distinct UID from each event id', () => {
    const list = [event('abc-123', '2027-03-01'), event('a b', '2027-03-01'), event('a_b', '2027-03-01'), event('a_20_b', '2027-03-01'), event('é;x,\n', '2027-03-01')];
    const first = valuesOf(toIcs(list, { nowMs }), 'UID');
    const later = valuesOf(toIcs(list, { nowMs: nowMs + 86_400_000 * 30 }), 'UID');
    expect(first).toEqual(later);
    expect(first[0]).toBe('abc-123@lab-protocols');
    expect(new Set(first).size).toBe(list.length);
    for (const uid of first) expect(uid).toMatch(/^[A-Za-z0-9._-]+@lab-protocols$/);
  });

  it('writes one VEVENT per event and leaves out the note when there is none', () => {
    const events = applyTemplate(NEURON_CULTURE_PLAN, '2027-03-10', () => undefined, counter());
    const ics = toIcs(events, { nowMs });
    expect(valuesOf(ics, 'BEGIN').filter((v) => v === 'VEVENT')).toHaveLength(11);
    expect(valuesOf(ics, 'END').filter((v) => v === 'VEVENT')).toHaveLength(11);
    expect(valuesOf(ics, 'SUMMARY')).toHaveLength(11);
    expect(valuesOf(ics, 'DESCRIPTION')).toEqual(['Needs 10-14 days before plating', ...Array<string>(6).fill('Every 2-3 days')]);
    expect(valuesOf(ics, 'DTSTART;VALUE=DATE')[0]).toBe('20270224');
  });

  it('skips an event whose date is not a date', () => {
    const ics = toIcs([event('bad', '2027-02-30'), event('good', '2027-03-01')], { nowMs });
    expect(valuesOf(ics, 'UID')).toEqual(['good@lab-protocols']);
  });
});

describe('agendaText', () => {
  it('groups by day with ticks, times and notes', () => {
    const events = [
      event('1', '2027-03-02', { title: 'Day 1 feed: add 0.5 mL cNBM/B27 per well' }),
      event('2', '2027-03-01', { title: 'Check incubator' }),
      event('3', '2027-03-01', { title: 'Isolate and plate neurons', time: '09:30', note: 'Bring ice\n\n  Label plates  ' }),
      event('4', '2027-02-28', { title: 'Clean and coat glass (PDL overnight)', done: true }),
      event('5', '2027-03-04', { title: 'Feed: replace 0.5 mL per well', note: 'Every 2-3 days' }),
      event('6', '2027-02-15', { title: 'Start conditioned medium (if not in stock)', done: true, time: '14:00' }),
    ];
    expect(agendaText(events, '2027-03-01')).toBe([
      'Mon 15 Feb 2027',
      '[x] 14:00 Start conditioned medium (if not in stock)',
      '',
      'Sun 28 Feb 2027 · Yesterday',
      '[x] Clean and coat glass (PDL overnight)',
      '',
      'Mon 1 Mar 2027 · Today',
      '[ ] 09:30 Isolate and plate neurons',
      '    Bring ice',
      '    Label plates',
      '[ ] Check incubator',
      '',
      'Tue 2 Mar 2027 · Tomorrow',
      '[ ] Day 1 feed: add 0.5 mL cNBM/B27 per well',
      '',
      'Thu 4 Mar 2027',
      '[ ] Feed: replace 0.5 mL per well',
      '    Every 2-3 days',
    ].join('\n'));
  });

  it('is empty without events', () => {
    expect(agendaText([], '2027-03-01')).toBe('');
  });

  it('writes the year on every heading', () => {
    const text = agendaText([event('a', '2027-12-31'), event('b', '2028-01-01', { done: true })], '2027-06-01');
    expect(text).toBe('Fri 31 Dec 2027\n[ ] a\n\nSat 1 Jan 2028\n[x] b');
  });

  it('keeps an event with an unreadable date under that text', () => {
    expect(agendaText([event('a', 'someday')], '2027-03-01')).toBe('someday\n[ ] a');
  });
});

describe('time zones and daylight saving', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('never asks the platform for the date', () => {
    expect(source.length).toBeGreaterThan(1000);
    expect(source).not.toMatch(/\bDate\b/);
    expect(source).not.toMatch(/\bIntl\b|toLocale|performance\./);
  });

  it('gives the same answers in every zone, across the clock changes', () => {
    const run = () => JSON.stringify([
      // US and EU spring and autumn changes, and Samoa's skipped day (2011-12-30).
      addDays('2027-03-13', 1), addDays('2027-03-14', 1), addDays('2027-03-27', 1), addDays('2027-03-28', 1),
      addDays('2027-10-30', 1), addDays('2027-10-31', 1), addDays('2027-11-06', 1), addDays('2027-11-07', 1),
      addDays('2011-12-29', 1), addDays('2011-12-30', 1),
      diffDays('2027-03-01', '2027-04-01'), diffDays('2027-10-01', '2027-11-30'), diffDays('2011-12-01', '2012-01-01'),
      weekdayOf('2027-03-28'), weekdayOf('2027-10-31'), weekdayOf('2011-12-30'),
      dateOf(Date.UTC(2027, 2, 28, 0, 30), 60), dateOf(Date.UTC(2027, 2, 28, 1, 30), 120),
      formatDay('2027-03-29', '2027-03-28'), formatDay('2027-10-31', '2027-03-28'),
      monthGrid(2027, 3, 1), monthGrid(2027, 10, 0),
      applyTemplate(NEURON_CULTURE_PLAN, '2027-03-28', () => undefined, counter()).map((e) => e.date),
      toIcs([event('a', '2027-03-28', { time: '02:30' }), event('b', '2027-10-31')], { nowMs: Date.UTC(2027, 2, 28, 1, 0) }),
      agendaText([event('a', '2027-03-28'), event('b', '2027-03-29')], '2027-03-28'),
    ]);

    vi.stubEnv('TZ', 'UTC');
    const reference = run();
    const seenOffsets = new Set<number>();
    for (const zone of ['America/New_York', 'Europe/Berlin', 'Pacific/Apia', 'Pacific/Kiritimati', 'Australia/Lord_Howe', 'Asia/Kolkata']) {
      vi.stubEnv('TZ', zone);
      seenOffsets.add(new Date(Date.UTC(2027, 0, 15)).getTimezoneOffset());
      expect(run()).toBe(reference);
    }
    // Guard against the check passing only because the zone switch did nothing.
    expect(seenOffsets.size).toBeGreaterThan(3);

    expect(JSON.parse(reference).slice(0, 16)).toEqual([
      '2027-03-14', '2027-03-15', '2027-03-28', '2027-03-29',
      '2027-10-31', '2027-11-01', '2027-11-07', '2027-11-08',
      '2011-12-30', '2011-12-31',
      31, 60, 31,
      0, 0, 5,
    ]);
  });
});
