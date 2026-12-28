import { describe, expect, it } from 'vitest';
import {
  activeRun, initialState, liveTimers, normalize, openProtocol, reduceGesture, runLog, saveProtocol, screenItems, tick,
} from '../src/core/app';
import { protocolFromSource } from '../src/core/parse';
import type { AppState, Gesture } from '../src/core/types';
import { interpret, makeDebouncer } from '../src/glasses/input';
import { sameLayout } from '../src/glasses/display';
import { buildPage } from '../src/glasses/layout';
import { glassesText, lineCount, paginate } from '../src/glasses/text';
import { BODY_LINES, INNER_W, stepPages } from '../src/glasses/pages';

const T0 = 1_700_000_000_000;
const SRC = `# Test protocol
Materials:
- PBS
1. Prepare buffers.
2. Incubate for 10 min.
3. Wash 3 × 5 min.
4. Mount.
`;

function fresh(): AppState {
  return initialState([protocolFromSource(SRC, T0, { id: 'p1' }), protocolFromSource('# Other\n1. Spin for 2 min\n2. Done', T0, { id: 'p2' })]);
}

function play(state: AppState, gestures: (Gesture['type'] | Gesture)[], now = T0): AppState {
  return gestures.reduce<AppState>((s, g) => reduceGesture(s, typeof g === 'string' ? ({ type: g } as Gesture) : g, now), state);
}

const bodyOf = (state: AppState, now = T0) => buildPage(state, now).boxes.find((b) => b.name === 'body');
const textOf = (state: AppState, name: string, now = T0) => {
  const box = buildPage(state, now).boxes.find((b) => b.name === name);
  return box?.type === 'text' ? box.content : undefined;
};

describe('navigation', () => {
  it('opens a protocol menu, starts a run and shows step 1', () => {
    let s = play(fresh(), [{ type: 'select', index: 0 }]);
    expect(s.screen).toEqual({ kind: 'menu', protocolId: 'p1' });
    expect(screenItems(s).map((i) => i.label)).toEqual(['▶ Start', 'Steps (4)', 'Materials (1)', '◀ Library']);
    s = play(s, [{ type: 'select', index: 0 }]);
    expect(s.screen.kind).toBe('step');
    expect(bodyOf(s)).toMatchObject({ content: 'Prepare buffers.', capture: true });
    expect(textOf(s, 'count')?.trim()).toBe('1/4');
    expect(textOf(s, 'banner')).toBe('Next: Incubate for 10 min.');
  });

  it('tap checks off a plain step and advances; swipes only navigate', () => {
    let s = play(openStarted(), ['tap']);
    expect(activeRun(s, 'p1')).toMatchObject({ stepIndex: 1, done: { 0: T0 } });
    s = play(s, ['down', 'down', 'down', 'down']);
    expect(activeRun(s, 'p1')!.stepIndex).toBe(3);
    s = play(s, ['up']);
    expect(activeRun(s, 'p1')!.stepIndex).toBe(2);
    expect(Object.keys(activeRun(s, 'p1')!.done)).toEqual(['0']);
  });

  it('double-tap walks up: step -> menu -> library', () => {
    let s = play(openStarted(), ['double']);
    expect(s.screen.kind).toBe('menu');
    expect(screenItems(s)[0].label).toBe('▶ Resume · step 1/4');
    s = play(s, ['double']);
    expect(s.screen).toEqual({ kind: 'library', page: 0 });
    expect(screenItems(s)[0].label).toBe('▶ Test protocol · 1/4');
    // Opening an in-progress protocol goes straight back to the step.
    expect(play(s, [{ type: 'select', index: 0 }]).screen.kind).toBe('step');
  });

  it('jumps to a step from the step list, and restart needs confirmation', () => {
    let s = play(openStarted(), ['double', { type: 'select', index: 1 }]);
    expect(s.screen.kind).toBe('steps');
    expect(screenItems(s).map((i) => i.label[0])).toEqual(['▶', '□', '□', '□']);
    s = play(s, [{ type: 'select', index: 3 }]);
    expect(activeRun(s, 'p1')!.stepIndex).toBe(3);

    s = play(s, ['double']);
    const restart = screenItems(s).findIndex((i) => i.act.t === 'askRestart');
    s = play(s, [{ type: 'select', index: restart }]);
    expect(s.screen.kind).toBe('confirmRestart');
    expect(play(s, [{ type: 'select', index: 0 }]).screen.kind).toBe('menu');
    s = play(s, [{ type: 'select', index: 1 }]);
    expect(activeRun(s, 'p1')).toMatchObject({ stepIndex: 0, done: {} });
  });

  it('finishes on the last tap and offers to start again', () => {
    let s = play(openStarted(), ['tap', 'down', 'down', 'tap'], T0 + 5000);
    expect(s.screen.kind).toBe('finished');
    expect(activeRun(s, 'p1')).toBeUndefined();
    expect(bodyOf(s)?.type === 'text' && bodyOf(s)).toMatchObject({ content: expect.stringContaining('2/4 steps checked off') });
    s = play(s, ['tap']);
    expect(s.screen.kind).toBe('library');
    s = play(s, [{ type: 'select', index: 0 }]);
    expect(screenItems(s)[0].label).toBe('▶ Start again');
  });
});

