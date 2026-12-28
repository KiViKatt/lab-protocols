import { describe, expect, it } from 'vitest';
import { detectTimer, formatClock, formatDuration, parseDuration, parseTimerTag, timerTag } from '../src/core/duration';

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
    ['Recover for 10–15 min', 600, 1],
    ['Heat at 95 °C for 30 min', 1800, 1],
    ['Expose for 30 s', 30, 1],
  ])('%s', (text, seconds, rounds) => expect(detectTimer(text)).toEqual({ seconds, rounds }));

  it.each([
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
    for (const timer of [{ seconds: 600, rounds: 1 }, { seconds: 5400, rounds: 1 }, { seconds: 300, rounds: 3 }, { seconds: 45, rounds: 1 }]) {
      expect(parseTimerTag(timerTag(timer).slice(1, -1))).toEqual(timer);
    }
  });
});
