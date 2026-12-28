import type { StepTimer } from './types';

const UNIT_SECONDS: Record<string, number> = {
  h: 3600, hr: 3600, hrs: 3600, hour: 3600, hours: 3600,
  m: 60, min: 60, mins: 60, minute: 60, minutes: 60,
  s: 1, sec: 1, secs: 1, second: 1, seconds: 1,
};

const TAG_UNITS = 'hours|hour|hrs|hr|h|minutes|minute|mins|min|m|seconds|second|secs|sec|s';
// Bare "m" is left out of free-text detection: "1 M NaCl" and "5 m" are not minutes.
const TEXT_UNITS = 'hours|hour|hrs|hr|h|minutes|minute|mins|min|seconds|second|secs|sec|s';

/** Parses "10m", "1h30m", "1 h 30 min", "45 s", "90 sec", "10:00", "1:30:00". Returns seconds. */
export function parseDuration(input: string): number | undefined {
  const text = input.trim().toLowerCase();
  if (!text) return undefined;

  const clock = /^(\d+):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (clock) {
    const [a, b, c] = [Number(clock[1]), Number(clock[2]), clock[3] === undefined ? undefined : Number(clock[3])];
    return c === undefined ? a * 60 + b : a * 3600 + b * 60 + c;
  }

  const part = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${TAG_UNITS})(?![a-z])`, 'g');
  let total = 0;
  let consumed = 0;
  let match: RegExpExecArray | null;
  while ((match = part.exec(text))) {
    total += Number(match[1]) * UNIT_SECONDS[match[2]];
    consumed += match[0].length;
  }
  const leftover = text.replace(part, '').replace(/[\s,]+|and/g, '');
  if (!consumed || leftover) return undefined;
  const seconds = Math.round(total);
  return seconds > 0 ? seconds : undefined;
}

const RANGE_SEP = '(?:-|–|—|to)';

/** "2-3m", "2–3 min", "2m-3m" -> lower and upper bound in seconds. */
function parseRange(text: string): { seconds: number; maxSeconds: number } | undefined {
  const shared = new RegExp(`^(\\d+(?:\\.\\d+)?)\\s*${RANGE_SEP}\\s*(\\d+(?:\\.\\d+)?)\\s*([a-z]+)$`).exec(text);
  let low: number | undefined;
  let high: number | undefined;
  if (shared) {
    low = parseDuration(`${shared[1]}${shared[3]}`);
    high = parseDuration(`${shared[2]}${shared[3]}`);
  } else {
    const split = new RegExp(`^(.+?[a-z])\\s*${RANGE_SEP}\\s*(\\d.+)$`).exec(text);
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

/** Parses a tally tag: "x5", "5x", "×5" -> 5. */
export function parseCountTag(inner: string): number | undefined {
  const text = inner.trim().toLowerCase();
  const match = /^[x×]\s*(\d+)$/.exec(text) ?? /^(\d+)\s*[x×]$/.exec(text);
  if (!match) return undefined;
  const count = Number(match[1]);
  return count >= 2 && count <= 99 ? count : undefined;
}

/**
 * Finds the first duration written in ordinary step text, e.g. "for 10 min",
 * "3 × 5 min", "2–3 min" (a range). Used when a step has no explicit [tag].
 */
export function detectTimer(text: string): StepTimer | undefined {
  const num = '(\\d+(?:\\.\\d+)?)';
  // Units are matched in lowercase only, so "1 M NaCl", "5 S" or a heading in capitals is never a timer.
  const re = new RegExp(
    `(?:(\\d+)\\s*[x×]\\s*)?${num}(?:\\s*${RANGE_SEP}\\s*${num})?\\s*(${TEXT_UNITS})(?![A-Za-z])`,
  );
  const match = re.exec(text);
  if (!match) return undefined;
  const unit = UNIT_SECONDS[match[4]];
  const seconds = Math.round(Number(match[2]) * unit);
  if (!(seconds > 0)) return undefined;
  const rounds = match[1] ? Math.min(Math.max(Number(match[1]), 1), 99) : 1;
  const timer: StepTimer = { seconds, rounds };
  if (match[3] !== undefined) {
    const maxSeconds = Math.round(Number(match[3]) * unit);
    if (maxSeconds > seconds) timer.maxSeconds = maxSeconds;
  }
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