function openStarted(): AppState {
  return play(fresh(), [{ type: 'select', index: 0 }, { type: 'select', index: 0 }]);
}

describe('timers', () => {
  it('tap starts the timer, it counts down, finishes, and the next tap checks off', () => {
    let s = play(openStarted(), ['tap']); // now on step 2 (10 min)
    expect(textOf(s, 'status')).toBe('● Timer 10 min · tap to start');
    s = play(s, ['tap']);
    expect(activeRun(s, 'p1')!.timers[1]).toMatchObject({ status: 'running', endsAt: T0 + 600_000 });
    expect(textOf(s, 'status', T0 + 61_000)).toBe('▶ 8:59 left');

    expect(tick(s, T0 + 599_000).state).toBe(s);
    const done = tick(s, T0 + 600_000);
    expect(done.finished).toHaveLength(1);
    s = done.state;
    expect(activeRun(s, 'p1')!.timers[1]).toMatchObject({ status: 'done', acked: true });
    expect(textOf(s, 'status', T0 + 600_000)).toBe("■ Time's up · +0:00 · tap to continue");
    expect(textOf(s, 'status', T0 + 642_000)).toBe("■ Time's up · +0:42 · tap to continue");

    s = play(s, ['tap'], T0 + 601_000);
    expect(activeRun(s, 'p1')).toMatchObject({ stepIndex: 2, done: { 0: T0, 1: T0 + 601_000 } });
  });

  it('runs a repeat timer round by round', () => {
    let s = play(openStarted(), ['down', 'down', 'tap']); // step 3: 3 × 5 min
    expect(textOf(s, 'status', T0 + 1000)).toBe('▶ 4:59 left · round 1/3');
    s = tick(s, T0 + 300_000).state;
    expect(textOf(s, 'status', T0 + 300_000)).toBe('■ Round 1/3 done · +0:00 · tap for next');
    s = play(s, ['tap'], T0 + 310_000);
    expect(activeRun(s, 'p1')!.timers[2]).toMatchObject({ status: 'running', round: 1, endsAt: T0 + 610_000 });
    s = tick(s, T0 + 610_000).state;
    s = play(s, ['tap'], T0 + 610_000);
    s = tick(s, T0 + 910_000).state;
    expect(activeRun(s, 'p1')!.timers[2]).toMatchObject({ status: 'done', round: 2 });
    s = play(s, ['tap'], T0 + 911_000);
    expect(activeRun(s, 'p1')!.stepIndex).toBe(3);
  });

  it('keeps a timer running in the background and flags it when it ends elsewhere', () => {
    let s = play(openStarted(), ['down', 'tap', 'tap']); // start step 2 timer, tap again = look ahead
    expect(activeRun(s, 'p1')!.stepIndex).toBe(2);
    expect(activeRun(s, 'p1')!.done[1]).toBeUndefined();
    expect(textOf(s, 'banner', T0 + 1000)).toBe('▶ Step 2 · 9:59');

    s = tick(s, T0 + 600_000).state;
    expect(activeRun(s, 'p1')!.timers[1]).toMatchObject({ status: 'done', acked: false });
    expect(textOf(s, 'banner', T0 + 600_000)).toBe('■ Step 2: timer done');
    expect(liveTimers(s)).toHaveLength(1);

    // Visible from the library too, and going back to the step acknowledges it.
    const library = play(s, ['double', 'double']);
    expect(textOf(library, 'banner', T0 + 600_000)).toBe('■ Test protocol step 2: timer done');
    s = play(s, ['up']);
    expect(activeRun(s, 'p1')!.timers[1].acked).toBe(true);
    expect(liveTimers(s)).toHaveLength(0);
  });

  it('extends and resets from the menu', () => {
    let s = play(openStarted(), ['down', 'tap', 'double']);
    const labels = screenItems(s).map((i) => i.label);
    expect(labels).toContain('Timer +1 min');
    s = play(s, [{ type: 'select', index: labels.indexOf('Timer +1 min') }], T0 + 1000);
    expect(activeRun(s, 'p1')!.timers[1].endsAt).toBe(T0 + 660_000);
    s = play(s, [{ type: 'select', index: screenItems(s).findIndex((i) => i.act.t === 'reset') }]);
    expect(activeRun(s, 'p1')!.timers[1]).toBeUndefined();
  });

  it('survives a reload: a timer that ended while the app was away is caught up', () => {
    const s = play(openStarted(), ['down', 'tap']);
    const reloaded = normalize(JSON.parse(JSON.stringify(s)) as AppState);
    const result = tick(reloaded, T0 + 3_600_000);
    expect(result.finished).toHaveLength(1);
    expect(runLog(reloaded.protocols[0], activeRun(result.state, 'p1')!, (t) => String(t - T0))).toContain('600000  Timer finished');
  });
});

