import {
  activeRun, allTimers, countingTimer, doneCount, formatScale, getProtocol, isArmed, liveTimers, localDate, localTime, openBlanks,
  overtimeSeconds, remainingSeconds, runningCount, scaleOf, screenItems, sectionsOf, STEP_MENU, stepShort, TIMER_LINES, viewStep,
  type Act, type TimerRef,
} from '../core/app';
import { formatClock, formatDuration, formatTimer } from '../core/duration';
import { ingredientAmount, makesText } from '../core/parse';
import type { AppState, Protocol, Run } from '../core/types';
import {
  BODY_H, BODY_LINES, BODY_SLACK, BODY_Y, HEAD_H, ingredientName, INNER_W, MATERIAL_LINES, materialPages, PAD, stepPages,
} from './pages';
import { fitBytes, fitHead, fitMiddle, fitWidth, glassesText, LINE_H, PAGE_BYTES, SCREEN_H, SCREEN_W, textWidth } from './text';

/** Brightness levels for text (0 = off … 4 = full). Levels next to each other barely differ on the glasses. */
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
  /**
   * What each row of the page's list does, in row order. A tap reports only a row number,
   * so it is resolved against the page the glasses were showing, not against a list that
   * may have changed since (a timer ending adds or removes menu rows).
   */
  actions?: Act[];
}

const LINE_BOX_H = LINE_H + PAD * 2;
const BANNER_Y = SCREEN_H - LINE_BOX_H;
const STATUS_Y = BANNER_Y - LINE_BOX_H;
const LIST_Y = HEAD_H + 2;
const LIST_H = BANNER_Y - LIST_Y - 2;
const SPACE_W = textWidth(' ');
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The widest date-and-time the home header can show, so its box never has to change size or wrap. */
const WIDEST_CLOCK = (() => {
  let widest = '';
  for (const weekday of WEEKDAYS) {
    for (const month of MONTHS) {
      for (const digits of ['00', '28']) {
        const sample = `${weekday} ${digits} ${month} · ${digits}:${digits}`;
        if (textWidth(sample) > textWidth(widest)) widest = sample;
      }
    }
  }
  return widest;
})();

function text(name: string, x: number, y: number, w: number, h: number, content: string, color = BRIGHT, capture = false): TextBox {
  // An empty string can leave stale pixels on some firmware builds; a space always repaints.
  // The firmware takes at most 999 bytes when a page is built (more only on in-place updates).
  // Paged text is already split to this size (paginate), so this cuts nothing that has no page of its own.
  return { type: 'text', name, x, y, w, h, content: fitBytes(content, PAGE_BYTES) || ' ', color, capture };
}

function line(content: string, width = INNER_W): string {
  return fitWidth(glassesText(content), width);
}

/**
 * Left-pads with spaces so the text ends near the right edge of a box of inner width `w`.
 * The padded string is measured as a whole (glyph widths are rounded one by one), because a
 * line even one pixel too wide would wrap and hide its end.
 */
function rightAlign(content: string, w: number): string {
  let spaces = Math.max(0, Math.floor((w - textWidth(content)) / SPACE_W));
  while (spaces > 0 && textWidth(' '.repeat(spaces) + content) > w - 1) spaces--;
  return ' '.repeat(spaces) + content;
}

/** "Mon 28 Dec" for a local date string. */
export function dayText(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const weekday = new Date(y, m - 1, d).getDay();
  return `${WEEKDAYS[weekday]} ${d} ${MONTHS[m - 1]}`;
}

/**
 * What a timer is called on the bottom line: short inside its own protocol, full elsewhere.
 * `title` is the part that may be shortened when the line is too long (a protocol's title, a
 * quick timer's name); `step` says which step it is and is always shown whole.
 */
function timerName(state: AppState, ref: TimerRef): { title: string; step: string } {
  // A timer from a damaged save may have no name; its time must still be drawn.
  if (ref.quick || !ref.protocol || ref.stepIndex === undefined || !ref.step) return { title: ref.label ?? '', step: '' };
  const here = 'protocolId' in state.screen && state.screen.protocolId === ref.protocol.id;
  const short = stepShort(ref.step, ref.stepIndex);
  return here ? { title: '', step: short.replace(/^step/, 'Step') } : { title: ref.protocol.title, step: ` ${short}` };
}

/** How long each entry of the bottom line stays up when there are several. */
const ROTATE_MS = 4000;

