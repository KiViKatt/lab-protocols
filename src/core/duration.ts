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

/**
 * Parses the inside of a timer tag: "10m", "5m x3", "3x5m", "3 × 5 min".
 * Returns null for an explicit "no timer" tag, undefined if it is not a timer tag at all.
 */
export function parseTimerTag(inner: string): StepTimer | null | undefined {
  const text = inner.trim().toLowerCase();
  if (text === '-' || text === 'no timer' || text === 'notimer' || text === 'none') return null;

  let rounds = 1;
  let rest = text;
  const before = /^(\d+)\s*[x×]\s*(.+)$/.exec(text);
  const after = /^(.+?)\s*[x×]\s*(\d+)$/.exec(text);
  if (before && parseDuration(before[2]) !== undefined) {
    rounds = Number(before[1]);
    rest = before[2];
  } else if (after) {
    rounds = Number(after[2]);
    rest = after[1];
  }
  const seconds = parseDuration(rest);
  if (seconds === undefined || rounds < 1) return undefined;
  return { seconds, rounds: Math.min(rounds, 99) };
}

/**
 * Finds the first duration written in ordinary step text, e.g. "for 10 min",
 * "3 × 5 min", "10–15 min" (lower bound). Used when a step has no explicit [tag].
 */
export function detectTimer(text: string): StepTimer | undefined {
  const num = '(\\d+(?:\\.\\d+)?)';
  const re = new RegExp(
    `(?:(\\d+)\\s*[x×]\\s*)?${num}(?:\\s*(?:-|–|—|to)\\s*\\d+(?:\\.\\d+)?)?\\s*(${TEXT_UNITS})(?![A-Za-z])`,
  );
  const match = re.exec(text);
  if (!match) return undefined;
  // "h" and "s" must be lowercase so "5 S" / "2 H" style abbreviations are not misread.
  const unit = match[3];
  const seconds = Math.round(Number(match[2]) * UNIT_SECONDS[unit.toLowerCase()]);
  if (!(seconds > 0)) return undefined;
  const rounds = match[1] ? Math.min(Math.max(Number(match[1]), 1), 99) : 1;
  return { seconds, rounds };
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
  const base = formatDuration(timer.seconds);
  return timer.rounds > 1 ? `${timer.rounds} × ${base}` : base;
}

/** Compact tag form used when writing a timer back into protocol text: "10m", "1h30m", "5m x3". */
export function timerTag(timer: StepTimer): string {
  const s = timer.seconds;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const body = `${h ? `${h}h` : ''}${m ? `${m}m` : ''}${sec || (!h && !m) ? `${sec}s` : ''}`;
  return timer.rounds > 1 ? `[${body} x${timer.rounds}]` : `[${body}]`;
}
