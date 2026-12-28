import { detectTimer, parseTimerTag } from './duration';
import type { Protocol, Step } from './types';

const MATERIAL_HEADINGS = /^(materials?|reagents?|equipment|supplies|solutions?|you(?:'ll| will)? need|what you need|buffers?)\b[^:]*:?$/i;
const STEP_MARKER = /^(?:\d+[.)]|[-*•]|\[[ xX]?\])\s+/;

export interface ParsedProtocol {
  title: string;
  materials: string[];
  steps: Step[];
}

/**
 * Parses the plain-text protocol format:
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
 * Timers come from a [tag] — [10m], [1h30m], [45s], [5m x3] — or, without one,
 * from the first duration in the step text ("for 10 min", "3 × 5 min").
 * [-] switches the automatic timer off for that step.
 */
export function parseProtocol(source: string): ParsedProtocol {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  let title = '';
  const materials: string[] = [];
  const steps: Step[] = [];
  let section: string | undefined;
  let mode: 'steps' | 'materials' = 'steps';

  for (const raw of lines) {
    const line = raw.replace(/\t/g, '    ').replace(/\s+$/, '');
    const trimmed = line.trim();
    if (!trimmed) continue;
    const indented = /^\s{2,}/.test(line);

    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      const text = heading[2].trim();
      if (heading[1].length === 1 && !title) {
        title = text;
      } else if (MATERIAL_HEADINGS.test(text)) {
        mode = 'materials';
      } else {
        mode = 'steps';
        section = text;
      }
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

    const last = steps[steps.length - 1];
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

    steps.push(parseStep(trimmed.replace(STEP_MARKER, ''), section));
  }

  return { title: title || 'Untitled protocol', materials, steps };
}

function parseStep(text: string, section: string | undefined): Step {
  let timer: Step['timer'];
  let tagged = false;
  const body = text
    .replace(/\[([^\]]*)\]/g, (whole, inner: string) => {
      if (tagged) return whole;
      const parsed = parseTimerTag(inner);
      if (parsed === undefined) return whole; // not a timer tag, e.g. "[optional]"
      tagged = true;
      timer = parsed ?? undefined;
      return '';
    })
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!tagged) timer = detectTimer(body);
  const step: Step = { text: body, warnings: [], notes: [] };
  if (timer) step.timer = timer;
  if (section) step.section = section;
  return step;
}

export function makeId(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'protocol';
  return `${slug}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Builds a stored protocol from source text. Pass `existing` to keep its id. */
export function protocolFromSource(source: string, now: number, existing?: Pick<Protocol, 'id'>): Protocol {
  const parsed = parseProtocol(source);
  return {
    id: existing?.id ?? makeId(parsed.title),
    title: parsed.title,
    materials: parsed.materials,
    steps: parsed.steps,
    source,
    updatedAt: now,
  };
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
4. A step with an explicit timer [1h30m]
5. A step that mentions 5 min but should not get a timer [-]
`;