/**
 * One entry of the bottom line, in the parts it is fitted by: `lead + name + tail`.
 * Only `name` gives way when the line is too long. An entry without a `tail` is plain
 * text and is cut at its end.
 */
interface BannerEntry {
  lead: string;
  name: string;
  tail?: string;
  alert: boolean;
}

/** A timer's line: its state mark, its name, then the step with the time left or what happened. */
function timerLine(state: AppState, ref: TimerRef, now: number): BannerEntry {
  const { title, step } = timerName(state, ref);
  if (ref.timer.status === 'running') {
    return { lead: '▶ ', name: title, tail: `${step} · ${formatClock(remainingSeconds(ref.timer, now))}`, alert: false };
  }
  if (ref.timer.over) return { lead: '▲ ', name: title, tail: `${step}: past time limit`, alert: !ref.timer.acked };
  const max = ref.step?.timer?.maxSeconds;
  const what = ref.timer.status === 'roundDone' ? `round ${ref.timer.round + 1} done` : max !== undefined ? 'minimum reached' : 'timer done';
  return { lead: '■ ', name: title, tail: `${step}: ${what}`, alert: !ref.timer.acked };
}

/**
 * The bottom line of every screen: timers that are not on the step being looked at, and
 * (on a step) what comes next. With several things to say it shows them in turn, so a
 * finished timer the user has not gone back to never hides the other countdowns.
 */
function banner(state: AppState, now: number, skip?: { protocolId: string; stepIndex: number }, extra?: string): { content: string; alert: boolean } | undefined {
  const entries = liveTimers(state)
    .filter((ref) => !(skip && ref.protocol?.id === skip.protocolId && ref.stepIndex === skip.stepIndex))
    .map((ref) => timerLine(state, ref, now));
  if (extra && entries.length) entries.push({ lead: '', name: extra, alert: false });
  if (!entries.length) return undefined;
  const shown = entries[Math.floor(now / ROTATE_MS) % entries.length];
  const position = entries.length > 1 ? ` (${entries.indexOf(shown) + 1}/${entries.length})` : '';
  if (shown.tail === undefined) return { content: line(`${shown.lead}${shown.name}${position}`), alert: shown.alert };
  // The time left (or "timer done") and the step are what the line is for: a long title is shortened instead.
  const content = fitHead(glassesText(shown.name), glassesText(`${shown.tail}${position}`), INNER_W, glassesText(shown.lead));
  return { content, alert: shown.alert };
}

/** Finished-timer lines pulse so they catch the eye. */
function pulse(now: number): number {
  return Math.floor(now / 1000) % 2 === 0 ? BRIGHT : 1;
}

function bannerBox(state: AppState, now: number, fallback = ''): TextBox {
  const note = banner(state, now);
  return text('banner', 0, BANNER_Y, SCREEN_W, LINE_BOX_H, note?.content ?? line(fallback), note?.alert ? pulse(now) : DIM);
}

/** A dim title on the left and, optionally, a right-aligned box of fixed width on the right. */
function header(left: string, right = '', widest = right): TextBox[] {
  const rightW = right ? Math.min(textWidth(widest) + PAD * 2 + SPACE_W * 3, 300) : 0;
  const boxes = [text('head', 0, 0, SCREEN_W - rightW, HEAD_H, fitWidth(glassesText(left), SCREEN_W - rightW - PAD * 2), DIM)];
  if (right) boxes.push(text('count', SCREEN_W - rightW, 0, rightW, HEAD_H, rightAlign(right, rightW - PAD * 2), DIM));
  return boxes;
}

/** What one list row may take: the firmware limits the bytes, and a wider row would wrap. */
const ROW_W = INNER_W - 24;
const ROW_BYTES = 60;

/**
 * Lists of names (titles, sections, calendar entries): a row too long is cut in the middle,
 * because such rows tell each other apart at their end ("... panel A · 1/5") as much as at
 * their start. Lists of step texts stay cut at the end: a cut in the middle could put two
 * amounts of one sentence side by side.
 */
const NAME_LISTS: ReadonlySet<AppState['screen']['kind']> = new Set(['home', 'library', 'sections', 'today']);

