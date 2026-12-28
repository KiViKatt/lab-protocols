import {
  activeRun, doneCount, getProtocol, liveTimers, remainingSeconds, screenItems, STEP_MENU, type TimerRef,
} from '../core/app';
import { formatClock, formatDuration, formatTimer } from '../core/duration';
import type { AppState, Protocol, Run } from '../core/types';
import { BODY_H, BODY_Y, HEAD_H, INNER_W, MATERIAL_LINES, materialPages, PAD, stepPages } from './pages';
import { fitBytes, fitWidth, glassesText, LINE_H, SCREEN_H, SCREEN_W, textWidth } from './text';

/** Brightness levels for text (0 = off … 4 = full). */
export const BRIGHT = 4;
export const DIM = 2;

export interface TextBox {
  type: 'text';
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  content: string;
  color: number;
  /** This box receives tap / swipe events. Exactly one box per page does. */
  capture: boolean;
}

export interface ListBox {
  type: 'list';
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  items: string[];
  capture: true;
}

export type Box = TextBox | ListBox;

export interface Page {
  boxes: Box[];
  menu?: { id: number; label: string }[];
}

const LINE_BOX_H = LINE_H + PAD * 2;
const BANNER_Y = SCREEN_H - LINE_BOX_H;
const STATUS_Y = BANNER_Y - LINE_BOX_H;
const LIST_Y = HEAD_H + 2;
const LIST_H = BANNER_Y - LIST_Y - 2;
const SPACE_W = textWidth(' ');

function text(name: string, x: number, y: number, w: number, h: number, content: string, color = BRIGHT, capture = false): TextBox {
  // An empty string can leave stale pixels on some firmware builds; a space always repaints.
  return { type: 'text', name, x, y, w, h, content: content || ' ', color, capture };
}

function line(content: string): string {
  return fitWidth(glassesText(content), INNER_W);
}

/** Left-pads with spaces so the text ends at the right edge of a box of inner width `w`. */
function rightAlign(content: string, w: number): string {
  const gap = Math.max(0, w - textWidth(content));
  return ' '.repeat(Math.floor(gap / SPACE_W)) + content;
}

function shortTitle(protocol: Protocol, maxPx: number): string {
  return fitWidth(glassesText(protocol.title), maxPx);
}

/** One line describing timers that are not on the step being looked at. */
function banner(state: AppState, now: number, skip?: { protocolId: string; stepIndex: number }): { content: string; alert: boolean } | undefined {
  const others = liveTimers(state).filter(
    (ref) => !(skip && ref.protocol.id === skip.protocolId && ref.stepIndex === skip.stepIndex),
  );
  if (!others.length) return undefined;
  const first = others[0];
  const where = (ref: TimerRef) => {
    const here = state.screen.kind !== 'library' && state.screen.protocolId === ref.protocol.id;
    return here ? `Step ${ref.stepIndex + 1}` : `${ref.protocol.title} step ${ref.stepIndex + 1}`;
  };
  const more = others.length > 1 ? ` · +${others.length - 1} more` : '';
  if (first.timer.status !== 'running') {
    return { content: line(`■ ${where(first)}: timer done${more}`), alert: true };
  }
  return { content: line(`▶ ${where(first)} · ${formatClock(remainingSeconds(first.timer, now))}${more}`), alert: false };
}

/** Finished-timer lines pulse so they catch the eye. */
function pulse(now: number): number {
  return Math.floor(now / 1000) % 2 === 0 ? BRIGHT : 1;
}

function header(left: string, right: string): TextBox[] {
  const rightW = right ? Math.min(textWidth(right) + PAD * 2 + SPACE_W * 2, 220) : 0;
  const boxes = [text('head', 0, 0, SCREEN_W - rightW, HEAD_H, fitWidth(glassesText(left), SCREEN_W - rightW - PAD * 2), DIM)];
  if (right) boxes.push(text('count', SCREEN_W - rightW, 0, rightW, HEAD_H, rightAlign(right, rightW - PAD * 2), DIM));
  return boxes;
}

function listPage(state: AppState, now: number, title: string): Page {
  const items = screenItems(state).map((item) => fitBytes(fitWidth(glassesText(item.label), INNER_W - 24), 60));
  const note = banner(state, now);
  return {
    boxes: [
      ...header(title, ''),
      { type: 'list', name: 'list', x: 0, y: LIST_Y, w: SCREEN_W, h: LIST_H, items, capture: true },
      text('banner', 0, BANNER_Y, SCREEN_W, LINE_BOX_H, note?.content ?? '', note?.alert ? pulse(now) : DIM),
    ],
  };
}

function messagePage(title: string, body: string, state: AppState, now: number): Page {
  const note = banner(state, now);
  return {
    boxes: [
      ...header(title, ''),
      text('body', 0, BODY_Y, SCREEN_W, BODY_H, glassesText(body), BRIGHT, true),
      text('banner', 0, BANNER_Y, SCREEN_W, LINE_BOX_H, note?.content ?? '', note?.alert ? pulse(now) : DIM),
    ],
  };
}

