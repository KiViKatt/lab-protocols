import { describe, expect, it } from 'vitest';
import {
  detectTimer, formatClock, formatDuration, formatTimer, parseCountTag, parseDuration, parseTimerTag, timerTag,
} from '../src/core/duration';

describe('parseDuration', () => {
  it.each([
    ['10m', 600], ['10 min', 600], ['1h30m', 5400], ['1 h 30 min', 5400], ['45s', 45],
    ['90 sec', 90], ['2 hours', 7200], ['1.5h', 5400], ['10:00', 600], ['1:30:00', 5400],
  ])('%s -> %i s', (input, seconds) => expect(parseDuration(input)).toBe(seconds));

  it.each(['', 'optional', '10', 'ten min', '10 mL'])('rejects %j', (input) => {
    expect(parseDuration(input)).toBeUndefined();
  });
});

describe('parseTimerTag', () => {
  it('reads rounds on either side', () => {
    expect(parseTimerTag('5m x3')).toEqual({ seconds: 300, rounds: 3 });
    expect(parseTimerTag('3x5m')).toEqual({ seconds: 300, rounds: 3 });
    expect(parseTimerTag('3 × 10 min')).toEqual({ seconds: 600, rounds: 3 });
  });
  it('reads ranges', () => {
    expect(parseTimerTag('2-3m')).toEqual({ seconds: 120, rounds: 1, maxSeconds: 180 });
    expect(parseTimerTag('2–3 min')).toEqual({ seconds: 120, rounds: 1, maxSeconds: 180 });
    expect(parseTimerTag('90s-2m')).toEqual({ seconds: 90, rounds: 1, maxSeconds: 120 });
    expect(parseTimerTag('2-3m x2')).toEqual({ seconds: 120, rounds: 2, maxSeconds: 180 });
    expect(parseTimerTag('3-2m')).toBeUndefined();
  });
  it('reads tally tags separately from timers', () => {
    expect(parseCountTag('x5')).toBe(5);
    expect(parseCountTag('5x')).toBe(5);
    expect(parseCountTag('×12')).toBe(12);
    expect(parseCountTag('5m x3')).toBeUndefined();
    expect(parseCountTag('x1')).toBeUndefined();
    expect(parseTimerTag('x5')).toBeUndefined();
  });
  it('distinguishes "no timer" from "not a timer tag"', () => {
    expect(parseTimerTag('-')).toBeNull();
    expect(parseTimerTag('no timer')).toBeNull();
    expect(parseTimerTag('optional')).toBeUndefined();
  });
});

describe('detectTimer', () => {
  it.each([
    ['Incubate for 10 min at RT', 600, 1],
    ['Wash 3 × 5 min in PBS', 300, 3],
    ['Wash 3 x 10 min in PBS-T', 600, 3],
    ['Block for 1 h at RT', 3600, 1],
    ['Spin at 300 g for 5 min', 300, 1],
    ['Heat at 95 °C for 30 min', 1800, 1],
    ['Expose for 30 s', 30, 1],
  ])('%s', (text, seconds, rounds) => expect(detectTimer(text)).toEqual({ seconds, rounds }));

  it('reads a range as lower and upper bound', () => {
    expect(detectTimer('Recover for 10–15 min')).toEqual({ seconds: 600, rounds: 1, maxSeconds: 900 });
    expect(detectTimer('Let settle for 2-3 min.')).toEqual({ seconds: 120, rounds: 1, maxSeconds: 180 });
    expect(detectTimer('Set a timer for 1 hour.')).toEqual({ seconds: 3600, rounds: 1 });
  });

  it.each([
    'AFTER 30 MIN DIGEST',
    'Store at -20 °C up to 3 months.',
    'Schedule the next exchange in 2-3 days.',
    'Cut into 0.5-1 mm pieces.',
    'Add 50 µL of 5 mM APV.',
    'Add 1 M NaCl',
    'Add 75 µL lysis buffer',
    'Cut 4 slices from 2 hemispheres',
    'Collect 10 sections per well',
    'Incubate overnight at 4 °C',
    'Perfuse at 2 mL/min',
  ])('finds no timer in %j', (text) => expect(detectTimer(text)).toBeUndefined());
});

describe('formatting', () => {
  it('formats countdowns', () => {
    expect(formatClock(600)).toBe('10:00');
    expect(formatClock(59.2)).toBe('1:00');
    expect(formatClock(5400)).toBe('1:30:00');
    expect(formatClock(-3)).toBe('0:00');
  });
  it('formats durations', () => {
    expect(formatDuration(45)).toBe('45 s');
    expect(formatDuration(600)).toBe('10 min');
    expect(formatDuration(5400)).toBe('1 h 30 min');
    expect(formatDuration(0)).toBe('0 s');
  });
  it('round-trips tags', () => {
    const timers = [
      { seconds: 600, rounds: 1 }, { seconds: 5400, rounds: 1 }, { seconds: 300, rounds: 3 }, { seconds: 45, rounds: 1 },
      { seconds: 120, rounds: 1, maxSeconds: 180 }, { seconds: 90, rounds: 2, maxSeconds: 150 },
    ];
    for (const timer of timers) expect(parseTimerTag(timerTag(timer).slice(1, -1))).toEqual(timer);
  });
  it('names timers', () => {
    expect(formatTimer({ seconds: 120, rounds: 1, maxSeconds: 180 })).toBe('2–3 min');
    expect(formatTimer({ seconds: 300, rounds: 3 })).toBe('3 × 5 min');
    expect(formatTimer({ seconds: 45, rounds: 1, maxSeconds: 90 })).toBe('45 s–1 min 30 s');
  });
});
