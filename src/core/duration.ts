import type { StepTimer } from './types';

const UNIT_SECONDS: Record<string, number> = {
  h: 3600, hr: 3600, hrs: 3600, hour: 3600, hours: 3600,
  m: 60, min: 60, mins: 60, minute: 60, minutes: 60,
  s: 1, sec: 1, secs: 1, second: 1, seconds: 1,
};

const TAG_UNITS = 'hours|hour|hrs|hr|h|minutes|minute|mins|min|m|seconds|second|secs|sec|s';
// Bare "m" is left out of free-text detection: "1 M NaCl" and "5 m" are not minutes.
const TEXT_UNITS = 'hours|hour|hrs|hr|h|minutes|minute|mins|min|seconds|second|secs|sec|s';
// Sentence-case words are accepted in free text too ("30 Min"), because a step that silently
// gets no timer is a bench risk. Whole words only: a bare capital M, H or S is molar, tritium
// or sulfur-35. "Second" is left out: after a step number it is an ordinal ("2 Second wash").
const TEXT_UNITS_CAPITALISED = 'Hours|Hour|Hrs|Hr|Minutes|Minute|Mins|Min|Seconds|Secs|Sec';

/** A number as it gets typed: "5", "1.5", "1,5" (decimal comma), ".5". */
const NUM = '(?:\\d+(?:[.,]\\d+)?|[.,]\\d+)';

/**
 * The value of a NUM. A comma is read as a decimal comma, except that "1,500" is not read at
 * all: it could be fifteen hundred or one and a half, and guessing wrong is a factor of 1000.
 */