function listPage(state: AppState, now: number, title: string, right = '', widest = right): Page {
  const rows = screenItems(state, now);
  // The firmware needs at least one row; a screen with nothing to list says so instead.
  if (!rows.length) return messagePage(title, 'Nothing here.\n\nDouble-tap to go back.', state, now);
  const names = NAME_LISTS.has(state.screen.kind);
  const items = rows.map((item) => {
    const label = glassesText(item.label);
    return names ? fitMiddle(label, ROW_W, ROW_BYTES) : fitBytes(fitWidth(label, ROW_W), ROW_BYTES);
  });
  return {
    boxes: [
      ...header(title, right, widest),
      { type: 'list', name: 'list', x: 0, y: LIST_Y, w: SCREEN_W, h: LIST_H, items, capture: true },
      bannerBox(state, now),
    ],
    actions: rows.map((item) => item.act),
  };
}

function messagePage(title: string, body: string, state: AppState, now: number): Page {
  return {
    boxes: [
      ...header(title),
      text('body', 0, BODY_Y, SCREEN_W, BODY_H, glassesText(body), BRIGHT, true),
      bannerBox(state, now),
    ],
  };
}

function stepStatus(state: AppState, protocol: Protocol, run: Run, now: number): { content: string; color: number } {
  const screen = state.screen;
  const index = run.stepIndex;
  const step = protocol.steps[index];
  const timer = run.timers[index];
  const checked = run.done[index] !== undefined;
  const isLast = index >= protocol.steps.length - 1;
  const blocked = screen.kind === 'step' ? screen.blocked : undefined;
  const open = openBlanks(state, protocol, step);
  const openNote = open ? ` · ${open} blank${open === 1 ? '' : 's'} open` : '';

  if (blocked === 'stop') return { content: '▲ STOP · confirm it first (tap)', color: pulse(now) };
  const counting = countingTimer(run);
  if (blocked === 'timers' && counting !== undefined) {
    return { content: `▲ ${stepShort(protocol.steps[counting], counting)} timer still running · cannot finish yet`, color: pulse(now) };
  }

  if (!checked && step.hold && run.held[index] === undefined) {
    if (isArmed(screen, now)) return { content: '▲ STOP · tap once more to confirm', color: pulse(now) };
    return { content: `▲ STOP · tap to confirm${openNote}`, color: BRIGHT };
  }

  if (step.timer && !timer && !checked) return { content: `● Timer ${formatTimer(step.timer)} · tap to start`, color: BRIGHT };
  if (step.timer && timer?.status === 'running') {
    const round = step.timer.rounds > 1 ? ` · round ${timer.round + 1}/${step.timer.rounds}` : '';
    const limit = step.timer.maxSeconds !== undefined ? ` · limit ${formatDuration(step.timer.maxSeconds)}` : '';
    // For long waits the clock time is what gets written down and planned around.
    const ends = timer.endsAt !== undefined && step.timer.seconds >= 300 ? ` · ends ${localTime(timer.endsAt)}` : '';
    return { content: `▶ ${formatClock(remainingSeconds(timer, now))} left${round}${limit}${ends}`, color: BRIGHT };
  }
  if (step.timer && timer && !checked) {
    const next = timer.status === 'roundDone' ? 'tap for next round' : 'tap to continue';
    const max = step.timer.maxSeconds;
    if (timer.over && max !== undefined && timer.startedAt !== undefined) {
      const past = formatClock(Math.max(0, (now - timer.startedAt) / 1000 - max));
      return { content: `▲ ${formatDuration(max)} limit passed · +${past} · ${next}`, color: pulse(now) };
    }
    if (max !== undefined && timer.startedAt !== undefined) {
      const elapsed = formatClock(Math.floor((now - timer.startedAt) / 1000));
      return { content: `■ Minimum reached · ${elapsed} of ${formatClock(max)} · ${next}`, color: pulse(now) };
    }
    const over = `+${formatClock(overtimeSeconds(timer, now))}`;
    if (timer.status === 'roundDone') {
      return { content: `■ Round ${timer.round + 1}/${step.timer.rounds} done · ${over} · ${next}`, color: pulse(now) };
    }
    return { content: `■ Time's up · ${over} · ${next}`, color: pulse(now) };
  }

  if (step.count && !checked) {
    const count = run.counts[index] ?? 0;
    const marks = step.count <= 10 ? `${'■'.repeat(count)}${'□'.repeat(step.count - count)} ` : '● ';
    if (count >= step.count) return { content: `${marks}${count}/${step.count} · tap to continue`, color: BRIGHT };
    return { content: `${marks}${count}/${step.count} · tap after each`, color: BRIGHT };
  }

  if (checked) {
    const what = step.ingredient ? '■ Added' : '■ Done';
    if (isLast) return { content: `${what} · tap to finish the run`, color: BRIGHT };
    return { content: `${what} · tap for next`, color: DIM };
  }
  if (open) return { content: `▲ ${open} value${open === 1 ? '' : 's'} not filled in · tap when done`, color: BRIGHT };
  return { content: step.ingredient ? '● Tap when added' : '● Tap when done', color: DIM };
}

