import { describe, expect, it } from 'vitest';
import {
  HeadGestureDetector, PoseRecorder, TUNING, validateCalibration,
  type DetectorState, type HeadCalibration, type HeadGesture, type HeadSample,
} from '../src/glasses/headGestures';
import {
  angleDeg, CalibrationWizard, confirmsTap, describeGesture, DETECTOR_STATE_TEXT, failureText, GESTURE_ACTIONS, meterPosition, meterReadout,
  METER_RANGE, mustSuspendHandsFree, NO_DATA_MESSAGE, PAUSE_TEXT, POSE_TEXT, poseAngles, SENSITIVITY_STEPS, sensitivityNote, sensitivityStep, sensitivityValue,
  SIM_INTERVAL_MS, SIM_ORDER, SIM_POSE_LABELS, SIM_POSES, SimulatedHead, steadinessLabel, WIZARD_DEFAULTS, WIZARD_POSES, wizardStatusText,
  type SimPose, type WizardEvent, type WizardStatus,
} from '../src/phone/views/setup';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SIM_CALIBRATION: HeadCalibration = { neutral: SIM_POSES.neutral, right: SIM_POSES.right, up: SIM_POSES.up, createdAt: 0 };

/* ---------- sensitivity ---------- */

describe('sensitivity steps', () => {
  it('cover the detector range in five labelled steps, easy to strict', () => {
    expect(SENSITIVITY_STEPS.map((s) => s.value)).toEqual([0.6, 0.8, 1, 1.2, 1.4]);
    expect(SENSITIVITY_STEPS.every((s) => s.label.length > 0)).toBe(true);
    expect(new Set(SENSITIVITY_STEPS.map((s) => s.label)).size).toBe(5);
  });

  it('round-trips every step through its value', () => {
    SENSITIVITY_STEPS.forEach((step, i) => {
      expect(sensitivityValue(i)).toBe(step.value);
      expect(sensitivityStep(step.value)).toBe(i);
    });
  });

  it('maps a stored value to the nearest step', () => {
    expect(sensitivityStep(0.65)).toBe(0);
    expect(sensitivityStep(0.75)).toBe(1);
    expect(sensitivityStep(1.05)).toBe(2);
    expect(sensitivityStep(1.33)).toBe(4);
    // Outside the range: the nearest end.
    expect(sensitivityStep(0.1)).toBe(0);
    expect(sensitivityStep(9)).toBe(4);
  });

  it('reads garbage as Normal and clamps a step outside the list', () => {
    expect(sensitivityStep(Number.NaN)).toBe(2);
    expect(sensitivityStep(Infinity)).toBe(2);
    expect(sensitivityValue(-3)).toBe(0.6);
    expect(sensitivityValue(99)).toBe(1.4);
    expect(sensitivityValue(1.4)).toBe(0.8);
    expect(sensitivityValue(Number.NaN)).toBe(1);
  });

  it('explains a step as a share of the calibrated pose, matching the detector threshold', () => {
    SENSITIVITY_STEPS.forEach((step, i) => {
      const detector = new HeadGestureDetector(SIM_CALIBRATION, { sensitivity: step.value });
      const share = Math.round(detector.debug.threshold * 100);
      expect(sensitivityNote(i)).toBe(`${step.label}: a gesture needs about ${share}% of your calibrated tilt or look-up.`);
    });
    expect(sensitivityNote(2)).toContain('60%');
  });
});

/* ---------- gestures and the meter ---------- */

describe('gesture descriptions', () => {
  it('says what each gesture would do on a protocol step', () => {
    expect(describeGesture('right')).toBe('Tilt right → next step');
    expect(describeGesture('left')).toBe('Tilt left → previous step');
    expect(describeGesture('up')).toMatch(/^Look up → tap/);
  });

  it('has an entry for every gesture and every detector state', () => {
    const gestures: HeadGesture[] = ['right', 'left', 'up'];
    gestures.forEach((g) => expect(GESTURE_ACTIONS[g].name.length).toBeGreaterThan(0));
    const states: DetectorState[] = ['invalid', 'away', 'idle', 'moving', 'hold', 'settle', 'down'];
    states.forEach((s) => expect(DETECTOR_STATE_TEXT[s].length).toBeGreaterThan(0));
  });
});