function readNumber(text: string): number | undefined {
  if (/^\d+,\d{3}$/.test(text)) return undefined;
  const value = Number(text.replace(',', '.'));
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Parses "10m", "1h30m", "1 h 30 min", "45 s", "90 sec", "1,5 h", ".5h", "10:00", "1:30:00".
 * Returns seconds. Case is ignored here; parseTimerTag decides which capitals a tag may use.
 */
export function parseDuration(input: string): number | undefined {
  // ".5h" is written out as "0.5h" first, so that the comma in "1h,30m" stays a separator.
  const text = input.trim().toLowerCase().replace(/(^|\s)\.(?=\d)/g, '$10.');
  if (!text) return undefined;

  const clock = /^(\d+):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (clock) {
    const [a, b, c] = [Number(clock[1]), Number(clock[2]), clock[3] === undefined ? undefined : Number(clock[3])];
    return c === undefined ? a * 60 + b : a * 3600 + b * 60 + c;
  }

  const part = new RegExp(`(\\d+(?:[.,]\\d+)?)\\s*(${TAG_UNITS})(?![a-z])`, 'g');
  let total = 0;
  let consumed = 0;
  let match: RegExpExecArray | null;
  while ((match = part.exec(text))) {
    const value = readNumber(match[1]);
    if (value === undefined) return undefined;
    total += value * UNIT_SECONDS[match[2]];
    consumed += match[0].length;
  }
  const leftover = text.replace(part, '').replace(/[\s,]+|and/g, '');
  if (!consumed || leftover) return undefined;
  const seconds = Math.round(total);
  return seconds > 0 ? seconds : undefined;
}

// Besides the hyphen and the dashes: the minus sign (U+2212) and the non-breaking hyphen
// (U+2011) that Word and PDF pastes carry.
const DASHES = '-|\u2013|\u2014|\u2212|\u2011';
// Inside a tag everything is the duration, so "~" joins the two ends however it is spaced.
const RANGE_SEP = `(?:${DASHES}|~|to)`;
// In free text "~" also means "about": "Incubate at 37 ~1 h" is one hour, not 37 hours. It
// joins a range only when it stands tight between the two numbers ("2~3 min").
const TEXT_RANGE_SEP = `(?:\\s*(?:${DASHES}|to)\\s*|~)`;

/** "2-3m", "2–3 min", "2m-3m", "30 min to 1 h" -> lower and upper bound in seconds. */
function parseRange(text: string): { seconds: number; maxSeconds: number } | undefined {
  const shared = new RegExp(`^(${NUM})\\s*${RANGE_SEP}\\s*(${NUM})\\s*([a-z]+)$`).exec(text);
  let low: number | undefined;
  let high: number | undefined;
  if (shared) {
    low = parseDuration(`${shared[1]}${shared[3]}`);
    high = parseDuration(`${shared[2]}${shared[3]}`);
  } else {
    const split = new RegExp(`^(.+?[a-z])\\s*${RANGE_SEP}\\s*([.,]?\\d.+)$`).exec(text);
    if (split) {
      low = parseDuration(split[1]);
      high = parseDuration(split[2]);
    }
  }
  if (low === undefined || high === undefined || high <= low) return undefined;
  return { seconds: low, maxSeconds: high };
}

/**
 * Parses the inside of a timer tag: "10m", "5m x3", "3x5m", "3 × 5 min", "2-3m" (range).
 * Returns null for an explicit "no timer" tag, undefined if it is not a timer tag at all.
 */
export function parseTimerTag(inner: string): StepTimer | null | undefined {
  // The one-letter units count in lowercase only: "[3H]" is tritium, "[35S]" sulfur-35 and
  // "[1 M]" one molar. Whole words keep working in any case ("[30 MIN]" on a card title).
  if (/\d\s*[HMS](?![A-Za-z])/.test(inner)) return undefined;
  const text = inner.trim().toLowerCase();
  if (text === '-' || text === 'no timer' || text === 'notimer' || text === 'none') return null;

  let rounds = 1;
  let rest = text;
  const before = /^(\d+)\s*[x×]\s*(.+)$/.exec(text);
  const after = /^(.+?)\s*[x×]\s*(\d+)$/.exec(text);
  if (before && (parseDuration(before[2]) !== undefined || parseRange(before[2]))) {
    rounds = Number(before[1]);
    rest = before[2];
  } else if (after) {
    rounds = Number(after[2]);
    rest = after[1];
  }
  if (rounds < 1) return undefined;
  rounds = Math.min(rounds, 99);
  const range = parseRange(rest);
  if (range) return { ...range, rounds };
  const seconds = parseDuration(rest);
  if (seconds === undefined) return undefined;
  return { seconds, rounds };
}

/**
 * Parses a tally tag: "x5", "×5" -> 5. The number comes last: "10x" and "10X" are how a
 * ten-fold concentrate is written ("[10X] buffer"), so they are never a tally.
 */
export function parseCountTag(inner: string): number | undefined {
  const match = /^[x×]\s*(\d+)$/.exec(inner.trim().toLowerCase());
  if (!match) return undefined;
  const count = Number(match[1]);
  return count >= 2 && count <= 99 ? count : undefined;
}

const TEXT_UNIT = `(${TEXT_UNITS}|${TEXT_UNITS_CAPITALISED})(?![A-Za-z])`;
// Units are matched in lowercase (or as a capitalised word), so "1 M NaCl", "5 S" or a
// heading in capitals is never a timer. Groups: rounds, number, upper number of a range, unit.
const TIMER_START = new RegExp(`(?:(\\d+)\\s*[xX×]\\s*)?(${NUM})(?:${TEXT_RANGE_SEP}(${NUM}))?\\s*${TEXT_UNIT}`, 'g');
const SMALLER_PART = new RegExp(`^\\s*(?:and\\s+)?(\\d+)\\s*${TEXT_UNIT}`);
// After hours a bare "m" can only be minutes ("1h30m"); anywhere else it is not a time unit.
const MINUTES_PART = /^\s*(?:and\s+)?(\d+)\s*m(?![A-Za-z])/;
// "1h30": minutes written straight after the hours.
const GLUED_MINUTES = /^(\d{1,2})(?![\dA-Za-z:]|[.,]\d)/;
const RANGE_END = new RegExp(`^${TEXT_RANGE_SEP}(${NUM})\\s*${TEXT_UNIT}`);
// A number that continues a word, a number or a label is not the start of a duration:
// "E18 h embryos", "v1.5 h", and the "18" in "E17-18 h". Checked by hand on the text before
// the match, because a regex lookbehind is a syntax error in WebViews older than iOS 16.4.
// A full stop or comma glues only when a digit stands before it ("v1.5 h", "0,5,10 min"):
// after a word it is punctuation typed without its space, and "RT,10 min" is a 10 min timer.
const GLUED_TO = /(?:[\p{L}\d]|\d[.,])$/u;
const GLUED_RANGE = new RegExp(`\\d(?:${DASHES}|~)$`);
/** Whether a matched number-and-unit has the unit straight after the number: "1h", not "1 h". */
const UNIT_IS_TIGHT = /\d[A-Za-z]+$/;

/**
 * The parts of a duration that follow its first unit, each in a smaller unit than the one
 * before: " 30 min" after "1 h", " 30 s" after "2 min", "30" after "1h". Bare minutes count
 * only when the hours were written tight too: "1h30" is 1 h 30 min, but in "1 h37 °C" the 37
 * belongs to what comes next.
 */
function readSmallerParts(rest: string, unit: number, tight: boolean): { seconds: number; length: number } {
  let seconds = 0;
  let length = 0;
  let current = unit;
  for (;;) {
    const tail = rest.slice(length);
    const part = SMALLER_PART.exec(tail);
    const partUnit = part ? UNIT_SECONDS[part[2].toLowerCase()] : undefined;
    if (part && partUnit !== undefined && partUnit < current) {
      seconds += Number(part[1]) * partUnit;
      length += part[0].length;
      current = partUnit;
      continue;
    }
    // `current` is still the hours only straight after them, so `tight` describes those hours.
    const minutes = current === 3600 ? MINUTES_PART.exec(tail) ?? (tight ? GLUED_MINUTES.exec(tail) : null) : null;
    if (!minutes) break;
    seconds += Number(minutes[1]) * 60;
    length += minutes[0].length;
    current = 60;
  }
  return { seconds, length };
}

/** The first number-and-unit in the text that does not continue a word, a number or a label. */
function findTimerStart(text: string): RegExpExecArray | null {
  TIMER_START.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TIMER_START.exec(text))) {
    const before = text.slice(0, match.index);
    if (!GLUED_TO.test(before) && !GLUED_RANGE.test(before)) return match;
    TIMER_START.lastIndex = match.index + 1;
  }
  return null;
}

