import { detectTimer, parseCountTag, parseTimerTag } from './duration';
import type { Protocol, Step } from './types';

const MATERIAL_HEADINGS = /^(materials?|reagents?|equipment|supplies|solutions?|you(?:'ll| will)? need|what you need|buffers?)\b[^:]*:?$/i;
const STEP_MARKER = /^(?:\d+[.)]|[-*•]|\[[ xX]?\])\s+/;
/** "08.1  TITLE": a numbered card. Two spaces (or a tab) after the code keep "2.5 mL of buffer" a plain line. */
const CARD = /^(\d{1,2}\.\d{1,2})(?:\s{2,}|\t)(\S.*)$/;
/** "08 Day 0 checks": a group heading in grouped card notes, directly followed by "01  TITLE" cards. */
const GROUP = /^(\d{2}) (\S.*)$/;
const GROUP_CARD = /^(\d{2})(?:\s{2,}|\t)(\S.*)$/;
/** A fill-in blank: three or more underscores. */
export const BLANK = /_{3,}/g;

export interface ParsedProtocol {
  title: string;
  materials: string[];
  steps: Step[];
}

/**
 * Parses protocol text. Two step styles can be mixed:
 *
 * One line per step:
 *
 *   # Title
 *   Materials:
 *   - PBS
 *
 *   ## Section name
 *   1. Step text [10m]
 *      ! warning line
 *      > note line (or any indented line)
 *
 * Note cards, as written for the glasses' own notes (a code, two spaces, a title,
 * then the card's lines, then a blank line):
 *
 *   15.2  DIGEST / 30 MIN
 *   Move cortex into enzyme.
 *   Incubate at 37 C for 30 min.
 *
 * Grouped cards ("15 Digest 30 min" on one line, then "02  DIGEST / 30 MIN" cards)
 * are read the same way; the group becomes the section and the code becomes 15.2.
 *
 * Tags in square brackets, on a step or card title:
 *   [10m] [1h30m] [45s]   timer          [5m x3]   timer repeated three times
 *   [2-3m]                range timer    [x5]      tally: tap once per repetition
 *   [stop]                stop point     [-]       no timer, even if the text mentions a time
 * Without a tag, the first duration in the text ("for 10 min", "3 × 5 min", "2-3 min")
 * becomes the timer, and a step whose text starts with STOP becomes a stop point.
 * "____" marks a value to fill in before the run.
 */
export function parseProtocol(source: string): ParsedProtocol {
  const lines = source.replace(/\r\n?/g, '\n').split('\n').map((raw) => raw.replace(/\t/g, '    ').replace(/\s+$/, ''));
  let title = '';
  const materials: string[] = [];
  const drafts: Draft[] = [];
  let section: string | undefined;
  let mode: 'steps' | 'materials' = 'steps';
  let group: string | undefined;
  /** The card whose body lines are being collected, until the next blank line. */
  let card: Draft | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      card = undefined;
      continue;
    }
    const indented = /^\s{2,}/.test(line);

    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      card = undefined;
      const text = heading[2].trim();
      if (heading[1].length === 1 && !title) {
        title = text;
      } else if (MATERIAL_HEADINGS.test(text)) {
        mode = 'materials';
      } else {
        mode = 'steps';
        section = text;
        group = undefined;
      }
      continue;
    }

    if (!indented) {
      const cardMatch = CARD.exec(line);
      const groupCard = group !== undefined && !cardMatch ? GROUP_CARD.exec(line) : null;
      if (cardMatch || groupCard) {
        mode = 'steps';
        const code = cardMatch ? cardMatch[1] : `${group}.${Number(groupCard![1])}`;
        const text = cardMatch ? cardMatch[2] : groupCard![2];
        card = { head: `${code} ${text.trim()}`, body: [], warnings: [], notes: [], section, isCard: true };
        drafts.push(card);
        continue;
      }
      const groupMatch = GROUP.exec(line);
      if (groupMatch && GROUP_CARD.test(lines[i + 1] ?? '')) {
        mode = 'steps';
        card = undefined;
        group = groupMatch[1];
        section = `${groupMatch[1]} ${groupMatch[2].trim()}`;
        continue;
      }
    }

    if (card) {
      if (trimmed.startsWith('!')) card.warnings.push(trimmed.replace(/^!+\s*/, ''));
      else if (trimmed.startsWith('>')) card.notes.push(trimmed.replace(/^>+\s*/, ''));
      else card.body.push(trimmed);
      continue;
    }

    if (!indented && MATERIAL_HEADINGS.test(trimmed)) {
      mode = 'materials';
      continue;
    }
    if (!indented && /^(steps?|procedure|method|protocol):?$/i.test(trimmed)) {
      mode = 'steps';
      continue;
    }

    if (!title && !STEP_MARKER.test(trimmed)) {
      title = trimmed;
      continue;
    }

    if (mode === 'materials') {
      // A numbered line ends the materials block; bullets and plain lines are materials.
      if (/^\d+[.)]\s+/.test(trimmed)) {
        mode = 'steps';
      } else {
        materials.push(trimmed.replace(STEP_MARKER, ''));
        continue;
      }
    }

    const last = drafts[drafts.length - 1];
    if (last && trimmed.startsWith('!')) {
      last.warnings.push(trimmed.replace(/^!+\s*/, ''));
      continue;
    }
    if (last && trimmed.startsWith('>')) {
      last.notes.push(trimmed.replace(/^>+\s*/, ''));
      continue;
    }
    if (last && indented && !STEP_MARKER.test(trimmed)) {
      last.notes.push(trimmed);
      continue;
    }

    drafts.push({ head: trimmed.replace(STEP_MARKER, ''), body: [], warnings: [], notes: [], section, isCard: false });
  }

  let blank = 0;
  const steps = drafts.map((draft) => {
    const step = finishStep(draft, blank);
    blank += step.blankCount;
    return step;
  });
  return { title: title || 'Untitled protocol', materials, steps };
}