describe('meter', () => {
  it('puts neutral in the middle and one calibrated pose at a fixed share of the half-width', () => {
    expect(meterPosition(0)).toBe(50);
    expect(meterPosition(1)).toBeCloseTo(50 + 50 / METER_RANGE);
    expect(meterPosition(-1)).toBeCloseTo(50 - 50 / METER_RANGE);
    expect(meterPosition(0.6)).toBeGreaterThan(50);
    expect(meterPosition(0.6)).toBeLessThan(meterPosition(1));
  });

  it('keeps the dot inside the frame and survives non-numbers', () => {
    expect(meterPosition(10)).toBe(97);
    expect(meterPosition(-10)).toBe(3);
    expect(meterPosition(Number.NaN)).toBe(50);
    expect(meterPosition(Infinity)).toBe(50);
  });

  it('reads tilt and pitch as shares of the calibrated pose, with the threshold', () => {
    expect(meterReadout({ tilt: 0.82, pitch: 0.1, threshold: 0.6 })).toBe('Tilt right 82% · Up 10% · a gesture needs 60%');
    expect(meterReadout({ tilt: -0.5, pitch: -0.25, threshold: 0.84 })).toBe('Tilt left 50% · Down 25% · a gesture needs 84%');
  });
});

describe('angles', () => {
  it('measures the angle between two readings whatever their length', () => {
    expect(angleDeg({ x: 1, y: 0, z: 0 }, { x: 0, y: 2, z: 0 })).toBeCloseTo(90);
    expect(angleDeg({ x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: 9.81 })).toBeCloseTo(0);
    expect(angleDeg({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 })).toBe(0);
  });

  it('reports how far the calibrated poses are from straight ahead', () => {
    const angles = poseAngles(SIM_CALIBRATION);
    expect(angles.right).toBeGreaterThanOrEqual(TUNING.minPoseDeg);
    expect(angles.up).toBeGreaterThanOrEqual(TUNING.minPoseDeg);
    expect(angles).toEqual({ right: 32, up: 40 });
  });
});

/* ---------- simulated motion ---------- */

describe('SimulatedHead', () => {
  it('uses the poses measured on the glasses, and has a label for each', () => {
    expect(SIM_POSES.neutral).toEqual({ x: -0.06, y: -0.05, z: 1.0 });
    expect(SIM_POSES.up).toEqual({ x: 0.54, y: -0.12, z: 0.74 });
    expect(SIM_POSES.right).toEqual({ x: 0.24, y: 0.39, z: 0.86 });
    expect([...SIM_ORDER].sort()).toEqual(Object.keys(SIM_POSES).sort());
    SIM_ORDER.forEach((pose) => expect(SIM_POSE_LABELS[pose].length).toBeGreaterThan(0));
    expect(SIM_INTERVAL_MS).toBe(100);
  });

  it('gives a calibration the detector accepts', () => {
    expect(validateCalibration(SIM_CALIBRATION)).toEqual({ ok: true });
  });

  it('is deterministic for a given random source', () => {
    const a = new SimulatedHead(mulberry32(7));
    const b = new SimulatedHead(mulberry32(7));
    for (let t = 0; t < 1000; t += 100) expect(a.sample(t)).toEqual(b.sample(t));
  });

  it('rests at neutral with small noise, steady enough for the pose recorder', () => {
    const head = new SimulatedHead(mulberry32(1));
    const recorder = new PoseRecorder();
    for (let t = 0; t <= 2000; t += SIM_INTERVAL_MS) {
      const s = head.sample(t);
      expect(s.t).toBe(t);
      expect(Math.abs(s.x - SIM_POSES.neutral.x)).toBeLessThan(0.05);
      recorder.add(s);
    }
    const result = recorder.result();
    expect(result?.steady).toBe(true);
    expect(result!.spread).toBeGreaterThan(0);
    expect(angleDeg(result!.pose, SIM_POSES.neutral)).toBeLessThan(1);
  });

  it('moves to a held pose over a moment and then stays there', () => {
    const head = new SimulatedHead(() => 0.5, 0, 300);
    expect(head.pose).toBe('neutral');
    head.hold('right', 1000);
    expect(head.pose).toBe('right');
    expect(head.sample(1000)).toMatchObject(SIM_POSES.neutral);
    const half = head.sample(1150);
    expect(half.x).toBeCloseTo((SIM_POSES.neutral.x + SIM_POSES.right.x) / 2);
    expect(half.y).toBeCloseTo((SIM_POSES.neutral.y + SIM_POSES.right.y) / 2);
    expect(head.sample(1300)).toMatchObject(SIM_POSES.right);
    expect(head.sample(60_000)).toMatchObject(SIM_POSES.right);
    // A new pose starts from wherever the head is, not from the last pose it was told.
    head.hold('up', 60_000);
    head.hold('neutral', 60_150);
    const back = head.sample(60_150);
    expect(back.x).toBeCloseTo((SIM_POSES.right.x + SIM_POSES.up.x) / 2);
  });

  /** Runs a detector on the simulated head: straight, then `pose` for `holdMs`, then straight again. */
  function tryGesture(pose: SimPose, holdMs: number, seed = 3): { fired: HeadGesture[]; states: Set<DetectorState> } {
    const head = new SimulatedHead(mulberry32(seed));
    const detector = new HeadGestureDetector(SIM_CALIBRATION);
    const fired: HeadGesture[] = [];
    const states = new Set<DetectorState>();
    for (let t = 0; t <= 2000 + holdMs + 2000; t += SIM_INTERVAL_MS) {
      if (t === 2000) head.hold(pose, t);
      if (t === 2000 + holdMs) head.hold('neutral', t);
      const gesture = detector.push(head.sample(t));
      if (gesture) fired.push(gesture);
      states.add(detector.debug.state);
    }
    return { fired, states };
  }

  it('makes each gesture the detector knows when a pose is held for a second', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      expect(tryGesture('right', 1000, seed).fired).toEqual(['right']);
      expect(tryGesture('left', 1000, seed).fired).toEqual(['left']);
      expect(tryGesture('up', 1000, seed).fired).toEqual(['up']);
    }
  });

  it('makes nothing of looking down, or of a pose held as a posture', () => {
    const down = tryGesture('down', 1000);
    expect(down.fired).toEqual([]);
    expect(down.states.has('down')).toBe(true);
    expect(tryGesture('right', 4000).fired).toEqual([]);
    expect(tryGesture('neutral', 1000).fired).toEqual([]);
  });
});

