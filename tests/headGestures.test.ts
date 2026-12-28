import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OPTIONS, HeadGestureDetector, PoseRecorder, TUNING, toHeadSample, validateCalibration,
  type DetectorOptions, type HeadCalibration, type HeadGesture, type HeadSample, type Vec3,
} from '../src/glasses/headGestures';

// ---------------------------------------------------------------------------------------------
// A synthetic head. Poses are given in degrees of roll (right ear down is positive) and pitch
// (looking up is positive) and turned into the gravity vector an accelerometer would report, so
// the tests describe head movements and never use the detector's own geometry to build inputs.
// ---------------------------------------------------------------------------------------------

const DEG = Math.PI / 180;
/** The glasses never sit level: the resting reading has a few degrees of pitch and roll. */
const SEAT = { roll: -3, pitch: -4 };

function head(roll: number, pitch: number): Vec3 {
  const r = (roll + SEAT.roll) * DEG;
  const p = (pitch + SEAT.pitch) * DEG;
  return { x: Math.sin(p) * Math.cos(r), y: Math.sin(r), z: Math.cos(p) * Math.cos(r) };
}

/** The wearer's poses: a right tilt that lifts the chin 10°, and a look up with a little roll. */
const RIGHT: [number, number] = [25, 10];
const UP: [number, number] = [-3, 35];
const CALIBRATION: HeadCalibration = { neutral: head(0, 0), right: head(...RIGHT), up: head(...UP), createdAt: 0 };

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

function gaussian(rng: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
}

/** A head movement: [roll, pitch] in degrees at time t. */
interface Motion {
  at: (t: number) => [number, number];
  durationMs: number;
}

/** Starts at neutral; each step moves in a straight line to [roll, pitch] over its duration. */
function path(...steps: Array<[durationMs: number, roll: number, pitch: number]>): Motion {
  const keys: Array<[number, number, number]> = [[0, 0, 0]];
  let t = 0;
  for (const [duration, roll, pitch] of steps) {
    t += duration;
    keys.push([t, roll, pitch]);
  }
  return {
    durationMs: t,
    at: (time) => {
      for (let i = 1; i < keys.length; i += 1) {
        const [t1, r1, p1] = keys[i];
        if (time <= t1) {
          const [t0, r0, p0] = keys[i - 1];
          const f = t1 === t0 ? 1 : (time - t0) / (t1 - t0);
          return [r0 + (r1 - r0) * f, p0 + (p1 - p0) * f];
        }
      }
      const last = keys[keys.length - 1];
      return [last[1], last[2]];
    },
  };
}

interface Rate {
  /** Samples per second, with 15% jitter on every interval. */
  hz?: number;
  /** Instead: intervals anywhere between 60 and 300 ms. */
  irregular?: boolean;
}

interface StreamOptions extends Rate {
  /** Standard deviation of the noise on each axis, in g. Measured at rest: 0.005-0.009. */
  noise?: number;
  seed?: number;
  /** Acceleration added on top of gravity (a shake, walking), in g. */
  disturb?: (t: number) => Vec3;
  startAt?: number;
}

function stream(motion: Motion, options: StreamOptions = {}): HeadSample[] {
  const rng = mulberry32(options.seed ?? 1);
  const noise = options.noise ?? 0.008;
  const samples: HeadSample[] = [];
  for (let t = 0; t <= motion.durationMs;) {
    const v = head(...motion.at(t));
    const extra = options.disturb?.(t) ?? { x: 0, y: 0, z: 0 };
    samples.push({
      t: (options.startAt ?? 0) + t,
      x: v.x + extra.x + noise * gaussian(rng),
      y: v.y + extra.y + noise * gaussian(rng),
      z: v.z + extra.z + noise * gaussian(rng),
    });
    t += options.irregular ? 60 + 240 * rng() : (1000 / (options.hz ?? 10)) * (0.85 + 0.3 * rng());
  }
  return samples;
}

interface Fired {
  t: number;
  gesture: HeadGesture;
}

function run(detector: HeadGestureDetector, samples: HeadSample[]): Fired[] {
  const fired: Fired[] = [];
  for (const sample of samples) {
    const gesture = detector.push(sample);
    if (gesture) fired.push({ t: sample.t, gesture });
  }
  return fired;
}

function detect(samples: HeadSample[], options?: DetectorOptions, calibration = CALIBRATION): HeadGesture[] {
  return run(new HeadGestureDetector(calibration, options), samples).map((f) => f.gesture);
}

/** Out to a pose, hold, and back, with rest before and after. */
function excursion(roll: number, pitch: number, holdMs = 1000, moveMs = 300): Motion {
  return path([1500, 0, 0], [moveMs, roll, pitch], [holdMs, roll, pitch], [moveMs, 0, 0], [2000, 0, 0]);
}

const RATES: Array<[string, Rate]> = [['10 Hz', { hz: 10 }], ['5 Hz', { hz: 5 }], ['irregular spacing', { irregular: true }]];
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