/**
 * Header pieces every step screen shares: title with section, and a counter box of constant width.
 * A `tail` (a recipe's scale and batch size) is always shown whole; the title before it gives way.
 */
function stepHeader(state: AppState, protocol: Protocol, run: Run, title: string, tail = ''): TextBox[] {
  const index = run.stepIndex;
  const total = protocol.steps.length;
  const handsFree = state.settings.handsFree && !!state.settings.headCalibration;
  // Sized for its widest value so stepping never changes the layout.
  const widest = `${handsFree ? '◎ ' : ''}■ ${total}/${total}`;
  const counter = `${handsFree ? '◎ ' : ''}${run.done[index] !== undefined ? '■ ' : ''}${index + 1}/${total}`;
  const countW = textWidth(widest) + PAD * 2 + SPACE_W * 2;
  const headW = SCREEN_W - countW;
  return [
    text('head', 0, 0, headW, HEAD_H, fitHead(glassesText(title), glassesText(tail), headW - PAD * 2), DIM),
    text('count', headW, 0, countW, HEAD_H, rightAlign(counter, countW - PAD * 2), DIM),
  ];
}

function nextLine(state: AppState, protocol: Protocol, run: Run, now: number): TextBox {
  const index = run.stepIndex;
  const below = index + 1 < protocol.steps.length ? `Next: ${viewStep(state, protocol, index + 1).text}` : 'Last step';
  const note = banner(state, now, { protocolId: protocol.id, stepIndex: index }, below);
  return text('banner', 0, BANNER_Y, SCREEN_W, LINE_BOX_H, note?.content ?? line(below), note?.alert ? pulse(now) : DIM);
}

function stepPage(state: AppState, protocol: Protocol, run: Run, pageIndex: number, now: number): Page {
  const index = run.stepIndex;
  const step = protocol.steps[index];
  const pages = stepPages(viewStep(state, protocol, index));
  const page = Math.min(pageIndex, pages.length - 1);
  const title = step.section ? `${protocol.title} · ${step.section}` : protocol.title;

  const status = stepStatus(state, protocol, run, now);
  let statusText = status.content;
  if (pages.length > 1) {
    const more = page < pages.length - 1 ? `▼ ${page + 1}/${pages.length}` : `▲ ${page + 1}/${pages.length}`;
    // Before the last page a tap only turns the page (nothing is confirmed, started or checked off
    // until the whole step has been shown), so the line must not promise anything else.
    const unread = page < pages.length - 1 && run.done[index] === undefined && !run.timers[index] && !state.screen.kind.startsWith('confirm')
      && !(state.screen.kind === 'step' && state.screen.blocked);
    // A stop point keeps its mark on every page.
    const stop = step.hold && run.held[index] === undefined ? '▲ STOP · ' : '';
    statusText = unread ? `${more} · ${stop}tap for more` : statusText ? `${more} · ${statusText}` : `${more} · swipe for the rest`;
  }

  return {
    boxes: [
      ...stepHeader(state, protocol, run, title),
      text('body', 0, BODY_Y, SCREEN_W, BODY_H, pages[page], BRIGHT, true),
      text('status', 0, STATUS_Y, SCREEN_W, LINE_BOX_H, line(statusText), status.color),
      nextLine(state, protocol, run, now),
    ],
    menu: STEP_MENU.map(({ id, label }) => ({ id, label })),
  };
}

/**
 * A recipe's ingredients as a table: name, amount at the batch scale and, when the recipe
 * gives one, a note column. The current row is marked ▶ and a tap ticks it off, so an
 * interruption never leaves the question "did I add that already?".
 */