/* ---------- calibration wizard ---------- */

/** A wizard on a simulated head, with one clock for both: samples every 100 ms. */
class Bench {
  readonly head: SimulatedHead;
  readonly wizard: CalibrationWizard;
  readonly events: WizardEvent[] = [];
  t = 0;

  constructor(seed = 11, options?: ConstructorParameters<typeof CalibrationWizard>[1]) {
    this.head = new SimulatedHead(mulberry32(seed));
    this.wizard = new CalibrationWizard(0, options);
  }

  /** Lets `ms` pass with the stream running. Stops early at the first event. */
  run(ms: number, intervalMs = SIM_INTERVAL_MS): WizardEvent | undefined {
    const end = this.t + ms;
    while (this.t < end) {
      this.t += intervalMs;
      const event = this.wizard.sample(this.head.sample(this.t), this.t);
      this.wizard.tick(this.t);
      if (event) {
        this.events.push(event);
        return event;
      }
    }
    return undefined;
  }

  /** Lets `ms` pass with no samples at all. */
  silence(ms: number): void {
    const end = this.t + ms;
    while (this.t < end) {
      this.t += 250;
      this.wizard.tick(this.t);
    }
  }

  status(): WizardStatus {
    return this.wizard.status(this.t);
  }

  /** Start, take the pose, and wait for the automatic capture. */
  take(pose: SimPose): WizardEvent | undefined {
    this.wizard.start(this.t);
    this.head.hold(pose, this.t);
    return this.run(8000);
  }
}