describe.each(RATES)('gestures at %s', (_name, rate) => {
  const each = (motion: Motion, check: (gestures: HeadGesture[], seed: number) => void, extra: StreamOptions = {}) => {
    for (const seed of SEEDS) check(detect(stream(motion, { ...rate, ...extra, seed })), seed);
  };

  it('fires right once for a tilt to the right shoulder and back', () => {
    each(excursion(...RIGHT), (gestures) => expect(gestures).toEqual(['right']));
  });

  it('fires left once, whatever the chin does on that side', () => {
    // Nobody has measured a left tilt on the glasses: mirror image, pure roll and point reflection.
    for (const chin of [10, 0, -10]) {
      each(excursion(-25, chin), (gestures) => expect(gestures).toEqual(['left']));
    }
  });

  it('fires up once for a look up and back', () => {
    each(excursion(...UP), (gestures) => expect(gestures).toEqual(['up']));
  });

  it('fires nothing for a minute of noise at rest', () => {
    each(path([60_000, 0, 0]), (gestures) => expect(gestures).toEqual([]), { noise: 0.02 });
  });

  it('fires nothing for a slow drift into a tilted posture, or for leaving it', () => {
    const drift = path([2000, 0, 0], [30_000, 20, 5], [10_000, 20, 5], [500, 0, 0], [5000, 0, 0]);
    each(drift, (gestures) => expect(gestures).toEqual([]));
  });

  it('fires nothing for looking down and staying down, tilts included', () => {
    const bench = path(
      [1500, 0, 0], [500, 0, -28], [6000, 0, -28],
      [300, 25, -18], [1000, 25, -18], [300, 0, -28], [3000, 0, -28],
      [300, -25, -28], [1000, -25, -28], [300, 0, -28], [8000, 0, -28],
      [500, 0, 0], [3000, 0, 0],
    );
    each(bench, (gestures) => expect(gestures).toEqual([]));
  });

  it('fires nothing for a twitch', () => {
    for (const [roll, pitch] of [RIGHT, UP, [-25, 0]]) {
      each(excursion(roll, pitch, 100, 150), (gestures) => expect(gestures).toEqual([]));
    }
  });

  it('fires nothing for a posture that is held, not even when it ends', () => {
    for (const [roll, pitch] of [RIGHT, UP]) {
      const held = path([1500, 0, 0], [300, roll, pitch], [6000, roll, pitch], [300, 0, 0], [3000, 0, 0]);
      each(held, (gestures) => expect(gestures).toEqual([]));
    }
  });

  it('is ready again once a held posture has ended', () => {
    const [roll, pitch] = RIGHT;
    const heldThenGesture = path(
      [1500, 0, 0], [300, roll, pitch], [6000, roll, pitch], [300, 0, 0], [2000, 0, 0],
      [300, roll, pitch], [1000, roll, pitch], [300, 0, 0], [2000, 0, 0],
    );
    each(heldThenGesture, (gestures) => expect(gestures).toEqual(['right']));
  });

  it('fires nothing for a head shake', () => {
    // Measured on hardware: a shake swings x and y by about ±0.5 g at 2 Hz and leaves z alone.
    const still = path([6000, 0, 0]);
    const window = (t: number): number => (t > 1500 && t < 4500 ? 1 : 0);
    for (const phase of [0, Math.PI / 2, Math.PI]) {
      const disturb = (t: number): Vec3 => ({
        x: 0.5 * window(t) * Math.sin(2 * Math.PI * 2 * (t / 1000)),
        y: 0.5 * window(t) * Math.sin(2 * Math.PI * 2 * (t / 1000) + phase),
        z: 0,
      });
      each(still, (gestures) => expect(gestures).toEqual([]), { disturb });
    }
  });

  it('fires nothing for the head rocking from side to side or nodding, fast or slow', () => {
    for (const hz of [2, 1, 0.5]) {
      const swing = (t: number): number => (t > 1500 && t < 7500 ? Math.sin(2 * Math.PI * hz * ((t - 1500) / 1000)) : 0);
      const rocking: Motion = { durationMs: 9500, at: (t) => [25 * swing(t), 0] };
      const nodding: Motion = { durationMs: 9500, at: (t) => [0, 35 * swing(t)] };
      each(rocking, (gestures) => expect(gestures).toEqual([]));
      each(nodding, (gestures) => expect(gestures).toEqual([]));
    }
  });

  it('fires nothing for a tilt while the head also moves the other way', () => {
    const tilt = excursion(...RIGHT);
    const wobbling: Motion = {
      durationMs: tilt.durationMs,
      at: (t) => {
        const [roll, pitch] = tilt.at(t);
        return [roll, pitch + 22 * Math.sin(2 * Math.PI * 1.5 * (t / 1000))];
      },
    };
    each(wobbling, (gestures) => expect(gestures).toEqual([]));
  });

  it('fires nothing for a diagonal movement', () => {
    each(excursion(22, 30), (gestures) => expect(gestures).toEqual([]));
    each(excursion(-22, 30), (gestures) => expect(gestures).toEqual([]));
  });

  it('fires nothing for a tilt made while bouncing along (walking)', () => {
    const disturb = (t: number): Vec3 => ({ x: 0, y: 0, z: 0.4 * Math.sin(2 * Math.PI * 2 * (t / 1000)) });
    each(excursion(...RIGHT), (gestures) => expect(gestures).toEqual([]), { disturb });
  });

  it('fires nothing for looking up at a shelf and then straight down at the bench', () => {
    const shelfThenBench = path([1500, 0, 0], [300, -3, 35], [1000, -3, 35], [450, 0, -28], [4000, 0, -28], [500, 0, 0], [3000, 0, 0]);
    each(shelfThenBench, (gestures) => expect(gestures).toEqual([]));
  });

  it('fires nothing for glancing up from the bench at the display and back', () => {
    const glance = path(
      [1500, 0, 0], [500, 0, -28], [20_000, 0, -28],
      [400, 0, 0], [1200, 0, 0], [400, 0, -28], [5000, 0, -28],
      [400, 0, 2], [1200, 0, 2], [400, 0, -28], [3000, 0, -28],
    );
    each(glance, (gestures) => expect(gestures).toEqual([]));
  });

  it('still works after a long look down', () => {
    const benchThenNext = path(
      [1500, 0, 0], [500, 0, -28], [20_000, 0, -28], [500, 0, 0], [1500, 0, 0],
      [300, ...RIGHT], [1000, ...RIGHT], [300, 0, 0], [2000, 0, 0],
    );
    each(benchThenNext, (gestures) => expect(gestures).toEqual(['right']));
  });

  it('blocks a second gesture inside the cooldown and allows one after it', () => {
    const [roll, pitch] = RIGHT;
    const three = path(
      [1500, 0, 0], [300, roll, pitch], [1000, roll, pitch], [300, 0, 0],
      [700, 0, 0], [300, roll, pitch], [1000, roll, pitch], [300, 0, 0],
      [2500, 0, 0], [300, roll, pitch], [1000, roll, pitch], [300, 0, 0], [2000, 0, 0],
    );
    for (const seed of SEEDS) {
      const samples = stream(three, { ...rate, seed });
      const fired = run(new HeadGestureDetector(CALIBRATION), samples);
      expect(fired.map((f) => f.gesture)).toEqual(['right', 'right']);
      // The first excursion ends at 3.1 s, the second at 5.4 s and the third at 9.5 s.
      expect(fired[0].t).toBeGreaterThan(3100 - 300);
      expect(fired[0].t).toBeLessThan(4200);
      expect(fired[1].t).toBeGreaterThan(9500 - 300);
      expect(detect(samples, { cooldownMs: 0 })).toEqual(['right', 'right', 'right']);
    }
  });
});