function stepPage(state: AppState, protocol: Protocol, run: Run, pageIndex: number, now: number): Page {
  const index = run.stepIndex;
  const total = protocol.steps.length;
  const step = protocol.steps[index];
  const pages = stepPages(step);
  const page = Math.min(pageIndex, pages.length - 1);
  const timer = run.timers[index];
  const checked = run.done[index] !== undefined;

  // The counter box is sized for its widest value so stepping never changes the layout.
  const widest = `■ ${total}/${total}`;
  const counter = `${checked ? '■ ' : ''}${index + 1}/${total}`;
  const countW = textWidth(widest) + PAD * 2 + SPACE_W * 2;
  const headW = SCREEN_W - countW;
  const title = step.section ? `${protocol.title} · ${step.section}` : protocol.title;

  let status = '';
  let statusColor = BRIGHT;
  if (step.timer && !timer) {
    status = `● Timer ${formatTimer(step.timer)} · tap to start`;
  } else if (step.timer && timer?.status === 'running') {
    const round = step.timer.rounds > 1 ? ` · round ${timer.round + 1}/${step.timer.rounds}` : '';
    status = `▶ ${formatClock(remainingSeconds(timer, now))} left${round}`;
  } else if (step.timer && timer?.status === 'roundDone') {
    status = `■ Round ${timer.round + 1}/${step.timer.rounds} done · tap for next`;
    statusColor = pulse(now);
  } else if (step.timer && timer?.status === 'done' && !checked) {
    status = "■ Time's up · tap to continue";
    statusColor = pulse(now);
  } else if (checked) {
    status = '■ Done';
    statusColor = DIM;
  }
  if (pages.length > 1) {
    const more = page < pages.length - 1 ? `▼ ${page + 1}/${pages.length}` : `▲ ${page + 1}/${pages.length}`;
    status = status ? `${more} · ${status}` : `${more} · swipe for the rest`;
  }

  const note = banner(state, now, { protocolId: protocol.id, stepIndex: index });
  const next = protocol.steps[index + 1];
  const below = note?.content ?? (next ? `Next: ${next.text}` : 'Last step · tap to finish');

  return {
    boxes: [
      text('head', 0, 0, headW, HEAD_H, fitWidth(glassesText(title), headW - PAD * 2), DIM),
      text('count', headW, 0, countW, HEAD_H, rightAlign(counter, countW - PAD * 2), DIM),
      text('body', 0, BODY_Y, SCREEN_W, BODY_H, pages[page], BRIGHT, true),
      text('status', 0, STATUS_Y, SCREEN_W, LINE_BOX_H, line(status), statusColor),
      text('banner', 0, BANNER_Y, SCREEN_W, LINE_BOX_H, line(below), note?.alert ? pulse(now) : DIM),
    ],
    menu: STEP_MENU.map(({ id, label }) => ({ id, label })),
  };
}

/** Builds what the glasses should show for the given app state. Pure. */
export function buildPage(state: AppState, now: number): Page {
  const screen = state.screen;
  if (screen.kind === 'library') {
    if (!state.protocols.length) {
      return messagePage('Lab Protocols', 'No protocols yet.\nAdd one in the phone app.', state, now);
    }
    return listPage(state, now, 'Lab Protocols');
  }

  const protocol = getProtocol(state, screen.protocolId);
  if (!protocol) return messagePage('Lab Protocols', 'Protocol not found.', state, now);
  const run = activeRun(state, protocol.id);

  switch (screen.kind) {
    case 'menu':
      return listPage(state, now, protocol.title);
    case 'steps':
      return listPage(state, now, `${run ? 'Jump to step' : 'Steps'} · ${protocol.title}`);
    case 'confirmRestart':
      return listPage(state, now, 'Restart? Progress will be cleared');
    case 'materials': {
      const pages = materialPages(protocol);
      const page = Math.min(screen.page, pages.length - 1);
      const count = pages.length > 1 ? `${page + 1}/${pages.length}` : '';
      const note = banner(state, now);
      return {
        boxes: [
          ...header(`Materials · ${shortTitle(protocol, 300)}`, count),
          text('body', 0, BODY_Y, SCREEN_W, MATERIAL_LINES * LINE_H + PAD * 2, pages[page], BRIGHT, true),
          text('banner', 0, BANNER_Y, SCREEN_W, LINE_BOX_H, note?.content ?? '', note?.alert ? pulse(now) : DIM),
        ],
      };
    }
    case 'finished': {
      const last = state.runs[protocol.id];
      const summary = last
        ? `${doneCount(last, protocol)}/${protocol.steps.length} steps checked off\n${formatDuration(((last.finishedAt ?? now) - last.startedAt) / 1000)} total`
        : '';
      return messagePage(protocol.title, `■ Protocol complete\n${summary}\n\nTap for library`, state, now);
    }
    case 'step':
      if (!run) return listPage({ ...state, screen: { kind: 'menu', protocolId: protocol.id } }, now, protocol.title);
      return stepPage(state, protocol, run, screen.page, now);
  }
}