describe('editing while running', () => {
  it('clamps the run when steps are removed and drops orphaned timers', () => {
    let s = play(openStarted(), ['down', 'tap', 'down', 'down']); // timer on step 2, viewing step 4
    s = saveProtocol(s, protocolFromSource('# Test protocol\n1. Only step', T0 + 1, { id: 'p1' }));
    expect(activeRun(s, 'p1')).toMatchObject({ stepIndex: 0, timers: {} });
    expect(s.screen).toEqual({ kind: 'step', protocolId: 'p1', page: 0 });
  });

  it('keeps separate runs per protocol', () => {
    let s = play(openStarted(), ['double', 'double']);
    s = openProtocol(s, 'p2');
    s = play(s, [{ type: 'select', index: 0 }, 'tap']);
    expect(activeRun(s, 'p2')!.timers[0].status).toBe('running');
    expect(activeRun(s, 'p1')!.stepIndex).toBe(0);
  });
});

describe('glasses rendering', () => {
  it('rewrites characters the glasses font lacks', () => {
    expect(glassesText('75 µL, Ca²⁺ and Cl⁻, ✓ done')).toBe('75 μL, Ca²+ and Cl-, ■ done');
    expect(glassesText('tab\there\u200b')).toBe('tab here');
    expect(glassesText('snow ❄')).toBe('snow ?');
  });

  it('paginates long steps to the body height and never loses text', () => {
    const long = 'Carefully transfer each section with a fine brush into the well, keeping the order of sections. '.repeat(6).trim();
    const pages = paginate([long, '▲ warning line'], INNER_W, BODY_LINES);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(lineCount(page, INNER_W)).toBeLessThanOrEqual(BODY_LINES);
    expect(pages.join(' ').replace(/\s+/g, ' ')).toBe(`${long} ▲ warning line`);
  });

  it('pages through a long step before moving to the next one', () => {
    const long = 'Carefully transfer each section with a fine brush into the well. '.repeat(10).trim();
    let s = initialState([protocolFromSource(`# Long\n1. ${long}\n2. Next`, T0, { id: 'p' })]);
    s = play(s, [{ type: 'select', index: 0 }, { type: 'select', index: 0 }]);
    const pages = stepPages(s.protocols[0].steps[0]).length;
    expect(pages).toBeGreaterThan(1);
    expect(textOf(s, 'status')).toBe(`▼ 1/${pages} · swipe for the rest`);
    for (let i = 1; i < pages; i++) {
      s = play(s, ['down']);
      expect(s.screen).toMatchObject({ kind: 'step', page: i });
      expect(activeRun(s, 'p')!.stepIndex).toBe(0);
    }
    s = play(s, ['down']);
    expect(activeRun(s, 'p')!.stepIndex).toBe(1);
  });

  it('keeps the layout stable while stepping and counting down, so updates are text-only', () => {
    let s = openStarted();
    const a = buildPage(s, T0);
    s = play(s, ['tap', 'tap']);
    const b = buildPage(s, T0 + 1000);
    const c = buildPage(s, T0 + 2000);
    expect(sameLayout(a, b)).toBe(true);
    expect(sameLayout(b, c)).toBe(true);
    expect(sameLayout(a, buildPage(play(s, ['double']), T0))).toBe(false);
  });

  it('stays inside the display and within firmware limits on every screen', () => {
    const states = [fresh(), openStarted(), play(openStarted(), ['double']), play(openStarted(), ['double', { type: 'select', index: 1 }])];
    for (const state of states) {
      const page = buildPage(state, T0);
      expect(page.boxes.length).toBeLessThanOrEqual(12);
      expect(page.boxes.filter((b) => b.capture)).toHaveLength(1);
      for (const box of page.boxes) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.w).toBeLessThanOrEqual(576);
        expect(box.y + box.h).toBeLessThanOrEqual(288);
        if (box.type === 'list') {
          expect(box.items.length).toBeLessThanOrEqual(20);
          for (const item of box.items) expect(new TextEncoder().encode(item).length).toBeLessThanOrEqual(63);
        } else {
          expect(new TextEncoder().encode(box.content).length).toBeLessThan(1000);
        }
      }
    }
  });
});