function ingredientPage(state: AppState, protocol: Protocol, run: Run, now: number): Page {
  const scale = scaleOf(state, protocol.id);
  const rows = protocol.steps.map((step, index) => ({ step, index })).filter((row) => row.step.ingredient);
  const position = Math.max(0, rows.findIndex((row) => row.index === run.stepIndex));
  const first = Math.floor(position / BODY_LINES) * BODY_LINES;
  const shown = rows.slice(first, first + BODY_LINES);
  const withNotes = rows.some((row) => row.step.ingredient!.note);
  const amountW = withNotes ? 130 : 170;
  const noteW = withNotes ? 150 : 0;
  const nameW = SCREEN_W - amountW - noteW;

  // A value typed for a blank in the name ("____ µL papain, by lot") is the amount to add: it has to be in the row.
  const values = state.values[protocol.id];
  const names = shown.map((row) => {
    const mark = run.done[row.index] !== undefined ? '■' : row.index === run.stepIndex ? '▶' : '□';
    return line(`${mark} ${ingredientName(row.step, values)}`, nameW - PAD * 2);
  });
  const amounts = shown.map((row) => line(ingredientAmount(row.step.ingredient!, scale) || '—', amountW - PAD * 2));
  // A space keeps an empty row a row, so the columns stay aligned line for line.
  const notes = shown.map((row) => line(row.step.ingredient!.note ?? '', noteW - PAD * 2) || ' ');

  // The scale and the batch size say which amounts the table shows: a cut "makes 12..." could be read as a number.
  const makes = makesText(protocol, scale);
  const batch = [scale !== 1 ? formatScale(scale) : '', makes ? `makes ${makes}` : ''].filter(Boolean).map((part) => ` · ${part}`).join('');
  const status = stepStatus(state, protocol, run, now);
  const more = rows.length > BODY_LINES ? ` · rows ${first + 1}–${first + shown.length} of ${rows.length}` : '';

  const boxes: Box[] = [
    ...stepHeader(state, protocol, run, protocol.title, batch),
    text('body', 0, BODY_Y, nameW, BODY_H, names.join('\n'), BRIGHT, true),
    text('amount', nameW, BODY_Y, amountW, BODY_H, amounts.join('\n'), BRIGHT),
  ];
  if (withNotes) boxes.push(text('note', nameW + amountW, BODY_Y, noteW, BODY_H, notes.join('\n'), DIM));
  boxes.push(
    text('status', 0, STATUS_Y, SCREEN_W, LINE_BOX_H, line(`${status.content}${more}`), status.color),
    nextLine(state, protocol, run, now),
  );
  return { boxes, menu: STEP_MENU.map(({ id, label }) => ({ id, label })) };
}

function timersPage(state: AppState, pageIndex: number, now: number): Page {
  const timers = allTimers(state);
  const pages = Math.max(1, Math.ceil(timers.length / TIMER_LINES));
  const page = Math.min(pageIndex, pages - 1);
  const lines = timers.slice(page * TIMER_LINES, (page + 1) * TIMER_LINES).map((ref) => {
    const mark = ref.timer.status === 'running' ? '▶' : ref.timer.over ? '▲' : '■';
    const time = ref.timer.status === 'running' ? formatClock(remainingSeconds(ref.timer, now)) : `+${formatClock(overtimeSeconds(ref.timer, now))}`;
    // Two timers of one protocol differ only in their step, at the end of the row: the title gives way, not the step.
    const ofStep = !ref.quick && ref.protocol && ref.step && ref.stepIndex !== undefined;
    const title = ofStep ? ref.protocol!.title : ref.label ?? '';
    const step = ofStep ? ` ${stepShort(ref.step!, ref.stepIndex!)}` : '';
    return fitHead(glassesText(title), glassesText(step), INNER_W, glassesText(`${mark} ${time}  `));
  });
  const running = timers.filter((ref) => ref.timer.status === 'running').length;
  const body = lines.length ? lines.join('\n') : 'No timers.';
  const paging = pages > 1 ? ` · page ${page + 1}/${pages}` : '';
  return {
    boxes: [
      ...header('Timers', `${running} running`, '00 running'),
      text('body', 0, BODY_Y, SCREEN_W, BODY_H, body, BRIGHT, true),
      text('status', 0, STATUS_Y, SCREEN_W, LINE_BOX_H, line(`Tap: new timer${paging}`), DIM),
      text('banner', 0, BANNER_Y, SCREEN_W, LINE_BOX_H, ' ', DIM),
    ],
  };
}

/**
 * The fill-in values a protocol's Ingredients list is shown with: the ones typed for the run
 * in progress or the next one, else the ones its finished run used (they are kept with the
 * run when it ends).
 */
function listValues(state: AppState, protocol: Protocol): readonly string[] {
  // Only values typed for the coming or current run. A finished run's values belong to its record:
  // shown here they would pass for the next batch's numbers (another lot, another count).
  return state.values[protocol.id] ?? [];
}