interface Draft {
  head: string;
  body: string[];
  warnings: string[];
  notes: string[];
  section: string | undefined;
  isCard: boolean;
}

function countBlanks(lines: string[]): number {
  return lines.reduce((n, line) => n + (line.match(BLANK)?.length ?? 0), 0);
}

function finishStep(draft: Draft, blankStart: number): Step {
  let timer: Step['timer'];
  let count: number | undefined;
  let hold = false;
  let timerTagged = false;

  const text = draft.head
    .replace(/\[([^\]]*)\]/g, (whole, inner: string) => {
      const word = inner.trim().toLowerCase();
      if (word === 'stop' || word === 'hold') {
        hold = true;
        return '';
      }
      const tally = parseCountTag(inner);
      if (tally !== undefined && count === undefined) {
        count = tally;
        return '';
      }
      if (timerTagged) return whole;
      const parsed = parseTimerTag(inner);
      if (parsed === undefined) return whole; // not a tag, e.g. "[optional]"
      timerTagged = true;
      timer = parsed ?? undefined;
      return '';
    })
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!timerTagged && count === undefined) {
    // A card's time is usually in its lines ("Incubate at 37 C for 30 min."), not its title.
    for (const candidate of draft.isCard ? [text, ...draft.body] : [text]) {
      timer = detectTimer(candidate);
      if (timer) break;
    }
  }
  if (count !== undefined) timer = undefined;
  if (/^(?:\d{1,2}\.\d{1,2}\s+)?STOP\b/.test(text)) hold = true;

  const step: Step = {
    text,
    body: draft.body,
    warnings: draft.warnings,
    notes: draft.notes,
    blankStart,
    blankCount: countBlanks([text, ...draft.body, ...draft.warnings, ...draft.notes]),
  };
  if (timer) step.timer = timer;
  if (count !== undefined) step.count = count;
  if (hold) step.hold = true;
  if (draft.section) step.section = draft.section;
  return step;
}

/** The step's lines in display order, as [kind, text] pairs. Blanks are numbered in this order. */
export function stepLines(step: Step): { kind: 'text' | 'body' | 'warning' | 'note'; text: string }[] {
  return [
    { kind: 'text' as const, text: step.text },
    ...step.body.map((text) => ({ kind: 'body' as const, text })),
    ...step.warnings.map((text) => ({ kind: 'warning' as const, text })),
    ...step.notes.map((text) => ({ kind: 'note' as const, text })),
  ];
}

/** Replaces the step's blanks with their filled-in values; unfilled blanks stay as written. */
export function fillStep(step: Step, values: readonly string[] | undefined): Step {
  if (!step.blankCount || !values) return step;
  let index = step.blankStart;
  const fill = (line: string) =>
    line.replace(BLANK, (blank) => {
      const value = values[index++]?.trim();
      return value ? value : blank;
    });
  // Order matters: it has to match stepLines().
  const text = fill(step.text);
  const body = step.body.map(fill);
  const warnings = step.warnings.map(fill);
  const notes = step.notes.map(fill);
  return { ...step, text, body, warnings, notes };
}

export function blankTotal(protocol: Pick<Protocol, 'steps'>): number {
  return protocol.steps.reduce((n, step) => n + step.blankCount, 0);
}

export function makeId(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'protocol';
  return `${slug}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Builds a stored protocol from source text. Pass `existing` to keep its identity. */
export function protocolFromSource(source: string, now: number, existing?: Pick<Protocol, 'id' | 'builtin'>): Protocol {
  const parsed = parseProtocol(source);
  const protocol: Protocol = {
    id: existing?.id ?? makeId(parsed.title),
    title: parsed.title,
    materials: parsed.materials,
    steps: parsed.steps,
    source,
    updatedAt: now,
  };
  if (existing?.builtin) protocol.builtin = existing.builtin;
  return protocol;
}

export const NEW_PROTOCOL_TEMPLATE = `# New protocol

Materials:
- Reagent or equipment
- Another item

## First part
1. Describe the first step.
2. Incubate for 10 min at RT.
   ! Warnings start with an exclamation mark
   > Notes start with > (or just indent the line)
3. Wash 3 × 5 min in PBS.
4. Let settle for 2-3 min.
5. Rinse the wells five times [x5]
6. STOP: check the lot is ____ U/mL before going on.
7. A step with an explicit timer [1h30m]
8. A step that mentions 5 min but should not get a timer [-]
`;