describe('CalibrationWizard', () => {
  it('waits for Start: a head held still before that is never captured', () => {
    const bench = new Bench();
    expect(bench.status()).toMatchObject({ phase: 'idle', step: 0, pose: 'neutral', steadiness: 'none', silent: false, progress: 0 });
    expect(bench.run(3000)).toBeUndefined();
    expect(bench.status()).toMatchObject({ phase: 'idle', step: 0, steadiness: 'steady', progress: 0 });
    expect(bench.status().movementDeg).toBeLessThan(3);
  });

  it('counts down after Start and captures nothing until the countdown is over', () => {
    const bench = new Bench();
    bench.run(500);
    bench.wizard.start(bench.t);
    expect(bench.status()).toMatchObject({ phase: 'ready', countdown: 3 });
    expect(bench.run(1500)).toBeUndefined();
    expect(bench.status()).toMatchObject({ phase: 'ready', countdown: 2 });
    expect(bench.run(1400)).toBeUndefined();
    expect(bench.status()).toMatchObject({ phase: 'ready', countdown: 1 });
    // The head has been still for the whole countdown, but the hold only counts from the start of the recording.
    const event = bench.run(3000);
    expect(event).toEqual({ kind: 'captured', pose: 'neutral' });
    const recorded = bench.t - (500 + WIZARD_DEFAULTS.readyMs);
    expect(recorded).toBeGreaterThanOrEqual(WIZARD_DEFAULTS.steadyMs);
    expect(recorded).toBeLessThanOrEqual(WIZARD_DEFAULTS.steadyMs + 300);
  });

  it('does not capture the head bent over the phone while the countdown is watched', () => {
    const bench = new Bench();
    // Reading the countdown: looking down at the phone, perfectly still.
    bench.head.hold('down', 0);
    bench.run(1000);
    bench.wizard.start(bench.t);
    expect(bench.run(WIZARD_DEFAULTS.readyMs - 100)).toBeUndefined();
    expect(bench.status()).toMatchObject({ phase: 'ready', steadiness: 'steady' });
    // At "0" the wearer looks up, into the pose.
    bench.head.hold('neutral', bench.t);
    expect(bench.run(400)).toBeUndefined();
    expect(bench.status().phase).toBe('recording');
    expect(bench.run(5000)).toEqual({ kind: 'captured', pose: 'neutral' });
    expect(bench.take('right')).toEqual({ kind: 'captured', pose: 'right' });
    expect(bench.take('up')?.kind).toBe('done');
    // Straight ahead is what was stored, not the look down at the phone.
    expect(angleDeg(bench.wizard.calibration!.neutral, SIM_POSES.neutral)).toBeLessThan(1.5);
    expect(angleDeg(SIM_POSES.down, SIM_POSES.neutral)).toBeGreaterThan(20);
  });

  it('never says steady next to a movement figure above the steady limit', () => {
    const bench = new Bench(3);
    const limit = WIZARD_DEFAULTS.maxSpread / (Math.PI / 180);
    const seen = new Set<string>();
    for (const pose of ['right', 'neutral', 'up', 'neutral', 'left', 'neutral'] as const) {
      bench.head.hold(pose, bench.t);
      for (let i = 0; i < 12; i += 1) {
        bench.run(100);
        const { steadiness, movementDeg } = bench.status();
        seen.add(steadiness);
        // The first two readings: no word and no figure yet.
        if (steadiness === 'none') expect(movementDeg).toBeUndefined();
        else if (steadiness === 'moving') expect(movementDeg).toBeGreaterThan(limit);
        else expect(movementDeg).toBeLessThanOrEqual(limit);
      }
    }
    expect([...seen].sort()).toEqual(['moving', 'none', 'steady']);
  });

  it('shows no hold from the countdown when the recording starts', () => {
    const bench = new Bench();
    bench.wizard.start(0);
    bench.run(WIZARD_DEFAULTS.readyMs - 100);
    expect(bench.status()).toMatchObject({ phase: 'ready', steadiness: 'steady', progress: 0 });
    bench.run(300);
    expect(bench.status().phase).toBe('recording');
    expect(bench.status().progress).toBeLessThan(0.5);
    // The button still takes the pose early, from what has been seen since the recording began.
    bench.run(200);
    expect(bench.wizard.capture(bench.t)).toEqual({ kind: 'captured', pose: 'neutral' });
  });

  it('captures a pose once it has been held steady for about a second', () => {
    const bench = new Bench();
    bench.wizard.start(0);
    bench.run(WIZARD_DEFAULTS.readyMs - 100);
    // Still moving into the pose when the recording starts.
    bench.head.hold('up', bench.t);
    bench.run(300);
    const movedAt = bench.t;
    expect(bench.status().phase).toBe('recording');
    expect(bench.status().steadiness).toBe('moving');
    const event = bench.run(5000);
    expect(event).toEqual({ kind: 'captured', pose: 'neutral' });
    const waited = bench.t - movedAt;
    expect(waited).toBeGreaterThanOrEqual(WIZARD_DEFAULTS.steadyMs - 200);
    expect(waited).toBeLessThanOrEqual(WIZARD_DEFAULTS.steadyMs + 600);
  });

  it('shows the hold filling up while recording', () => {
    const bench = new Bench(5, { readyMs: 0 });
    bench.head.hold('right', 0);
    bench.run(600);
    bench.head.hold('neutral', bench.t);
    bench.run(400);
    bench.wizard.start(bench.t);
    const seen: number[] = [];
    for (let i = 0; i < 20 && !bench.run(100); i += 1) seen.push(bench.status().progress);
    expect(bench.events).toEqual([{ kind: 'captured', pose: 'neutral' }]);
    expect(seen.length).toBeGreaterThan(3);
    expect(seen[0]).toBeLessThan(0.6);
    expect(Math.max(...seen)).toBeGreaterThan(0.7);
    seen.forEach((p) => {
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
    });
  });

  it('goes through the three poses and hands back a calibration the detector accepts', () => {
    const bench = new Bench();
    expect(bench.take('neutral')).toEqual({ kind: 'captured', pose: 'neutral' });
    expect(bench.status()).toMatchObject({ phase: 'idle', step: 1, pose: 'right' });
    expect(bench.take('right')).toEqual({ kind: 'captured', pose: 'right' });
    expect(bench.status()).toMatchObject({ phase: 'idle', step: 2, pose: 'up' });
    expect(bench.wizard.angles).toEqual([0, 32]);
    const done = bench.take('up');
    expect(done?.kind).toBe('done');
    expect(bench.wizard.phase).toBe('done');
    expect(bench.wizard.listening).toBe(false);

    const calibration = bench.wizard.calibration!;
    expect(done).toEqual({ kind: 'done', calibration });
    expect(calibration.createdAt).toBe(bench.t);
    expect(validateCalibration(calibration)).toEqual({ ok: true });
    expect(angleDeg(calibration.neutral, SIM_POSES.neutral)).toBeLessThan(1.5);
    expect(angleDeg(calibration.right, SIM_POSES.right)).toBeLessThan(1.5);
    expect(angleDeg(calibration.up, SIM_POSES.up)).toBeLessThan(1.5);
    // Finished: later samples and ticks change nothing.
    expect(bench.run(3000)).toBeUndefined();
    expect(bench.wizard.phase).toBe('done');
  });

  it('does not take straight ahead for a tilt or a look up', () => {
    const bench = new Bench();
    bench.take('neutral');
    bench.wizard.start(bench.t);
    // The wearer has not moved yet (still reading the phone).
    expect(bench.run(6000)).toBeUndefined();
    expect(bench.status()).toMatchObject({ phase: 'recording', step: 1, steadiness: 'close', progress: 0 });
    expect(wizardStatusText(bench.status())).toBe('Too close to straight ahead. Tilt further.');
    expect(bench.wizard.capture(bench.t)).toEqual({ kind: 'refused', reason: 'That is too close to straight ahead. Tilt further, then tap Capture.' });
    // Now the tilt: captured without another Start.
    bench.head.hold('right', bench.t);
    expect(bench.run(4000)).toEqual({ kind: 'captured', pose: 'right' });
  });

  it('rejects poses that cannot make a calibration, says why, and can start over', () => {
    const bench = new Bench();
    bench.take('neutral');
    bench.take('right');
    // The same tilt again where a look up was asked for.
    const event = bench.take('right');
    expect(event?.kind).toBe('failed');
    const reason = (event as { reason: string }).reason;
    expect(reason).toBe('tilt-right and look-up poses point in nearly the same direction');
    expect(bench.wizard.phase).toBe('failed');
    expect(bench.wizard.calibration).toBeUndefined();
    expect(bench.wizard.listening).toBe(false);
    expect(bench.status()).toMatchObject({ phase: 'failed', reason });
    expect(wizardStatusText(bench.status())).toMatch(/Nothing was saved/);
    expect(failureText(reason)).toBe('Tilt-right and look-up poses point in nearly the same direction. Tilt sideways for the one, and lift your chin without tilting for the other.');
    // Nothing happens until the wearer starts over.
    expect(bench.run(3000)).toBeUndefined();
    bench.wizard.start(bench.t);
    expect(bench.wizard.phase).toBe('failed');

    bench.wizard.restart(bench.t);
    expect(bench.status()).toMatchObject({ phase: 'idle', step: 0, reason: '' });
    expect(bench.wizard.angles).toEqual([]);
    bench.take('neutral');
    bench.take('right');
    expect(bench.take('up')?.kind).toBe('done');
  });

  it('rejects a pose that is too far from straight ahead, with the reason from the detector', () => {
    const bench = new Bench(11, { maxSpread: 0.05 });
    bench.take('neutral');
    bench.take('right');
    bench.wizard.start(bench.t);
    // Head tipped far back: the reading is nearly horizontal.
    const far = { x: 0.99, y: 0, z: 0.1 };
    let event: WizardEvent | undefined;
    for (let i = 0; i < 80 && !event; i += 1) {
      bench.t += 100;
      event = bench.wizard.sample({ ...far, t: bench.t }, bench.t);
    }
    expect(event?.kind).toBe('failed');
    expect((event as { reason: string }).reason).toMatch(/^look-up pose is too far from neutral \(\d+°, at most 75°\)$/);
  });

  it('says so when no motion data arrives, before and after Start', () => {
    const bench = new Bench();
    bench.silence(WIZARD_DEFAULTS.noDataMs - 500);
    expect(bench.status().silent).toBe(false);
    bench.silence(500);
    expect(bench.status()).toMatchObject({ phase: 'idle', silent: true, steadiness: 'none' });
    expect(wizardStatusText(bench.status())).toBe('Waiting for motion data.');
    expect(steadinessLabel(bench.status())).toBe('No data');
    expect(NO_DATA_MESSAGE).toBe('No motion data from the glasses. Wear them, keep the app open on the glasses, and try again.');

    // "Try again" gets a full wait, then falls back to idle with the message.
    bench.wizard.start(bench.t);
    expect(bench.status()).toMatchObject({ phase: 'ready', silent: false });
    bench.silence(WIZARD_DEFAULTS.noDataMs - 250);
    expect(bench.status().silent).toBe(false);
    expect(bench.status().phase).toBe('recording');
    bench.silence(250);
    expect(bench.status()).toMatchObject({ phase: 'idle', silent: true, step: 0 });

    // The stream comes back: the message goes away by itself.
    bench.run(300);
    expect(bench.status()).toMatchObject({ phase: 'idle', silent: false });
  });

  it('times out when the stream stops in the middle of a pose, and keeps the poses already taken', () => {
    const bench = new Bench();
    bench.take('neutral');
    bench.wizard.start(bench.t);
    bench.head.hold('right', bench.t);
    bench.run(WIZARD_DEFAULTS.readyMs - 1000);
    bench.silence(WIZARD_DEFAULTS.noDataMs);
    expect(bench.status()).toMatchObject({ phase: 'idle', step: 1, silent: true });
    // Samples from before the silence do not count toward the next hold.
    bench.wizard.start(bench.t);
    bench.run(WIZARD_DEFAULTS.readyMs - 100);
    expect(bench.run(4000)).toEqual({ kind: 'captured', pose: 'right' });
    expect(bench.wizard.angles).toEqual([0, 32]);
  });

  it('treats a refused stream like a silent one', () => {
    const bench = new Bench();
    bench.wizard.start(0);
    bench.wizard.noData();
    expect(bench.status()).toMatchObject({ phase: 'idle', silent: true });
    // Not while finished or paused.
    bench.wizard.pause();
    bench.wizard.noData();
    expect(bench.wizard.phase).toBe('paused');
  });

  it('captures by hand: refuses before Start, while moving and without data, takes a held pose early', () => {
    const bench = new Bench(11, { readyMs: 500 });
    expect(bench.wizard.capture(0)).toEqual({ kind: 'refused', reason: 'Tap Start first, then hold the pose.' });
    bench.wizard.start(0);
    expect(bench.wizard.capture(100)).toEqual({ kind: 'refused', reason: 'Tap Start first, then hold the pose.' });
    bench.t = 600;
    expect(bench.wizard.capture(bench.t).kind).toBe('refused');
    expect((bench.wizard.capture(bench.t) as { reason: string }).reason).toMatch(/^No motion data yet/);

    // Moving: three samples on the way from one pose to another.
    bench.head.hold('up', bench.t);
    bench.run(300);
    expect(bench.wizard.capture(bench.t)).toEqual({ kind: 'refused', reason: 'Too much movement. Hold the pose still, then tap Capture.' });
    expect(bench.status().step).toBe(0);

    // Held for half a second: not enough for the automatic capture, enough for the button.
    bench.head.hold('neutral', bench.t);
    bench.run(300);
    expect(bench.run(500)).toBeUndefined();
    expect(bench.wizard.capture(bench.t)).toEqual({ kind: 'captured', pose: 'neutral' });
    expect(bench.status()).toMatchObject({ phase: 'idle', step: 1 });

    // Stale data: the stream stopped a while ago.
    bench.wizard.start(bench.t);
    bench.head.hold('right', bench.t);
    bench.run(1000);
    bench.t += TUNING.gapMs + 100;
    expect((bench.wizard.capture(bench.t) as { reason: string }).reason).toMatch(/^No motion data yet/);
  });

  it('retries a pose from the countdown, and goes back to redo the previous one', () => {
    const bench = new Bench();
    bench.take('neutral');
    bench.wizard.start(bench.t);
    bench.run(WIZARD_DEFAULTS.readyMs + 300);
    expect(bench.status().phase).toBe('recording');
    bench.wizard.retry(bench.t);
    expect(bench.status()).toMatchObject({ phase: 'ready', step: 1, countdown: 3, steadiness: 'none' });
    // Retry and Back do nothing where they make no sense.
    bench.wizard.back(bench.t);
    expect(bench.status()).toMatchObject({ phase: 'ready', step: 1 });
    bench.head.hold('right', bench.t);
    expect(bench.run(8000)).toEqual({ kind: 'captured', pose: 'right' });
    bench.wizard.retry(bench.t);
    expect(bench.status()).toMatchObject({ phase: 'idle', step: 2 });

    bench.wizard.back(bench.t);
    expect(bench.status()).toMatchObject({ phase: 'idle', step: 1, pose: 'right' });
    expect(bench.wizard.angles).toEqual([0]);
    bench.wizard.back(bench.t);
    bench.wizard.back(bench.t);
    expect(bench.status()).toMatchObject({ phase: 'idle', step: 0, pose: 'neutral' });
    expect(bench.take('neutral')).toEqual({ kind: 'captured', pose: 'neutral' });
    expect(bench.take('right')).toEqual({ kind: 'captured', pose: 'right' });
    expect(bench.take('up')?.kind).toBe('done');
  });

  it('pauses when the tab is left and resumes at the same pose', () => {
    const bench = new Bench();
    bench.take('neutral');
    bench.wizard.start(bench.t);
    bench.run(500);
    bench.wizard.pause();
    expect(bench.wizard.phase).toBe('paused');
    expect(bench.wizard.listening).toBe(false);
    expect(wizardStatusText(bench.status())).toMatch(/^Paused\. The poses taken so far are kept\.$/);
    // Whatever arrives while paused is ignored, and a long pause is not "no data".
    bench.head.hold('right', bench.t);
    expect(bench.run(5000)).toBeUndefined();
    bench.silence(10_000);
    expect(bench.status()).toMatchObject({ phase: 'paused', step: 1, silent: false });
    bench.wizard.start(bench.t);
    expect(bench.wizard.phase).toBe('paused');

    bench.wizard.resume(bench.t);
    expect(bench.status()).toMatchObject({ phase: 'idle', step: 1, silent: false });
    expect(bench.take('right')).toEqual({ kind: 'captured', pose: 'right' });
    expect(bench.take('up')?.kind).toBe('done');
    // Pause and resume leave a finished wizard alone.
    bench.wizard.pause();
    bench.wizard.resume(bench.t);
    expect(bench.wizard.phase).toBe('done');
  });

  it('works on a slow, jittery stream and ignores broken samples', () => {
    const bench = new Bench(21);
    bench.wizard.start(0);
    const rng = mulberry32(4);
    let event: WizardEvent | undefined;
    while (!event && bench.t < 20_000) {
      bench.t += 400 + Math.round(200 * rng()); // about 2 Hz
      expect(bench.wizard.sample({ x: Number.NaN, y: 0, z: 1, t: bench.t }, bench.t)).toBeUndefined();
      event = bench.wizard.sample(bench.head.sample(bench.t), bench.t);
    }
    expect(event).toEqual({ kind: 'captured', pose: 'neutral' });
    expect(bench.t).toBeLessThan(WIZARD_DEFAULTS.readyMs + 4000);
  });

  it('forgets the hold when the stream pauses or its clock jumps back', () => {
    const bench = new Bench(11, { readyMs: 0 });
    bench.wizard.start(0);
    // Three samples, then a gap longer than the detector's own gap limit.
    for (const t of [100, 200, 300]) bench.wizard.sample(bench.head.sample(t), t);
    const later = 300 + TUNING.gapMs + 200;
    expect(bench.wizard.sample(bench.head.sample(later), later)).toBeUndefined();
    expect(bench.wizard.status(later).steadiness).toBe('none');
    // A sample stamped earlier than the last one starts the window again too.
    for (const t of [later + 100, later + 200]) bench.wizard.sample(bench.head.sample(t), t);
    expect(bench.wizard.status(later + 200).steadiness).toBe('steady');
    bench.wizard.sample(bench.head.sample(50), later + 300);
    expect(bench.wizard.status(later + 300).steadiness).toBe('none');
  });

  it('has an instruction for every pose, in the order they are taken', () => {
    expect(WIZARD_POSES).toEqual(['neutral', 'right', 'up']);
    expect(POSE_TEXT.neutral.instruction).toBe('Look straight ahead, as you would at the bench');
    expect(POSE_TEXT.right.instruction).toBe('Tilt your head toward your right shoulder and hold');
    expect(POSE_TEXT.up.instruction).toBe('Look up a little and hold');
    WIZARD_POSES.forEach((pose) => expect(POSE_TEXT[pose].detail.length).toBeGreaterThan(20));
  });
});