describe('glasses input', () => {
  it('treats a bare system event as a tap on text pages', () => {
    expect(interpret({ sysEvent: { eventSource: 1 } } as never, false)).toEqual({ kind: 'gesture', gesture: { type: 'tap' } });
    expect(interpret({ sysEvent: { eventSource: 1 } } as never, true)).toBeUndefined();
  });
  it('maps scroll boundaries to swipes and list clicks to rows', () => {
    expect(interpret({ textEvent: { eventType: 2 } } as never, false)).toEqual({ kind: 'gesture', gesture: { type: 'down' } });
    expect(interpret({ textEvent: { eventType: 1 } } as never, false)).toEqual({ kind: 'gesture', gesture: { type: 'up' } });
    expect(interpret({ sysEvent: { eventType: 3 } } as never, true)).toEqual({ kind: 'gesture', gesture: { type: 'double' } });
    expect(interpret({ listEvent: { containerName: 'list' } } as never, true)).toEqual({ kind: 'gesture', gesture: { type: 'select', index: 0 } });
    expect(interpret({ listEvent: { currentSelectItemIndex: 2 } } as never, true)).toEqual({ kind: 'gesture', gesture: { type: 'select', index: 2 } });
    expect(interpret({ sysEvent: { eventType: 7 } } as never, false)).toEqual({ kind: 'closed' });
    expect(interpret({ sysEvent: { eventType: 8 } } as never, false)).toBeUndefined();
  });
  it('drops an instant repeat but not a deliberate second gesture', () => {
    const ok = makeDebouncer(120);
    expect(ok({ type: 'tap' }, 0)).toBe(true);
    expect(ok({ type: 'tap' }, 50)).toBe(false);
    expect(ok({ type: 'tap' }, 400)).toBe(true);
    expect(ok({ type: 'down' }, 410)).toBe(true);
  });
});