/**
 * A duration that begins with `value` of `unit` and goes on in `rest`: its smaller parts
 * ("1 h 30 min") and, when a longer time with its own unit follows a range separator, the
 * upper end of a range ("30 min to 1 h", "45 s – 1 min 30 s").
 */
function readDuration(value: number, unit: number, tight: boolean, rest: string): { seconds: number; maxSeconds?: number } {
  const parts = readSmallerParts(rest, unit, tight);
  const seconds = value * unit + parts.seconds;
  const after = rest.slice(parts.length);
  const end = RANGE_END.exec(after);
  const high = end ? readNumber(end[1]) : undefined;
  if (!end || high === undefined) return { seconds };
  const endUnit = UNIT_SECONDS[end[2].toLowerCase()];
  const endParts = readSmallerParts(after.slice(end[0].length), endUnit, UNIT_IS_TIGHT.test(end[0]));
  return { seconds, maxSeconds: high * endUnit + endParts.seconds };
}

/**
 * Finds the first duration written in ordinary step text, e.g. "for 10 min", "3 × 5 min",
 * "1 h 30 min", "2–3 min" or "30 min to 1 h" (ranges). Used when a step has no explicit [tag].
 */
export function detectTimer(text: string): StepTimer | undefined {
  const match = findTimerStart(text);
  if (!match) return undefined;

  const unit = UNIT_SECONDS[match[4].toLowerCase()];
  const first = readNumber(match[2]);
  if (first === undefined) return undefined;
  const rest = text.slice(match.index + match[0].length);
  const tight = UNIT_IS_TIGHT.test(match[0]);
  let rounds = match[1] ? Math.min(Math.max(Number(match[1]), 1), 99) : 1;
  let duration: { seconds: number; maxSeconds?: number };
  if (match[3] === undefined) {
    duration = readDuration(first, unit, tight, rest);
  } else {
    const second = readNumber(match[3]);
    if (second === undefined) return undefined;
    if (second > first) {
      duration = { seconds: first * unit, maxSeconds: second * unit };
    } else {
      // A range runs upwards. "Incubate at 37 - 30 min" and "Dilute 1:10-5 min before use" end
      // in a duration that merely follows another number, so that number (and a count in
      // front of it) is no part of the timer: 30 min and 5 min, not 37 min and 10 min.
      duration = readDuration(second, unit, tight, rest);
      rounds = 1;
    }
  }

  const seconds = Math.round(duration.seconds);
  if (!(seconds > 0)) return undefined;
  const timer: StepTimer = { seconds, rounds };
  if (duration.maxSeconds !== undefined && Math.round(duration.maxSeconds) > seconds) timer.maxSeconds = Math.round(duration.maxSeconds);
  return timer;
}

/** Countdown format: 9:05, 12:00, 1:30:00. */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

/** Human format: "45 s", "10 min", "1 h 30 min". */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const parts: string[] = [];
  if (h) parts.push(`${h} h`);
  if (m) parts.push(`${m} min`);
  if (sec || parts.length === 0) parts.push(`${sec} s`);
  return parts.join(' ');
}

export function formatTimer(timer: StepTimer): string {
  let base = formatDuration(timer.seconds);
  if (timer.maxSeconds !== undefined) {
    const wholeMinutes = timer.seconds % 60 === 0 && timer.maxSeconds % 60 === 0 && timer.maxSeconds < 3600;
    base = wholeMinutes
      ? `${timer.seconds / 60}–${timer.maxSeconds / 60} min`
      : `${base}–${formatDuration(timer.maxSeconds)}`;
  }
  return timer.rounds > 1 ? `${timer.rounds} × ${base}` : base;
}

function compact(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const sec = seconds % 60;
  return `${h ? `${h}h` : ''}${m ? `${m}m` : ''}${sec || (!h && !m) ? `${sec}s` : ''}`;
}

/** Compact tag form used when writing a timer back into protocol text: "10m", "1h30m", "5m x3", "2m-3m". */
export function timerTag(timer: StepTimer): string {
  const body = timer.maxSeconds !== undefined ? `${compact(timer.seconds)}-${compact(timer.maxSeconds)}` : compact(timer.seconds);
  return timer.rounds > 1 ? `[${body} x${timer.rounds}]` : `[${body}]`;
}