describe('when a gesture fires', () => {
  it('fires on the return, never during the hold', () => {
    for (const seed of SEEDS) {
      // Out at 1.5-1.8 s, held until 2.8 s, back by 3.1 s.
      const fired = run(new HeadGestureDetector(CALIBRATION), stream(excursion(...UP), { seed }));
      expect(fired).toHaveLength(1);
      expect(fired[0].t).toBeGreaterThan(2800 + TUNING.settleMs);
      expect(fired[0].t).toBeLessThan(3100 + TUNING.settleMs + 250);
    }
  });

  it('is cancelled by a bump or a tap on the temple during the gesture', () => {
    // On hardware a tap on the touch bar shows up as a one-sample spike of up to 2.4 g.
    const samples = stream(excursion(...RIGHT));
    const spikeAt = (at: number): HeadSample[] => {
      const index = samples.findIndex((s) => s.t >= at);
      return samples.map((s, i) => (i === index ? { t: s.t, x: s.x * 1.7, y: s.y * 1.7, z: s.z * 1.7 } : s));
    };
    expect(detect(spikeAt(500))).toEqual(['right']);
    expect(detect(spikeAt(1450))).toEqual([]);
    expect(detect(spikeAt(2300))).toEqual([]);
    expect(detect(spikeAt(3150))).toEqual([]);
  });

  it('needs the hold to last holdMs', () => {
    const short = stream(excursion(...RIGHT, 150, 200));
    expect(detect(short)).toEqual([]);
    expect(detect(short, { holdMs: 100 })).toEqual(['right']);
  });

  it('needs the round trip to finish inside maxGestureMs', () => {
    const long = stream(excursion(...RIGHT, 2600));
    expect(detect(long)).toEqual([]);
    expect(detect(long, { maxGestureMs: 4000 })).toEqual(['right']);
  });
});

describe('random head movement', () => {
  it('only ever fires with the head back at neutral, and never twice inside the cooldown', () => {
    let total = 0;
    for (let seed = 1; seed <= 60; seed += 1) {
      const rng = mulberry32(seed * 7919);
      const steps: Array<[number, number, number]> = [[1000, 0, 0]];
      for (let i = 0; i < 60; i += 1) {
        // Mostly small postures, sometimes a big move, sometimes back to neutral.
        const kind = rng();
        const size = kind < 0.5 ? 0.3 : 1.3;
        const target: [number, number] = kind > 0.8 ? [0, 0] : [50 * size * (rng() - 0.5), 60 * size * (rng() - 0.5)];
        steps.push([150 + 600 * rng(), ...target], [1500 * rng() * rng(), ...target]);
      }
      const detector = new HeadGestureDetector(CALIBRATION);
      let lastFire = -Infinity;
      for (const sample of stream(path(...steps), { seed, irregular: seed % 3 === 0, hz: seed % 3 === 1 ? 5 : 10 })) {
        const gesture = detector.push(sample);
        if (!gesture) continue;
        total += 1;
        expect(Math.hypot(detector.debug.tilt, detector.debug.pitch)).toBeLessThanOrEqual(TUNING.restMax);
        expect(detector.debug.state).toBe('idle');
        expect(sample.t - lastFire).toBeGreaterThan(DEFAULT_OPTIONS.cooldownMs);
        lastFire = sample.t;
      }
    }
    // Random out-and-back moves do happen to form gestures; the point is the invariants above.
    expect(total).toBeGreaterThan(0);
  });
});

describe('sensitivity', () => {
  const partial = (share: number, pose: [number, number]): HeadSample[] => stream(excursion(pose[0] * share, pose[1] * share));

  it('scales the threshold relative to the calibrated pose', () => {
    for (const [pose, gesture] of [[RIGHT, 'right'], [UP, 'up']] as const) {
      const half = partial(0.5, pose);
      expect(detect(half, { sensitivity: 0.6 })).toEqual([gesture]);
      expect(detect(half, { sensitivity: 1 })).toEqual([]);

      const most = partial(0.75, pose);
      expect(detect(most, { sensitivity: 1 })).toEqual([gesture]);
      expect(detect(most, { sensitivity: 1.4 })).toEqual([]);

      expect(detect(partial(1, pose), { sensitivity: 1.4 })).toEqual([gesture]);
    }
  });

  it('is clamped to 0.6-1.4 and reported for the meter', () => {
    const threshold = (sensitivity?: number): number => new HeadGestureDetector(CALIBRATION, { sensitivity }).debug.threshold;
    expect(threshold()).toBeCloseTo(TUNING.enter);
    expect(threshold(0.6)).toBeLessThan(threshold(1));
    expect(threshold(1.4)).toBeGreaterThan(threshold(1));
    expect(threshold(0.1)).toBe(threshold(0.6));
    expect(threshold(9)).toBe(threshold(1.4));
    expect(threshold(Number.NaN)).toBe(threshold(1));
  });
});