/** "44/45" for a run. A finished run answers from its own record, which a later edit of the text cannot change. */
function checkedText(run: Run, protocol: Protocol): string {
  const kept = run.summary;
  return kept ? `${kept.stepCount - kept.unchecked.length}/${kept.stepCount}` : `${doneCount(run, protocol)}/${protocol.steps.length}`;
}

/** Builds what the glasses should show for the given app state. Pure. */
export function buildPage(state: AppState, now: number): Page {
  const screen = state.screen;
  switch (screen.kind) {
    case 'home': {
      const today = localDate(now);
      return listPage(state, now, 'Lab Protocols', `${dayText(today)} · ${localTime(now)}`, WIDEST_CLOCK);
    }
    case 'library':
      return listPage(state, now, screen.list === 'recipe' ? 'Recipes' : 'Protocols');
    case 'timers':
      return timersPage(state, screen.page, now);
    case 'timerNew':
      return listPage(state, now, 'New timer');
    case 'today': {
      const title = `Today · ${dayText(localDate(now))}`;
      if (!screenItems(state, now).length) {
        return messagePage(title, 'Nothing scheduled for today.\nPlan on the phone, under Calendar.\n\nDouble-tap to go back.', state, now);
      }
      return listPage(state, now, title);
    }
    case 'event': {
      const event = state.events.find((e) => e.id === screen.eventId);
      return listPage(state, now, event ? event.title : 'Calendar');
    }
    case 'confirmExit': {
      const running = runningCount(state);
      return messagePage('Leave Lab Protocols?', `${running} timer${running === 1 ? ' is' : 's are'} still running.\nAfter you leave, the glasses cannot\ntell you when ${running === 1 ? 'it ends' : 'they end'}.\n\nDouble-tap again to leave · tap to stay`, state, now);
    }
    case 'note':
      return {
        boxes: [
          ...header(screen.title),
          text('body', 0, BODY_Y, SCREEN_W, BODY_H, screen.lines.map((l) => glassesText(l)).join('\n'), BRIGHT, true),
          bannerBox(state, now, 'Tap to close'),
        ],
      };
    default:
      break;
  }

  const protocol = getProtocol(state, screen.protocolId);
  if (!protocol) return messagePage('Lab Protocols', 'Protocol not found.', state, now);
  const run = activeRun(state, protocol.id);

  switch (screen.kind) {
    case 'menu':
      return listPage(state, now, protocol.title);
    case 'scale':
      return listPage(state, now, `Scale · ${protocol.title}`);
    case 'sections':
      return listPage(state, now, `${run ? 'Jump to' : 'Sections'} · ${protocol.title}`);
    case 'steps': {
      const section = screen.section !== undefined ? sectionsOf(protocol)[screen.section] : undefined;
      if (section?.name) return listPage(state, now, section.name);
      return listPage(state, now, `${run ? 'Jump to step' : 'Steps'} · ${protocol.title}`);
    }
    case 'confirmRestart':
      return listPage(state, now, 'Restart? This run goes to the history');
    case 'confirmStart':
      return listPage(state, now, `Start in the middle? · ${protocol.title}`);
    case 'flag':
      return listPage(state, now, 'Flag this step as…');
    case 'materials': {
      const pages = materialPages(protocol, scaleOf(state, protocol.id), listValues(state, protocol));
      const page = Math.min(screen.page, pages.length - 1);
      const count = pages.length > 1 ? `${page + 1}/${pages.length}` : '';
      const what = protocol.ingredients.length ? 'Ingredients' : 'Materials';
      return {
        boxes: [
          ...header(`${what} · ${fitWidth(glassesText(protocol.title), 300)}`, count),
          text('body', 0, BODY_Y, SCREEN_W, MATERIAL_LINES * LINE_H + PAD * 2 + BODY_SLACK, pages[page], BRIGHT, true),
          bannerBox(state, now),
        ],
      };
    }
    case 'finished': {
      const last = state.runs[protocol.id];
      const summary = last
        ? `${checkedText(last, protocol)} steps checked off\n${formatDuration(((last.finishedAt ?? now) - last.startedAt) / 1000)} total`
        : '';
      const what = protocol.ingredients.length ? 'Recipe complete' : 'Protocol complete';
      return messagePage(protocol.title, `■ ${what}\n${summary}\n\nTap for home`, state, now);
    }
    case 'step':
      if (!run) return listPage({ ...state, screen: { kind: 'menu', protocolId: protocol.id } }, now, protocol.title);
      if (protocol.steps[run.stepIndex].ingredient) return ingredientPage(state, protocol, run, now);
      return stepPage(state, protocol, run, screen.page, now);
  }
}