describe('wizard texts', () => {
  const base: WizardStatus = {
    phase: 'idle', step: 0, pose: 'neutral', countdown: 0, steadiness: 'none', progress: 0, movementDeg: undefined, silent: false, reason: '',
  };

  it('has a status line for every phase and steadiness', () => {
    expect(wizardStatusText(base)).toBe('Waiting for motion data…');
    expect(wizardStatusText({ ...base, steadiness: 'steady' })).toMatch(/Tap Start/);
    expect(wizardStatusText({ ...base, phase: 'ready', countdown: 2 })).toBe('Get into the pose. Recording starts in 2…');
    expect(wizardStatusText({ ...base, phase: 'recording' })).toMatch(/Waiting for motion data/);
    expect(wizardStatusText({ ...base, phase: 'recording', steadiness: 'moving' })).toMatch(/hold still/);
    expect(wizardStatusText({ ...base, phase: 'recording', steadiness: 'steady' })).toMatch(/Keep holding/);
    expect(wizardStatusText({ ...base, phase: 'recording', steadiness: 'close', pose: 'up', step: 2 })).toBe('Too close to straight ahead. Look up further.');
    expect(wizardStatusText({ ...base, phase: 'paused' })).toMatch(/Paused/);
    expect(wizardStatusText({ ...base, phase: 'done' })).toMatch(/saved/);
  });

  it('names the steadiness in a word', () => {
    expect(steadinessLabel(base)).toBe('Waiting');
    expect(steadinessLabel({ ...base, phase: 'ready', countdown: 3, steadiness: 'steady' })).toBe('Starts in 3');
    expect(steadinessLabel({ ...base, phase: 'recording', steadiness: 'moving' })).toBe('Moving');
    expect(steadinessLabel({ ...base, phase: 'recording', steadiness: 'close' })).toBe('Too close');
    expect(steadinessLabel({ ...base, phase: 'recording', steadiness: 'steady' })).toBe('Steady');
    expect(steadinessLabel({ ...base, silent: true, steadiness: 'steady' })).toBe('No data');
  });

  it('turns a rejection reason into a sentence', () => {
    expect(failureText('tilt-right pose is too close to neutral (8°, need at least 12°)'))
      .toBe('Tilt-right pose is too close to neutral (8°, need at least 12°). Move further for that pose.');
    expect(failureText('look-up pose is too far from neutral (80°, at most 75°)'))
      .toBe('Look-up pose is too far from neutral (80°, at most 75°). A smaller movement is enough.');
    expect(failureText('look-up pose and neutral differ in magnitude: the head was moving, or this is not a gravity vector'))
      .toMatch(/^Look-up pose and neutral differ in magnitude.*vector\. Hold each pose still while it is recorded\.$/);
    expect(failureText('already a sentence.')).toBe('Already a sentence.');
    expect(failureText('  ')).toBe('These poses cannot be used.');
  });

  it('feeds real samples through to a status the page can show', () => {
    const samples: HeadSample[] = [0, 100, 200, 300, 400].map((t) => ({ ...SIM_POSES.neutral, t }));
    const wizard = new CalibrationWizard(0);
    samples.forEach((s) => wizard.sample(s, s.t));
    const status = wizard.status(400);
    expect(status.movementDeg).toBeCloseTo(0);
    expect(status.steadiness).toBe('steady');
  });
});