describe('baseline', () => {
  const slouchSteps = (): Array<[number, number, number]> => [[1500, 0, 0], [3000, 0, -12], [20_000, 0, -12]];

  it('absorbs a slow drift into a slightly different posture and measures gestures from there', () => {
    for (const seed of SEEDS) {
      const detector = new HeadGestureDetector(CALIBRATION);
      const drift = stream(path([2000, 0, 0], [30_000, 8, -4], [6000, 8, -4]), { seed });
      expect(run(detector, drift)).toEqual([]);
      expect(Math.abs(detector.debug.tilt)).toBeLessThan(0.1);
      expect(Math.abs(detector.debug.pitch)).toBeLessThan(0.1);
      expect(detector.debug.state).toBe('idle');

      const startAt = drift[drift.length - 1].t + 100;
      const fromThere: Motion = {
        durationMs: 5000,
        at: (t) => {
          const [roll, pitch] = path([1000, 0, 0], [300, ...RIGHT], [1000, ...RIGHT], [300, 0, 0], [2400, 0, 0]).at(t);
          return [8 + roll * (17 / 25), -4 + pitch];
        },
      };
      expect(run(detector, stream(fromThere, { seed, startAt })).map((f) => f.gesture)).toEqual(['right']);
    }
  });

  it('does not take straightening up from an absorbed slouch for a look up', () => {
    // The easy setting, where the threshold is closest to the size of a posture change.
    const options = { sensitivity: 0.6 };
    for (const seed of SEEDS) {
      const slouch = path([1500, 0, 0], [3000, 0, -12], [20_000, 0, -12]);
      const straighten = path(...slouchSteps(), [300, 0, 2], [1000, 0, 2], [300, 0, -12], [3000, 0, -12]);
      const detector = new HeadGestureDetector(CALIBRATION, options);
      run(detector, stream(slouch, { seed }));
      expect(detector.debug.state).toBe('idle');
      expect(Math.abs(detector.debug.pitch)).toBeLessThan(0.1);
      expect(detect(stream(straighten, { seed }), options)).toEqual([]);
      // A real look up from the same slouch still counts.
      const lookUp = path(...slouchSteps(), [300, -3, 22], [1000, -3, 22], [300, 0, -12], [3000, 0, -12]);
      expect(detect(stream(lookUp, { seed }), options)).toEqual(['up']);
    }
  });

  it('does not follow the head into a lean or down to the bench', () => {
    const detector = new HeadGestureDetector(CALIBRATION);
    run(detector, stream(path([1500, 0, 0], [400, 20, 5], [30_000, 20, 5])));
    expect(detector.debug.tilt).toBeGreaterThan(0.6);
    expect(detector.debug.state).toBe('away');

    detector.reset();
    run(detector, stream(path([1500, 0, 0], [400, 0, -28], [30_000, 0, -28])));
    expect(detector.debug.pitch).toBeLessThan(-0.6);
    expect(detector.debug.state).toBe('down');
  });

  it('reset forgets the absorbed posture and the cooldown', () => {
    const detector = new HeadGestureDetector(CALIBRATION);
    run(detector, stream(path([20_000, 8, 0])));
    expect(Math.abs(detector.debug.tilt)).toBeLessThan(0.1);
    detector.reset();
    expect(detector.debug).toEqual({ tilt: 0, pitch: 0, state: 'away', threshold: TUNING.enter });
    detector.push({ ...head(8, 0), t: 50_000 });
    expect(detector.debug.tilt).toBeCloseTo(8 / 25, 1);

    const again = new HeadGestureDetector(CALIBRATION);
    const first = stream(excursion(...RIGHT));
    expect(run(again, first)).toHaveLength(1);
    again.reset();
    // Straight into the next one, which the cooldown would otherwise have blocked.
    const startAt = first[first.length - 1].t + 100;
    const next = stream(path([300, 0, 0], [300, ...RIGHT], [1000, ...RIGHT], [300, 0, 0], [1500, 0, 0]), { startAt });
    expect(run(again, next).map((f) => f.gesture)).toEqual(['right']);
  });
});

describe('gaps in the stream', () => {
  const [roll, pitch] = RIGHT;
  const long = path([1500, 0, 0], [300, roll, pitch], [2500, roll, pitch], [300, 0, 0], [2000, 0, 0]);
  const options = { maxGestureMs: 5000 };

  it('forgets a gesture in progress when samples stop for longer than the gap limit', () => {
    for (const seed of SEEDS) {
      const samples = stream(long, { seed });
      expect(detect(samples, options)).toEqual(['right']);
      const withGap = samples.filter((s) => s.t < 2200 || s.t > 2200 + TUNING.gapMs + 300);
      expect(detect(withGap, options)).toEqual([]);
      // A shorter silence is just a slow stream.
      const withPause = samples.filter((s) => s.t < 2200 || s.t > 2200 + TUNING.gapMs - 300);
      expect(detect(withPause, options)).toEqual(['right']);
    }
  });

  it('carries on cleanly after the gap', () => {
    const detector = new HeadGestureDetector(CALIBRATION, options);
    const broken = stream(long).filter((s) => s.t < 2200 || s.t > 4000);
    expect(run(detector, broken)).toEqual([]);
    expect(detector.debug.state).toBe('idle');
    const next = stream(excursion(roll, pitch), { startAt: broken[broken.length - 1].t + 100 });
    expect(run(detector, next).map((f) => f.gesture)).toEqual(['right']);
  });

  it('works when the stream pauses while the head is still', () => {
    // One hardware report says the glasses stop sending at rest; another shows a steady 10 Hz.
    const samples = stream(excursion(roll, pitch)).filter((s) => s.t < 200 || s.t > 1450);
    expect(detect(samples)).toEqual(['right']);
    const afterSilence = stream(excursion(roll, pitch), { startAt: 600_000 });
    const detector = new HeadGestureDetector(CALIBRATION);
    run(detector, stream(path([2000, 0, 0])));
    expect(run(detector, afterSilence).map((f) => f.gesture)).toEqual(['right']);
  });

  it('does not take a stream that resumes mid-pose for a gesture', () => {
    const detector = new HeadGestureDetector(CALIBRATION);
    run(detector, stream(path([2000, 0, 0])));
    const resumed = stream(path([0, roll, pitch], [600, roll, pitch], [300, 0, 0], [2000, 0, 0]), { startAt: 200_000 });
    expect(run(detector, resumed)).toEqual([]);
    expect(detector.debug.state).toBe('idle');
  });

  it('treats a clock that jumps backwards like a gap', () => {
    const detector = new HeadGestureDetector(CALIBRATION);
    const samples = stream(excursion(roll, pitch));
    const shifted = samples.map((s) => (s.t > 2200 ? { ...s, t: s.t - 100_000 } : s));
    expect(run(detector, shifted)).toEqual([]);
  });

  it('ignores samples that are not numbers', () => {
    const samples = stream(excursion(roll, pitch));
    const junk = (t: number): HeadSample[] => [
      { x: Number.NaN, y: 0, z: 1, t },
      { x: 0, y: Number.POSITIVE_INFINITY, z: 1, t },
      { x: 0, y: 0, z: 1, t: Number.NaN },
      { x: 0, y: 0, z: 1, t: Number.NEGATIVE_INFINITY },
    ];
    expect(detect(samples.flatMap((s) => [s, ...junk(s.t)]))).toEqual(['right']);
    // An all-zero reading is a number but has no direction: like a bump, it ends a gesture in progress.
    const zeros = samples.flatMap((s) => [s, { x: 0, y: 0, z: 0, t: s.t }]);
    expect(detect(zeros)).toEqual([]);
  });
});

