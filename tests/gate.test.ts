import { describe, expect, it } from 'vitest';
import { initialState, normalize, reduceGesture } from '../src/core/app';
import { protocolFromSource } from '../src/core/parse';
import { createGestureGate } from '../src/glasses/gate';
import { restoreSnapshot, takeSnapshot } from '../src/snapshot';

describe('gesture gate', () => {
  it('drops the echo of a tap but keeps the next deliberate tap', () => {
    const gate = createGestureGate();
    expect(gate.accept({ type: 'tap' }, 1000)).toBe(true);
    expect(gate.accept({ type: 'tap' }, 1070)).toBe(false); // firmware echo, 50-100 ms later
    expect(gate.accept({ type: 'tap' }, 1150)).toBe(false);
    expect(gate.accept({ type: 'tap' }, 1260)).toBe(true);
  });

  it('never silences a steady stream: only accepted gestures restart the quiet period', () => {
    const gate = createGestureGate();
    const kept = [0, 100, 200, 300, 400, 500, 600].map((t) => gate.accept({ type: 'tap' }, t));
    expect(kept).toEqual([true, false, true, false, true, false, true]);
  });

  it('counts five separate rinses as five', () => {
    const gate = createGestureGate();
    let count = 0;
    for (let i = 0; i < 5; i++) {
      if (gate.accept({ type: 'tap' }, i * 4000)) count++;
      if (gate.accept({ type: 'tap' }, i * 4000 + 80)) count++; // each with its echo
    }
    expect(count).toBe(5);
  });

  it('treats a doubled double-tap as one, so it cannot walk two levels up', () => {
    const gate = createGestureGate();
    expect(gate.accept({ type: 'double' }, 0)).toBe(true);
    expect(gate.accept({ type: 'double' }, 90)).toBe(false);
    expect(gate.accept({ type: 'double' }, 500)).toBe(false);
    expect(gate.accept({ type: 'double' }, 700)).toBe(true);
  });

  it('ignores a stray swipe right after a tap, and echoes of a swipe', () => {
    const gate = createGestureGate();
    expect(gate.accept({ type: 'tap' }, 0)).toBe(true);
    expect(gate.accept({ type: 'down' }, 100)).toBe(false);
    expect(gate.accept({ type: 'down' }, 400)).toBe(true);
    expect(gate.accept({ type: 'down' }, 500)).toBe(false);
    expect(gate.accept({ type: 'up' }, 520)).toBe(true); // the other direction is a different gesture
  });

  it('keeps different list rows apart', () => {
    const gate = createGestureGate();
    expect(gate.accept({ type: 'select', index: 1 }, 0)).toBe(true);
    expect(gate.accept({ type: 'select', index: 1 }, 60)).toBe(false);
    expect(gate.accept({ type: 'select', index: 2 }, 80)).toBe(true);
  });
});

describe('snapshot', () => {
  it('carries a running protocol across a page boundary as plain JSON', () => {
    let state = normalize(initialState([protocolFromSource('# T\n1. Wait 10 min\n2. End', 5, { id: 'p' })]));
    state = reduceGesture({ ...state, screen: { kind: 'menu', protocolId: 'p' } }, { type: 'select', index: 0 }, 1000);
    state = reduceGesture(state, { type: 'tap' }, 2000);
    const wire = JSON.parse(JSON.stringify(takeSnapshot(state, 3000)));
    const back = restoreSnapshot(wire)!;
    expect(back.savedAt).toBe(3000);
    const restored = normalize(back.state);
    expect(restored.runs.p.timers[0]).toMatchObject({ status: 'running', endsAt: 602_000 });
    expect(restored.protocols[0].steps).toHaveLength(2);
    expect(restored.screen).toEqual(state.screen);
  });

  it('rejects things that are not snapshots', () => {
    for (const junk of [null, 5, 'x', {}, { savedAt: 1 }, { savedAt: 1, protocols: 'no', rest: {} }]) {
      expect(restoreSnapshot(junk)).toBeUndefined();
    }
  });
});

describe('wiring-9: a double-tap that the firmware reports after its own first tap', () => {
  it('passes the gate (it is a real double-tap), and the wiring takes the tap back before applying it', async () => {
    const { createTapUndo, TAKE_BACK_MS } = await import('../src/glasses/guard');
    const gate = createGestureGate();
    const undo = createTapUndo<ReturnType<typeof normalize>>();
    let state = normalize(initialState([protocolFromSource('# T\n1. First\n2. Second\n3. Third', 5, { id: 'p' })]));
    state = reduceGesture({ ...state, screen: { kind: 'menu', protocolId: 'p' } }, { type: 'select', index: 0 }, 1000); // Start
    expect(state.screen.kind).toBe('step');

    /** The gesture path of main.ts, without the bridge. */
    const feed = (gesture: { type: 'tap' } | { type: 'double' }, at: number): void => {
      if (!gate.accept(gesture, at)) return;
      if (gesture.type === 'double') state = undo.takeBack('double', state, at) ?? state;
      const next = reduceGesture(state, gesture, at);
      undo.note(gesture, state, next, at);
      state = next;
    };

    for (const gap of [100, 250, 450]) {
      const before = state;
      const t = 10_000 + gap * 100;
      feed({ type: 'tap' }, t);
      feed({ type: 'tap' }, t + 70); // echo of the tap
      expect(state.runs.p.done[0]).toBeDefined();
      feed({ type: 'double' }, t + gap);
      feed({ type: 'double' }, t + gap + 80); // echo of the double-tap
      // Before the fix: menu open, step 1 checked off, "Resume" on step 2.
      expect(state.screen.kind).toBe('menu');
      expect(state.runs.p).toEqual(before.runs.p);
      state = before;
    }

    // A tap, and a double-tap well after it, are two gestures: the check-off stays.
    feed({ type: 'tap' }, 100_000);
    feed({ type: 'double' }, 100_000 + TAKE_BACK_MS.double + 100);
    expect(state.screen.kind).toBe('menu');
    expect(state.runs.p.done[0]).toBeDefined();
  });
});