/* ---------- guards in the view ---------- */

describe('two-step remove', () => {
  it('takes a second tap as the confirmation only after a moment and within four seconds', () => {
    expect(confirmsTap(undefined, 1000)).toBe(false);
    // A double tap or a bouncing touch.
    expect(confirmsTap(1000, 1000)).toBe(false);
    expect(confirmsTap(1000, 1150)).toBe(false);
    expect(confirmsTap(1000, 1499)).toBe(false);
    expect(confirmsTap(1000, 1500)).toBe(true);
    expect(confirmsTap(1000, 4500)).toBe(true);
    expect(confirmsTap(1000, 5001)).toBe(false);
    // A clock that went backwards confirms nothing.
    expect(confirmsTap(1000, 400)).toBe(false);
  });
});

describe('hands-free during a calibration', () => {
  const on = { handsFree: true, headCalibration: SIM_CALIBRATION };

  it('is suspended exactly while poses are taken from the real glasses that would act on them', () => {
    const wizard = new CalibrationWizard(0);
    expect(mustSuspendHandsFree(wizard, true, on)).toBe(true);
    wizard.start(0);
    expect(mustSuspendHandsFree(wizard, true, on)).toBe(true);
    // Nothing to protect: no wizard, simulated motion, hands-free off, or no calibration to act on.
    expect(mustSuspendHandsFree(undefined, true, on)).toBe(false);
    expect(mustSuspendHandsFree(wizard, false, on)).toBe(false);
    expect(mustSuspendHandsFree(wizard, true, { ...on, handsFree: false })).toBe(false);
    expect(mustSuspendHandsFree(wizard, true, { handsFree: true })).toBe(false);
    // Not while the wizard is paused: the wearer has left and is not posing.
    wizard.pause();
    expect(mustSuspendHandsFree(wizard, true, on)).toBe(false);
  });

  it('says why a calibration is paused', () => {
    expect(PAUSE_TEXT.left).toMatch(/left this tab/);
    expect(PAUSE_TEXT.idle).toMatch(/three minutes/);
    expect(PAUSE_TEXT.idle).toMatch(/battery/);
    Object.values(PAUSE_TEXT).forEach((text) => expect(text).toMatch(/poses taken so far are kept/));
  });
});
