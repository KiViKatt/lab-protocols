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

  it('reads a decimal comma and a leading dot as half an hour, not five hours', () => {
    expect(parseDuration('0,5h')).toBe(1800);
    expect(parseDuration('1,5 h')).toBe(5400);
    expect(parseDuration('.5h')).toBe(1800);
  });
  it('keeps a comma between parts a separator', () => {
    expect(parseDuration('1h, 30m')).toBe(5400);
    expect(parseDuration('1h,30m')).toBe(5400);
  });
  it('refuses a number that could be a thousand or a decimal', () => {
    expect(parseDuration('1,500s')).toBeUndefined();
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
    expect(parseCountTag('X5')).toBe(5);
    expect(parseCountTag('×12')).toBe(12);
    expect(parseCountTag('5m x3')).toBeUndefined();
    expect(parseCountTag('x1')).toBeUndefined();
    expect(parseTimerTag('x5')).toBeUndefined();
  });
  it('does not read a concentration ("10X", "5x") as a tally', () => {
    expect(parseCountTag('10X')).toBeUndefined();
    expect(parseCountTag('5x')).toBeUndefined();
    expect(parseCountTag('10 x')).toBeUndefined();
    expect(parseTimerTag('10X')).toBeUndefined();
  });
  it('does not read an isotope or a molarity as a timer tag', () => {
    expect(parseTimerTag('3H')).toBeUndefined();
    expect(parseTimerTag('35S')).toBeUndefined();
    expect(parseTimerTag('1 M')).toBeUndefined();
    expect(parseTimerTag('2 H')).toBeUndefined();
    expect(parseTimerTag('5M x3')).toBeUndefined();
  });
  it('still reads whole unit words in capitals, and capital X for rounds', () => {
    expect(parseTimerTag('30 MIN')).toEqual({ seconds: 1800, rounds: 1 });
    expect(parseTimerTag('30 Min')).toEqual({ seconds: 1800, rounds: 1 });
    expect(parseTimerTag('5m X3')).toEqual({ seconds: 300, rounds: 3 });
  });
  it('reads ranges written with a minus sign, a non-breaking hyphen or a tilde', () => {
    const range = { seconds: 120, rounds: 1, maxSeconds: 180 };
    expect(parseTimerTag('2\u22123m')).toEqual(range);
    expect(parseTimerTag('2\u20113m')).toEqual(range);
    expect(parseTimerTag('2~3m')).toEqual(range);
    expect(parseTimerTag('30 min to 1 h')).toEqual({ seconds: 1800, rounds: 1, maxSeconds: 3600 });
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
    ['Incubate for 1 h 30 min', 5400],
    ['1 hr 15 min', 4500],
    ['Spin 2 min 30 s', 150],
    ['Incubate 1h30', 5400],
    ['Incubate 1h30m', 5400],
    ['Incubate 1 h and 30 min', 5400],
    ['Run 1 h 30 min 20 s', 5420],
  ])('adds up a compound duration: %s', (text, seconds) => {
    expect(detectTimer(text)).toEqual({ seconds, rounds: 1 });
  });

  it.each([
    ['Block 1 h, wash 30 min', 3600],
    ['Wash 5 min and 10 min', 300],
    ['Incubate 30 min 2 h later', 1800],
    ['Block 1 h in 5 mM glycine', 3600],
  ])('does not add up two separate durations: %s', (text, seconds) => {
    expect(detectTimer(text)).toEqual({ seconds, rounds: 1 });
  });

  it.each([
    ['Incubate .5 h', 1800],
    ['Incubate 0,5 h', 1800],
    ['Incubate 1,5 h', 5400],
    ['Incubate 0.5 h', 1800],
  ])('reads a decimal comma or leading dot: %s', (text, seconds) => {
    expect(detectTimer(text)).toEqual({ seconds, rounds: 1 });
  });

  it('refuses "1,500 s" rather than choosing between 1.5 s and 25 min', () => {
    expect(detectTimer('Wait 1,500 s')).toBeUndefined();
    expect(detectTimer('Spin at 1,000 rpm for 5 min')).toEqual({ seconds: 300, rounds: 1 });
  });

  it('reads rounds written with a capital X', () => {
    expect(detectTimer('Wash 3 X 5 min')).toEqual({ seconds: 300, rounds: 3 });
    expect(detectTimer('3X 5 min')).toEqual({ seconds: 300, rounds: 3 });
    expect(detectTimer('Add 10X buffer for 5 min')).toEqual({ seconds: 300, rounds: 1 });
  });

  it.each([
    ['minus sign', 'Let settle 2\u22123 min'],
    ['non-breaking hyphen', 'Let settle 2\u20113 min'],
    ['tilde', 'Let settle 2~3 min'],
  ])('reads a range written with a %s', (_name, text) => {
    expect(detectTimer(text)).toEqual({ seconds: 120, rounds: 1, maxSeconds: 180 });
  });

  it('reads a range whose ends have different units', () => {
    expect(detectTimer('Incubate 30 min to 1 h')).toEqual({ seconds: 1800, rounds: 1, maxSeconds: 3600 });
    expect(detectTimer('Expose 45 s \u2013 1 min 30 s')).toEqual({ seconds: 45, rounds: 1, maxSeconds: 90 });
    expect(detectTimer('Incubate 1 h 30 min to 2 h')).toEqual({ seconds: 5400, rounds: 1, maxSeconds: 7200 });
  });
  it('does not turn "to" or a dash into a range without a longer time after it', () => {
    expect(detectTimer('Spin 5 min to pellet')).toEqual({ seconds: 300, rounds: 1 });
    expect(detectTimer('Hold 5 min - 10 s spin')).toEqual({ seconds: 300, rounds: 1 });
  });

  it.each([
    ['Incubate at 37 ~1 h', 3600],
    ['Spin at 300 ~5 min', 300],
    ['Warm to 37 ~15 min', 900],
    ['Dilute 1:10 ~5 min before use', 300],
    ['Cool to 4 ~10 min', 600],
    ['Spin 5 ~ 10 min', 600],
    ['wash 3 times, ~5 min each', 300],
    ['incubate ~30 min', 1800],
    ['Leave 5~ 10 min', 600],
  ])('reads "~" as "about" unless it stands tight between two numbers: %s', (text, seconds) => {
    expect(detectTimer(text)).toEqual({ seconds, rounds: 1 });
  });
  it('still reads "~" tight between two numbers as a range', () => {
    expect(detectTimer('Let settle 2~3 min')).toEqual({ seconds: 120, rounds: 1, maxSeconds: 180 });
    expect(detectTimer('Incubate 30 min~1 h')).toEqual({ seconds: 1800, rounds: 1, maxSeconds: 3600 });
    expect(detectTimer('Incubate 30 min ~1 h later')).toEqual({ seconds: 1800, rounds: 1 });
  });

  it.each([
    ['Incubate at 37 - 30 min', 1800],
    ['Dilute 1:10-5 min before use', 300],
    ['Spin at 300\u20135 min', 300],
    ['Incubate at 37~1 h', 3600],
    ['Warm to 37 to 15 min', 900],
    ['Incubate at 37 - 1 h 30 min', 5400],
    ['Add 3 x 10 - 5 min later', 300],
  ])('takes the second number alone when a range would run downwards: %s', (text, seconds) => {
    expect(detectTimer(text)).toEqual({ seconds, rounds: 1 });
  });
  it('keeps the upper end of a two-unit range after a number that is no part of it', () => {
    expect(detectTimer('Incubate at 37 - 30 min to 1 h')).toEqual({ seconds: 1800, rounds: 1, maxSeconds: 3600 });
  });

  it.each([
    ['Incubate at RT,10 min', 600],
    ['Mix.5 min', 300],
    ['Fix in PFA.Wash 3 x 5 min', 300],
  ])('reads a duration typed straight after a comma or full stop that follows a word: %s', (text, seconds) => {
    expect(detectTimer(text)?.seconds).toBe(seconds);
  });
  it.each([
    'Use the v1.5 h settings',
    'Read at 0,5,10 min',
    'Firmware 2.1.5 h',
  ])('still refuses a number after a comma or full stop that follows a digit: %j', (text) => {
    expect(detectTimer(text)).toBeUndefined();
  });

  it('does not take the number after spaced hours for minutes: "Incubate 1 h37 \u00b0C" is 1 h', () => {
    expect(detectTimer('Incubate 1 h37 \u00b0C')).toEqual({ seconds: 3600, rounds: 1 });
    expect(detectTimer('Incubate 1h37 \u00b0C')).toEqual({ seconds: 5820, rounds: 1 });
    expect(detectTimer('Incubate 30 min to 1h30')).toEqual({ seconds: 1800, rounds: 1, maxSeconds: 5400 });
  });

  it.each([
    'Dissect E18 h embryos',
    'Use E17-18 h embryos',
    'Use the v1.5 h settings',
  ])('does not start a duration inside a label: %j', (text) => expect(detectTimer(text)).toBeUndefined());

  it('still finds the duration after a label', () => {
    expect(detectTimer('Move to T2 - 2 min')).toEqual({ seconds: 120, rounds: 1 });
    expect(detectTimer('Tube T2 5 min')).toEqual({ seconds: 300, rounds: 1 });
    expect(detectTimer('About ~5 min')).toEqual({ seconds: 300, rounds: 1 });
  });

  it.each([
    ['Incubate 30 Min', 1800],
    ['Leave 2 Hours at RT', 7200],
    ['Spin 30 Sec', 30],
  ])('reads a capitalised unit word: %s', (text, seconds) => {
    expect(detectTimer(text)).toEqual({ seconds, rounds: 1 });
  });
  it('does not read an ordinal as seconds', () => {
    expect(detectTimer('2 Second wash for 5 min')).toEqual({ seconds: 300, rounds: 1 });
  });

  it('reads the timings of the neuron cards as before', () => {
    expect(detectTimer('Incubate at 37 °C for 30 min.')).toEqual({ seconds: 1800, rounds: 1 });
    expect(detectTimer('Let settle for 2-3 min.')).toEqual({ seconds: 120, rounds: 1, maxSeconds: 180 });
    expect(detectTimer('Set a timer for 1 hour.')).toEqual({ seconds: 3600, rounds: 1 });
    expect(detectTimer('JoVE used 1500 rpm for 30 sec.')).toEqual({ seconds: 30, rounds: 1 });
  });

  it.each([
    'AFTER 30 MIN DIGEST',
    'Label with 3 H',
    'Load 5 S ribosomal RNA',
    'Add 5 M urea',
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