describe('independence from the sensor frame', () => {
  /** A bit of everything: right, left, a shake, up, a look down with a tilt, and right again. */
  const session = path(
    [1500, 0, 0], [300, ...RIGHT], [1000, ...RIGHT], [300, 0, 0], [2500, 0, 0],
    [300, -25, 6], [900, -25, 6], [300, 0, 0], [2500, 0, 0],
    [150, 20, 0], [150, -20, 0], [150, 20, 0], [150, 0, 0], [2000, 0, 0],
    [300, ...UP], [1000, ...UP], [300, 0, 0], [2500, 0, 0],
    [500, 0, -28], [3000, 0, -28], [300, 25, -20], [900, 25, -20], [300, 0, -28], [500, 0, 0], [2000, 0, 0],
    [300, ...RIGHT], [1000, ...RIGHT], [300, 0, 0], [2000, 0, 0],
  );
  const expected: HeadGesture[] = ['right', 'left', 'up', 'right'];

  function trace(calibration: HeadCalibration, samples: HeadSample[]): { fired: Fired[]; meter: number[][]; states: string[] } {
    const detector = new HeadGestureDetector(calibration);
    const fired: Fired[] = [];
    const meter: number[][] = [];
    const states: string[] = [];
    for (const sample of samples) {
      const gesture = detector.push(sample);
      if (gesture) fired.push({ t: sample.t, gesture });
      meter.push([detector.debug.tilt, detector.debug.pitch]);
      states.push(detector.debug.state);
    }
    return { fired, meter, states };
  }

  function mapAll(f: (v: Vec3) => Vec3, samples: HeadSample[]): { calibration: HeadCalibration; samples: HeadSample[] } {
    return {
      calibration: { neutral: f(CALIBRATION.neutral), right: f(CALIBRATION.right), up: f(CALIBRATION.up), createdAt: 0 },
      samples: samples.map((s) => ({ ...f(s), t: s.t })),
    };
  }

  /** A uniformly random rotation, from a random unit quaternion. */
  function randomRotation(rng: () => number): (v: Vec3) => Vec3 {
    const q = [gaussian(rng), gaussian(rng), gaussian(rng), gaussian(rng)];
    const length = Math.hypot(...q);
    const [w, x, y, z] = q.map((c) => c / length);
    const m = [
      [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
      [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
      [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ];
    return (v) => ({
      x: m[0][0] * v.x + m[0][1] * v.y + m[0][2] * v.z,
      y: m[1][0] * v.x + m[1][1] * v.y + m[1][2] * v.z,
      z: m[2][0] * v.x + m[2][1] * v.y + m[2][2] * v.z,
    });
  }

  function expectSame(a: ReturnType<typeof trace>, b: ReturnType<typeof trace>): void {
    expect(b.fired).toEqual(a.fired);
    expect(b.states).toEqual(a.states);
    for (let i = 0; i < a.meter.length; i += 1) {
      expect(b.meter[i][0]).toBeCloseTo(a.meter[i][0], 9);
      expect(b.meter[i][1]).toBeCloseTo(a.meter[i][1], 9);
    }
  }

  it.each(RATES)('gives identical results however the sensor is rotated (%s)', (_name, rate) => {
    const samples = stream(session, { ...rate, seed: 21 });
    const reference = trace(CALIBRATION, samples);
    expect(reference.fired.map((f) => f.gesture)).toEqual(expected);

    const rng = mulberry32(99);
    for (let i = 0; i < 25; i += 1) {
      const rotated = mapAll(randomRotation(rng), samples);
      expectSame(reference, trace(rotated.calibration, rotated.samples));
    }
  });

  it('gives identical results when axes are swapped and flipped', () => {
    const samples = stream(session, { seed: 22 });
    const reference = trace(CALIBRATION, samples);
    // A mirror image too, which no rotation covers: a different sign convention on one axis.
    for (const f of [
      (v: Vec3): Vec3 => ({ x: v.z, y: v.x, z: v.y }),
      (v: Vec3): Vec3 => ({ x: -v.x, y: v.y, z: v.z }),
      (v: Vec3): Vec3 => ({ x: v.y, y: -v.z, z: -v.x }),
    ]) {
      const mapped = mapAll(f, samples);
      expectSame(reference, trace(mapped.calibration, mapped.samples));
    }
  });

  it('gives identical results in m/s² instead of g', () => {
    const samples = stream(session, { seed: 23 });
    const reference = trace(CALIBRATION, samples);
    for (const k of [9.80665, 1000, 1 / 16384]) {
      const scaled = mapAll((v) => ({ x: v.x * k, y: v.y * k, z: v.z * k }), samples);
      expectSame(reference, trace(scaled.calibration, scaled.samples));
    }
  });

  it('does not care about the unit of the stream alone (direction only)', () => {
    const samples = stream(session, { seed: 24 });
    const reference = trace(CALIBRATION, samples);
    // Calibration recorded with one gain, stream delivered with a slightly different one.
    const drifted = samples.map((s) => ({ t: s.t, x: s.x * 1.1, y: s.y * 1.1, z: s.z * 1.1 }));
    expectSame(reference, trace(CALIBRATION, drifted));
  });
});

describe('debug meter', () => {
  const settle = (roll: number, pitch: number): { tilt: number; pitch: number } => {
    const detector = new HeadGestureDetector(CALIBRATION);
    detector.push({ ...head(roll, pitch), t: 0 });
    return detector.debug;
  };

  it('reads 1 at the calibrated poses and 0 at neutral', () => {
    expect(settle(0, 0).tilt).toBeCloseTo(0, 6);
    expect(settle(0, 0).pitch).toBeCloseTo(0, 6);
    expect(settle(...RIGHT).tilt).toBeCloseTo(1, 6);
    expect(settle(...UP).pitch).toBeCloseTo(1, 6);
    expect(settle(...UP).tilt).toBeCloseTo(0, 6);
  });

  it('reads fractions of the calibrated pose in between, and negative the other way', () => {
    expect(settle(RIGHT[0] / 2, RIGHT[1] / 2).tilt).toBeCloseTo(0.5, 1);
    expect(settle(UP[0] / 2, UP[1] / 2).pitch).toBeCloseTo(0.5, 1);
    expect(settle(-25, 0).tilt).toBeCloseTo(-1, 1);
    expect(settle(0, -35).pitch).toBeCloseTo(-1, 1);
  });

  it('names the state through a gesture', () => {
    const detector = new HeadGestureDetector(CALIBRATION);
    const seen: string[] = [];
    for (const sample of stream(excursion(...RIGHT))) {
      detector.push(sample);
      if (seen[seen.length - 1] !== detector.debug.state) seen.push(detector.debug.state);
    }
    expect(seen).toEqual(['idle', 'moving', 'hold', 'settle', 'idle']);
  });
});

describe('validateCalibration', () => {
  const withPose = (change: Partial<HeadCalibration>): HeadCalibration => ({ ...CALIBRATION, ...change });
  const reason = (c: HeadCalibration, space?: 'gravity' | 'raw'): string => {
    const result = validateCalibration(c, space);
    return result.ok ? '' : result.reason;
  };

  it('accepts a normal calibration, in any unit', () => {
    expect(validateCalibration(CALIBRATION)).toEqual({ ok: true });
    const k = 9.81;
    const scaled = (v: Vec3): Vec3 => ({ x: v.x * k, y: v.y * k, z: v.z * k });
    const inMs2 = { neutral: scaled(CALIBRATION.neutral), right: scaled(CALIBRATION.right), up: scaled(CALIBRATION.up), createdAt: 1 };
    expect(validateCalibration(inMs2)).toEqual({ ok: true });
  });

  it('accepts the poses one developer measured on the glasses', () => {
    // g2-imu-probe run 2: still, tilt right ear to shoulder, look up. The tilt came with 15° of chin lift.
    const probe: HeadCalibration = {
      neutral: { x: -0.06, y: -0.05, z: 1.0 }, right: { x: 0.24, y: 0.39, z: 0.86 }, up: { x: 0.54, y: -0.12, z: 0.74 }, createdAt: 0,
    };
    expect(validateCalibration(probe)).toEqual({ ok: true });
  });

  it('rejects non-finite or missing numbers', () => {
    expect(reason(withPose({ neutral: { x: Number.NaN, y: 0, z: 1 } }))).toMatch(/non-finite/);
    expect(reason(withPose({ up: { x: 0, y: Number.POSITIVE_INFINITY, z: 1 } }))).toMatch(/non-finite/);
    expect(reason(withPose({ createdAt: Number.NaN }))).toMatch(/non-finite/);
    expect(reason({ neutral: CALIBRATION.neutral, up: CALIBRATION.up, createdAt: 0 } as unknown as HeadCalibration)).toMatch(/missing/);
    expect(reason(undefined as unknown as HeadCalibration)).toMatch(/missing/);
  });

  it('rejects poses too close to neutral', () => {
    expect(reason(withPose({ right: head(6, 2) }))).toMatch(/tilt-right pose is too close to neutral/);
    expect(reason(withPose({ up: head(0, 8) }))).toMatch(/look-up pose is too close to neutral/);
    expect(reason(withPose({ right: CALIBRATION.neutral }))).toMatch(/too close/);
    expect(reason(withPose({ right: CALIBRATION.neutral, up: CALIBRATION.neutral }))).toMatch(/too close/);
  });

  it('rejects poses too far from neutral', () => {
    expect(reason(withPose({ up: head(0, 85) }))).toMatch(/look-up pose is too far/);
    expect(reason(withPose({ up: { x: -CALIBRATION.neutral.x, y: -CALIBRATION.neutral.y, z: -CALIBRATION.neutral.z } }))).not.toBe('');
  });

  it('rejects tilt and look-up poses that are nearly the same direction', () => {
    expect(reason(withPose({ right: head(4, 30) }))).toMatch(/nearly the same direction/);
    expect(reason(withPose({ right: CALIBRATION.up }))).toMatch(/nearly the same direction/);
    // Opposite counts too: "tilt right" recorded while looking down.
    expect(reason(withPose({ right: head(3, -30) }))).toMatch(/nearly the same direction/);
    // 45° apart is still usable.
    expect(reason(withPose({ right: head(20, 20) }))).toBe('');
  });

  it('rejects poses whose magnitude does not match neutral', () => {
    const big = { x: CALIBRATION.right.x * 2, y: CALIBRATION.right.y * 2, z: CALIBRATION.right.z * 2 };
    expect(reason(withPose({ right: big }))).toMatch(/magnitude/);
    expect(reason(withPose({ neutral: { x: 0, y: 0, z: 0 } }))).toMatch(/zero vector/);
    // A stream of rates or small angles: near zero at rest, large when moved.
    const rates = { neutral: { x: 0.5, y: -0.2, z: 0.1 }, right: { x: 25, y: 4, z: 0 }, up: { x: 1, y: 30, z: 0 }, createdAt: 0 };
    expect(reason(rates)).toMatch(/magnitude/);
  });

  it('in raw space only compares the two poses with each other', () => {
    const angles: HeadCalibration = {
      neutral: { x: 2, y: -3, z: 40 }, right: { x: 27, y: 7, z: 40 }, up: { x: 0, y: 32, z: 40 }, createdAt: 0,
    };
    expect(validateCalibration(angles, 'raw')).toEqual({ ok: true });
    expect(reason({ ...angles, up: { x: 2, y: -1, z: 40 } }, 'raw')).toMatch(/look-up pose is too close/);
    expect(reason({ ...angles, right: angles.neutral }, 'raw')).toMatch(/tilt-right pose is too close/);
    expect(reason({ ...angles, right: { x: 4, y: 30, z: 40 } }, 'raw')).toMatch(/nearly the same direction/);
  });

  it('makes a detector that never fires, rather than one that throws', () => {
    const detector = new HeadGestureDetector(withPose({ right: CALIBRATION.up }));
    expect(detector.debug.state).toBe('invalid');
    expect(run(detector, stream(excursion(...RIGHT)))).toEqual([]);
    expect(run(detector, stream(excursion(...UP)))).toEqual([]);
    detector.reset();
    expect(detector.debug).toEqual({ tilt: 0, pitch: 0, state: 'invalid', threshold: TUNING.enter });
  });
});

describe("space: 'raw'", () => {
  // If the stream turned out to be angles: roll, pitch and a heading that wanders as the wearer turns.
  const neutral = { x: 2, y: -3, z: 40 };
  const calibration: HeadCalibration = { neutral, right: { x: 27, y: 7, z: 40 }, up: { x: -1, y: 32, z: 40 }, createdAt: 0 };
  const angles = (motion: Motion, seed = 1): HeadSample[] => {
    const rng = mulberry32(seed);
    const samples: HeadSample[] = [];
    for (let t = 0; t <= motion.durationMs; t += 100 * (0.85 + 0.3 * rng())) {
      const [roll, pitch] = motion.at(t);
      const heading = 40 + 70 * Math.sin(t / 900);
      samples.push({ t, x: neutral.x + roll + 0.4 * gaussian(rng), y: neutral.y + pitch + 0.4 * gaussian(rng), z: heading });
    }
    return samples;
  };

  it('detects the same gestures from plain differences, ignoring the third direction', () => {
    const options: DetectorOptions = { space: 'raw' };
    expect(detect(angles(excursion(...RIGHT)), options, calibration)).toEqual(['right']);
    expect(detect(angles(excursion(-25, 0)), options, calibration)).toEqual(['left']);
    expect(detect(angles(excursion(-3, 35)), options, calibration)).toEqual(['up']);
    expect(detect(angles(path([1500, 0, 0], [400, 0, -30], [5000, 0, -30], [400, 0, 0], [2000, 0, 0])), options, calibration)).toEqual([]);
    expect(detect(angles(excursion(...RIGHT, 100, 150)), options, calibration)).toEqual([]);
  });

  it('is the option that is off by default', () => {
    expect(DEFAULT_OPTIONS.space).toBe('gravity');
    expect(DEFAULT_OPTIONS).toEqual({ sensitivity: 1, cooldownMs: 1300, holdMs: 400, maxGestureMs: 2000, space: 'gravity' });
  });
});

describe('PoseRecorder', () => {
  const record = (samples: HeadSample[], recorder = new PoseRecorder()): PoseRecorder => {
    for (const sample of samples) recorder.add(sample);
    return recorder;
  };

  it('averages a held pose and calls it steady', () => {
    const recorder = record(stream({ durationMs: 1500, at: () => RIGHT }));
    const result = recorder.result();
    expect(recorder.count).toBeGreaterThan(10);
    expect(result?.steady).toBe(true);
    expect(result!.spread).toBeLessThan(0.03);
    const expectedPose = head(...RIGHT);
    expect(result!.pose.x).toBeCloseTo(expectedPose.x, 2);
    expect(result!.pose.y).toBeCloseTo(expectedPose.y, 2);
    expect(result!.pose.z).toBeCloseTo(expectedPose.z, 2);
  });

  it('says so when the head was still moving', () => {
    const result = record(stream(path([1500, ...RIGHT]))).result();
    expect(result?.steady).toBe(false);
    expect(result!.spread).toBeGreaterThan(0.05);
  });

  it('gives nothing for too few samples and is not steady over too short a time', () => {
    const samples = stream({ durationMs: 1500, at: () => UP });
    expect(record(samples.slice(0, 4)).result()).toBeUndefined();
    expect(new PoseRecorder().result()).toBeUndefined();
    const brief = record(samples.slice(0, 6)).result();
    expect(brief?.steady).toBe(false);
    expect(brief!.spread).toBeLessThan(0.05);
  });

  it('skips readings that are not numbers, and starts over on reset', () => {
    const recorder = new PoseRecorder();
    recorder.add({ x: Number.NaN, y: 0, z: 1, t: 0 });
    recorder.add({ x: 0, y: 0, z: 1, t: Number.NaN });
    expect(recorder.count).toBe(0);
    record(stream({ durationMs: 1500, at: () => UP }), recorder);
    expect(recorder.result()?.steady).toBe(true);
    recorder.reset();
    expect(recorder.count).toBe(0);
    expect(recorder.result()).toBeUndefined();
  });

  it('measures spread the same in any unit, and against a fixed scale when asked', () => {
    const samples = stream({ durationMs: 1500, at: () => RIGHT });
    const inG = record(samples).result()!;
    const inMs2 = record(samples.map((s) => ({ t: s.t, x: s.x * 9.81, y: s.y * 9.81, z: s.z * 9.81 }))).result()!;
    expect(inMs2.spread).toBeCloseTo(inG.spread, 9);
    expect(inMs2.steady).toBe(true);
    const fixed = record(samples, new PoseRecorder({ scale: 0.1 })).result()!;
    expect(fixed.spread).toBeCloseTo(inG.spread * 10, 1);
    expect(fixed.steady).toBe(false);
  });

  it('records a calibration the detector accepts and uses', () => {
    const hold = (pose: [number, number], seed: number): Vec3 => {
      const result = record(stream({ durationMs: 1500, at: () => pose }, { seed })).result();
      expect(result?.steady).toBe(true);
      return result!.pose;
    };
    const calibration: HeadCalibration = { neutral: hold([0, 0], 31), right: hold(RIGHT, 32), up: hold(UP, 33), createdAt: 1 };
    expect(validateCalibration(calibration)).toEqual({ ok: true });
    expect(detect(stream(excursion(...RIGHT)), undefined, calibration)).toEqual(['right']);
    expect(detect(stream(excursion(-25, 5)), undefined, calibration)).toEqual(['left']);
    expect(detect(stream(excursion(...UP)), undefined, calibration)).toEqual(['up']);
  });
});

describe('toHeadSample', () => {
  it('fills in components the transport dropped because they were zero', () => {
    expect(toHeadSample({ y: -0.2, z: 0.98 }, 5)).toEqual({ x: 0, y: -0.2, z: 0.98, t: 5 });
    expect(toHeadSample({}, 5)).toEqual({ x: 0, y: 0, z: 0, t: 5 });
  });

  it('gives nothing for no reading or a broken one', () => {
    expect(toHeadSample(undefined, 5)).toBeUndefined();
    expect(toHeadSample(null, 5)).toBeUndefined();
    expect(toHeadSample({ x: Number.NaN, y: 0, z: 1 }, 5)).toBeUndefined();
    expect(toHeadSample({ x: 0, y: 0, z: 1 }, Number.NaN)).toBeUndefined();
  });
});

describe('a recorded stream', () => {
  /**
   * Real G2 readings at the fastest pace, from the public locate-sound log
   * (data/s1-imu-cardinal-turns.json, step "Nod up/down twice"), rounded to two decimals:
   * [ms, x, y, z]. Two quick nods: up for about half a second, then down past the starting
   * pose. It is here for its timing and its shape, which no generator above imitates.
   */
  const NODS: Array<[number, number, number, number]> = [
    [0, -0.05, -0.14, 0.99], [81, -0.06, -0.13, 0.99], [203, -0.04, -0.14, 0.99], [288, -0.04, -0.14, 0.99],
    [383, -0.04, -0.14, 0.99], [504, -0.04, -0.15, 0.98], [598, -0.04, -0.13, 0.99], [683, -0.04, -0.14, 0.99],
    [800, -0.04, -0.14, 0.99], [890, -0.05, -0.13, 0.99], [980, -0.05, -0.14, 0.98], [1104, -0.03, -0.12, 0.94],
    [1193, 0.1, -0.18, 0.93], [1282, 0.29, -0.24, 0.97], [1400, 0.57, -0.29, 0.89], [1491, 0.63, -0.29, 0.8],
    [1583, 0.62, -0.28, 0.84], [1700, 0.51, -0.26, 0.92], [1796, 0.26, -0.24, 0.97], [1881, 0.01, -0.16, 0.92],
    [2008, -0.13, -0.11, 0.95], [2091, -0.16, -0.1, 0.99], [2213, -0.17, -0.11, 0.97], [2304, -0.19, -0.1, 0.96],
    [2399, -0.13, -0.11, 0.93], [2516, -0.02, -0.16, 0.97], [2600, 0.18, -0.22, 0.97], [2693, 0.44, -0.29, 0.89],
    [2816, 0.53, -0.29, 0.87], [2905, 0.58, -0.29, 0.82], [2993, 0.57, -0.28, 0.82], [3108, 0.58, -0.29, 0.85],
    [3202, 0.45, -0.26, 0.92], [3296, 0.12, -0.17, 0.97], [3419, -0.04, -0.17, 0.92], [3503, -0.23, -0.1, 0.89],
    [3593, -0.27, -0.09, 0.95], [3715, -0.21, -0.13, 0.98], [3802, -0.17, -0.12, 0.97], [3895, -0.16, -0.13, 0.98],
    [4007, -0.16, -0.13, 0.97], [4099, -0.16, -0.13, 0.98], [4190, -0.15, -0.14, 0.98], [4312, -0.15, -0.14, 0.98],
    [4400, -0.14, -0.14, 0.97], [4492, -0.14, -0.13, 0.98], [4618, -0.14, -0.14, 0.98], [4704, -0.13, -0.14, 0.98],
    [4824, -0.08, -0.06, 0.88], [4912, -0.11, -0.25, 1.11], [5002, -0.14, -0.15, 0.98], [5125, -0.15, -0.14, 0.98],
  ];
  const samples: HeadSample[] = NODS.map(([t, x, y, z]) => ({ t, x, y, z }));
  // Neutral and look-up are this wearer's own readings from the log. The log has no tilt, so the
  // right pose borrows the offset another developer measured (g2-imu-probe).
  const calibration: HeadCalibration = {
    neutral: { x: -0.04, y: -0.14, z: 0.99 }, up: { x: 0.6, y: -0.29, z: 0.82 }, right: { x: 0.26, y: 0.3, z: 0.85 }, createdAt: 0,
  };

  it('is a calibration the detector accepts', () => {
    expect(validateCalibration(calibration)).toEqual({ ok: true });
  });

  it('does not take quick up-and-down nods for the look-up gesture', () => {
    // First nod: 300 ms past the threshold, shorter than the hold. Second: long enough, but the
    // head swings on down through neutral instead of stopping there.
    expect(run(new HeadGestureDetector(calibration), samples)).toEqual([]);
  });

  it('with a shorter hold takes the first nod, once, and the cooldown covers the second', () => {
    const fired = run(new HeadGestureDetector(calibration, { holdMs: 250 }), samples);
    expect(fired.map((f) => f.gesture)).toEqual(['up']);
    // Back at neutral at 1881 ms; fires once it has stayed there for the settle time.
    expect(fired[0].t).toBeGreaterThanOrEqual(1881 + TUNING.settleMs);
    expect(fired[0].t).toBeLessThanOrEqual(2304);
  });
});
