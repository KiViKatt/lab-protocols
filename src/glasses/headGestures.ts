/**
 * Head gestures for hands-free control: tilt the head to the right or left shoulder, or look
 * up, hold for a moment, and come back. Pure logic, no SDK and no clock: the caller feeds IMU
 * samples with their receive time.
 *
 * At the bench a wrong "next" skips a protocol step, so everything here is biased toward
 * missing a gesture rather than inventing one:
 *
 * - Nothing fires while the head is away from neutral. A gesture is a round trip (out, hold,
 *   back, and stay back for a moment), so leaning over the bench, looking up at a shelf and
 *   then down at a pipette, or straightening up after a long lean are all one-way moves that
 *   can never fire.
 * - Directions are never assumed. They come from three held poses (neutral, right ear to the
 *   shoulder, looking up) because the resting reading changes with the wearer and with every
 *   put-on, and a natural tilt also lifts the chin.
 * - Time comes from the sample timestamps, never from sample counts: the stream runs at
 *   2-10 Hz with jitter and can pause.
 *
 * Assumption (the `space` option): the stream is the gravity vector seen by an accelerometer,
 * as measured on G2 hardware by three independent developers. Only its direction matters, so
 * poses are compared as angles and the unit (g or m/s²) is irrelevant; a reading whose length
 * is far from the calibrated one is the head being shaken or bumped, not a pose. With
 * `space: 'raw'` the three numbers are used as they are (for a stream that turns out to be
 * angles), and whatever lies outside the two calibrated directions is ignored.
 */

export type HeadGesture = 'right' | 'left' | 'up';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** One IMU reading. `t` is the receive time in ms: the glasses send no timestamp of their own. */
export interface HeadSample extends Vec3 {
  t: number;
}

/** Three held poses, each the average of a second or so of samples (see PoseRecorder). */
export interface HeadCalibration {
  /** Looking straight ahead at the display. */
  neutral: Vec3;
  /** Right ear toward the right shoulder, as far as the wearer wants a "next" to need. */
  right: Vec3;
  /** Looking up, as far as the wearer wants a timer start to need. */
  up: Vec3;
  createdAt: number;
}

export type SampleSpace = 'gravity' | 'raw';

export interface DetectorOptions {
  /** 0.6 (easy) to 1.4 (strict): scales how far, relative to the calibrated pose, the head must go. */
  sensitivity?: number;
  /** After a gesture fires, the next one must cross its threshold later than this. */
  cooldownMs?: number;
  /** How long the head must stay past the threshold. */
  holdMs?: number;
  /** Longest round trip, from leaving neutral to being back. Anything longer is posture. */
  maxGestureMs?: number;
  /** What the three numbers are: 'gravity' (direction of a gravity vector) or 'raw' (used as they are). */
  space?: SampleSpace;
}

export const DEFAULT_OPTIONS: Required<DetectorOptions> = {
  sensitivity: 1,
  cooldownMs: 1300,
  // Recorded quick nods stay past the threshold for 300-500 ms; a deliberate hold has to be
  // told apart from those, and at 5 Hz anything shorter is a single sample.
  holdMs: 400,
  maxGestureMs: 2000,
  space: 'gravity',
};

/**
 * Fixed tuning. Fractions are of the calibrated pose (1 = as far as the calibration pose).
 * None of these has been tried on real glasses yet.
 */
export const TUNING = {
  /** Excursion that counts as a gesture at sensitivity 1. Multiplied by the sensitivity. */
  enter: 0.6,
  /** "Back at neutral" is this fraction of the enter threshold... */
  restOfEnter: 0.5,
  /** ...but never tighter than this: after a recorded nod the head settled 7° from where it started... */
  restMin: 0.25,
  /** ...and never wider than this: a strict setting must not loosen what counts as neutral. */
  restMax: 0.3,
  /** Movement off the gesture's own direction may be at most this share of the movement along it. */
  dominance: 0.5,
  /**
   * The head must also be this share of the threshold away from the *calibrated* neutral, not
   * only from the adapted baseline. Otherwise straightening up from an absorbed slouch would
   * count as the start of a gesture.
   */
  absoluteFloor: 0.5,
  /** Looking down this far below the baseline suspends everything... */
  down: 0.4,
  /** ...until the head is back above this. */
  downExit: 0.3,
  /**
   * So does looking down this far below the calibrated neutral, wherever the baseline is,
   * until the head is back inside the zone the baseline may follow it into. (An exit level
   * inside that zone would leave a slouch stuck in "down" for good.)
   */
  downAbsolute: 0.5,
  /**
   * The baseline only follows the head inside this zone around the calibrated neutral. It is
   * there to absorb how the glasses sit today and a slow slouch, not a real lean: a baseline
   * that followed the head into a lean would read the way back as a gesture.
   */
  zone: 0.4,
  /** Time constant of the baseline. */
  baselineMs: 4000,
  /**
   * The head must stay at neutral this long before the gesture fires, and before it is ready
   * again after a rejected movement.
   */
  settleMs: 250,
  /** A silence longer than this forgets any gesture in progress. */
  gapMs: 1500,
  /** Gravity space: a reading this many times longer or shorter than the calibrated one is not a pose. */
  magnitudeGate: 1.25,
  /** Gravity space: a calibration pose must be at least this far from neutral... */
  minPoseDeg: 12,
  /** ...and at most this far. */
  maxPoseDeg: 75,
  /** The tilt and look-up poses must point at least this far apart, seen from neutral. */
  minSeparationDeg: 40,
  /** Raw space has no known unit, so the two poses are only compared with each other. */
  rawMinPoseRatio: 0.2,
} as const;

/**
 * - `invalid`: the calibration was rejected; the detector never fires.
 * - `away`: not ready: a posture, a rejected movement, or not yet seen at neutral.
 * - `idle`: at neutral, ready.
 * - `moving`: left neutral, no direction yet.
 * - `hold`: past a threshold.
 * - `settle`: back at neutral after a valid hold, waiting to see that the head stays there.
 * - `down`: looking down; everything is suspended.
 */
export type DetectorState = 'invalid' | 'away' | 'idle' | 'moving' | 'hold' | 'settle' | 'down';

export interface DetectorDebug {
  /** Tilt away from the baseline: +1 is the calibrated right pose, negative is left. */
  tilt: number;
  /** Pitch away from the baseline: +1 is the calibrated look-up pose, negative is down. */
  pitch: number;
  state: DetectorState;
  /** Where the gesture threshold sits on the same scale, for drawing it on a meter. */
  threshold: number;
}

const RAD = Math.PI / 180;

const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const norm = (a: Vec3): number => Math.sqrt(dot(a, a));
const scale = (a: Vec3, k: number): Vec3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

function isVec(v: Vec3 | undefined | null): v is Vec3 {
  return !!v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

/**
 * The transport drops zero values (a click, event type 0, arrives with no type at all), so
 * a component missing from `imuData` means 0, not "no reading".
 */
export function toHeadSample(imu: Partial<Vec3> | null | undefined, t: number): HeadSample | undefined {
  if (!imu) return undefined;
  const sample = { x: imu.x ?? 0, y: imu.y ?? 0, z: imu.z ?? 0, t };
  return isVec(sample) && Number.isFinite(t) ? sample : undefined;
}

/**
 * Where `v` is relative to the neutral pose, as a vector that can be measured along the
 * calibrated directions.
 *
 * Gravity space: the direction of `v` as seen from the neutral direction, with a length equal
 * to the angle between the two (radians). Working in angles makes half the calibrated angle
 * read as exactly 0.5, and the result does not depend on the unit or on how the sensor is
 * mounted. Undefined when `v` has no direction.
 */
function offsetFrom(space: SampleSpace, origin: Vec3, v: Vec3): Vec3 | undefined {
  if (space === 'raw') return sub(v, origin);
  const length = norm(v);
  if (!(length > 0)) return undefined;
  const cos = dot(v, origin) / length;
  const across = sub(scale(v, 1 / length), scale(origin, cos));
  const sin = norm(across);
  if (sin < 1e-12) return cos > 0 ? { x: 0, y: 0, z: 0 } : undefined;
  return scale(across, Math.atan2(sin, cos) / sin);
}

/** The calibrated head frame: two perpendicular directions in sample space and their scales. */
interface Frame {
  space: SampleSpace;
  /** Gravity space: unit neutral direction. Raw space: the neutral reading. */
  origin: Vec3;
  neutralLength: number;
  /** Unit direction of looking up. */
  pitchAxis: Vec3;
  /** Unit direction of tilting right, perpendicular to the pitch axis. */
  tiltAxis: Vec3;
  /** Size of the calibrated look-up pose. */
  up: number;
  /** Size of the calibrated right pose along the tilt axis. */
  right: number;
  /** Pitch that came with the calibrated right tilt, per unit of tilt (people lift the chin). */
  chin: number;
}

type FrameResult = { ok: true; frame: Frame } | { ok: false; reason: string };

function buildFrame(c: HeadCalibration, space: SampleSpace): FrameResult {
  const fail = (reason: string): FrameResult => ({ ok: false, reason });
  if (!c || !isVec(c.neutral) || !isVec(c.right) || !isVec(c.up) || !Number.isFinite(c.createdAt)) {
    return fail('calibration has missing or non-finite numbers');
  }

  const neutralLength = norm(c.neutral);
  if (space === 'gravity') {
    if (!(neutralLength > 0)) return fail('neutral pose is a zero vector');
    for (const [name, pose] of [['tilt-right', c.right], ['look-up', c.up]] as const) {
      const ratio = norm(pose) / neutralLength;
      if (ratio > TUNING.magnitudeGate || ratio < 1 / TUNING.magnitudeGate) {
        return fail(`${name} pose and neutral differ in magnitude: the head was moving, or this is not a gravity vector`);
      }
    }
  }

  const origin = space === 'gravity' ? scale(c.neutral, 1 / neutralLength) : c.neutral;
  const upOffset = offsetFrom(space, origin, c.up);
  const rightOffset = offsetFrom(space, origin, c.right);
  if (!upOffset || !rightOffset) return fail('a pose points opposite to neutral');
  const up = norm(upOffset);
  const rightSize = norm(rightOffset);

  if (space === 'gravity') {
    for (const [name, size] of [['tilt-right', rightSize], ['look-up', up]] as const) {
      const degrees = Math.round(size / RAD);
      if (size < TUNING.minPoseDeg * RAD) {
        return fail(`${name} pose is too close to neutral (${degrees}°, need at least ${TUNING.minPoseDeg}°)`);
      }
      if (size > TUNING.maxPoseDeg * RAD) {
        return fail(`${name} pose is too far from neutral (${degrees}°, at most ${TUNING.maxPoseDeg}°)`);
      }
    }
  } else {
    const larger = Math.max(up, rightSize);
    if (!(larger > 0) || Math.min(up, rightSize) < TUNING.rawMinPoseRatio * larger) {
      return fail(`${up < rightSize ? 'look-up' : 'tilt-right'} pose is too close to neutral`);
    }
  }

  const pitchAxis = scale(upOffset, 1 / up);
  const alongPitch = dot(rightOffset, pitchAxis);
  const sideways = sub(rightOffset, scale(pitchAxis, alongPitch));
  const right = norm(sideways);
  const separation = Math.atan2(right, alongPitch);
  if (separation < TUNING.minSeparationDeg * RAD || separation > Math.PI - TUNING.minSeparationDeg * RAD) {
    return fail('tilt-right and look-up poses point in nearly the same direction');
  }

  return {
    ok: true,
    frame: {
      space, origin, neutralLength, pitchAxis, up, right,
      tiltAxis: scale(sideways, 1 / right),
      chin: alongPitch / right,
    },
  };
}

/**
 * Checks a calibration before it is stored or used: finite numbers, both poses far enough
 * from neutral, and tilt and look-up clearly different directions. The reason is written for
 * the phone page.
 */
export function validateCalibration(
  c: HeadCalibration,
  space: SampleSpace = DEFAULT_OPTIONS.space,
): { ok: true } | { ok: false; reason: string } {
  const result = buildFrame(c, space);
  return result.ok ? { ok: true } : { ok: false, reason: result.reason };
}

export interface PoseRecorderOptions {
  /** Fewer samples than this give no result at all. */
  minSamples?: number;
  /** The samples must cover at least this long to count as a held pose. */
  minSpanMs?: number;
  /** Largest spread that still counts as steady. */
  maxSpread?: number;
  /**
   * What the spread is divided by. Default: the length of the averaged pose, which for a
   * gravity vector makes the spread an angle in radians whatever the unit. Give a fixed
   * number for a stream whose neutral reading is near zero.
   */
  scale?: number;
}

/**
 * Averages a held pose for the calibration and says whether the head was steady enough to
 * trust it: one recorder per pose, fed while the wearer holds still.
 */
export class PoseRecorder {
  private readonly minSamples: number;
  private readonly minSpanMs: number;
  private readonly maxSpread: number;
  private readonly scale: number | undefined;
  private n = 0;
  private sum: Vec3 = { x: 0, y: 0, z: 0 };
  private sumSquares = 0;
  private firstAt = 0;
  private lastAt = 0;

  constructor(options: PoseRecorderOptions = {}) {
    this.minSamples = Math.max(1, options.minSamples ?? 5);
    this.minSpanMs = options.minSpanMs ?? 800;
    // Resting noise is about 0.015 on this scale and a held tilt wobbles a degree or two
    // (0.02-0.035); a head still on its way into the pose spreads far more.
    this.maxSpread = options.maxSpread ?? 0.05;
    this.scale = options.scale;
  }

  add(sample: HeadSample): void {
    if (!isVec(sample) || !Number.isFinite(sample.t)) return;
    if (this.n === 0) this.firstAt = sample.t;
    this.lastAt = sample.t;
    this.n += 1;
    this.sum = { x: this.sum.x + sample.x, y: this.sum.y + sample.y, z: this.sum.z + sample.z };
    this.sumSquares += dot(sample, sample);
  }

  get count(): number {
    return this.n;
  }

  /**
   * `spread` is the RMS distance of the samples from their mean, relative to the scale.
   * Undefined until there are enough samples to say anything.
   */
  result(): { pose: Vec3; steady: boolean; spread: number } | undefined {
    if (this.n < this.minSamples) return undefined;
    const pose = scale(this.sum, 1 / this.n);
    const divisor = this.scale ?? norm(pose);
    const rms = Math.sqrt(Math.max(0, this.sumSquares / this.n - dot(pose, pose)));
    const spread = divisor > 0 ? rms / divisor : Infinity;
    const steady = spread <= this.maxSpread && this.lastAt - this.firstAt >= this.minSpanMs;
    return { pose, steady, spread };
  }

  reset(): void {
    this.n = 0;
    this.sum = { x: 0, y: 0, z: 0 };
    this.sumSquares = 0;
  }
}

/** How far a movement goes along one gesture's direction, and how far off it. */
interface Measure {
  along: number;
  across: number;
}

const GESTURES: readonly HeadGesture[] = ['right', 'left', 'up'];

/**
 * `pitch` and `tilt` are in sample units along the two frame axes; the result is in fractions
 * of that gesture's calibrated pose.
 *
 * - right: measured against the calibrated pose itself, chin lift included.
 * - left: nobody has measured a left tilt on these glasses, so it is taken to be the mirror
 *   image of the right one, and any chin movement between "same as right" and "opposite" is
 *   accepted as part of it.
 * - up: any tilt is off-direction.
 */
function measure(frame: Frame, gesture: HeadGesture, pitch: number, tilt: number): Measure {
  switch (gesture) {
    case 'right':
      return { along: tilt / frame.right, across: Math.abs(pitch - frame.chin * tilt) / frame.right };
    case 'left':
      return {
        along: -tilt / frame.right,
        across: Math.max(0, Math.abs(pitch) - Math.abs(frame.chin * tilt)) / frame.right,
      };
    case 'up':
      return { along: pitch / frame.up, across: Math.abs(tilt) / frame.up };
  }
}

function positive(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * Turns the sample stream into gestures.
 *
 * Each sample is expressed as tilt and pitch in the calibrated frame, relative to a baseline
 * that slowly follows the resting head. A gesture is then:
 *
 * 1. from neutral, the head goes past the threshold along one calibrated direction, with
 *    little movement off that direction (a diagonal or a shake is rejected outright);
 * 2. it stays there for `holdMs`;
 * 3. it is back at neutral within `maxGestureMs` of having left;
 * 4. it stays at neutral for a moment.
 *
 * The gesture fires at step 4, on the return and not during the hold, because only the
 * return tells a gesture from the start of a posture. Whatever fails a step is dropped
 * silently, and the head must be seen at neutral again before anything else can start. An
 * excursion that outlasts `maxGestureMs` is posture: nothing fires when it finally ends.
 *
 * Looking down suspends everything, and the baseline does not follow the head down, so
 * coming back up from the bench to read the display is not a gesture either.
 *
 * A calibration that fails validateCalibration gives a detector that never fires
 * (`debug.state` is 'invalid') instead of throwing: this runs on glasses, where a stale
 * stored calibration should cost the feature, not the app.
 */
export class HeadGestureDetector {
  private readonly frame: Frame | undefined;
  private readonly options: Required<DetectorOptions>;
  private readonly enter: number;
  private readonly rest: number;
  private readonly sustain: number;

  private state: DetectorState;
  private gesture: HeadGesture = 'up';
  /** Baseline, in sample units along the pitch and tilt axes, relative to the calibrated neutral. */
  private basePitch = 0;
  private baseTilt = 0;
  private lastAt: number | undefined;
  private leftAt = 0;
  private aboveAt = 0;
  private heldAt = 0;
  private returnedAt = 0;
  /** While away: since when the head has been at neutral, and how long it must stay to be ready. */
  private restSince: number | undefined;
  private dwellMs = 0;
  private cooldownUntil = -Infinity;
  private tilt = 0;
  private pitch = 0;

  constructor(calibration: HeadCalibration, options: DetectorOptions = {}) {
    this.options = {
      sensitivity: Math.min(1.4, Math.max(0.6, positive(options.sensitivity, DEFAULT_OPTIONS.sensitivity))),
      cooldownMs: positive(options.cooldownMs, DEFAULT_OPTIONS.cooldownMs),
      holdMs: positive(options.holdMs, DEFAULT_OPTIONS.holdMs),
      maxGestureMs: positive(options.maxGestureMs, DEFAULT_OPTIONS.maxGestureMs),
      space: options.space === 'raw' ? 'raw' : DEFAULT_OPTIONS.space,
    };
    this.enter = TUNING.enter * this.options.sensitivity;
    this.rest = Math.min(TUNING.restMax, Math.max(TUNING.restMin, TUNING.restOfEnter * this.enter));
    // Between the two, so a head wavering at the threshold neither ends the hold nor counts as back.
    this.sustain = (this.enter + this.rest) / 2;
    const built = buildFrame(calibration, this.options.space);
    this.frame = built.ok ? built.frame : undefined;
    this.state = this.frame ? 'away' : 'invalid';
  }

  /** Live values for a meter on the phone page. */
  get debug(): DetectorDebug {
    return { tilt: this.tilt, pitch: this.pitch, state: this.state, threshold: this.enter };
  }

  /** Forgets the baseline, any gesture in progress and the cooldown; the calibration stays. */
  reset(): void {
    this.state = this.frame ? 'away' : 'invalid';
    this.restSince = undefined;
    this.dwellMs = 0;
    this.basePitch = 0;
    this.baseTilt = 0;
    this.lastAt = undefined;
    this.cooldownUntil = -Infinity;
    this.tilt = 0;
    this.pitch = 0;
  }

  /** Feeds one sample. Returns a gesture on the sample that completes it, otherwise undefined. */
  push(sample: HeadSample): HeadGesture | undefined {
    const frame = this.frame;
    if (!frame || !isVec(sample) || !Number.isFinite(sample.t)) return undefined;

    const t = sample.t;
    const dt = this.lastAt === undefined ? Infinity : t - this.lastAt;
    this.lastAt = t;
    // After a silence (or a clock that went backwards) nothing is known about where the head
    // has been, so it has to be seen at neutral again. The stream stops by itself a few
    // minutes after the phone locks and resumes without notice. One sample at neutral is
    // enough here: if the glasses turn out to stop sending while the head is still, the first
    // sample after the silence is the start of the movement, and waiting would lose it.
    const gap = !(dt >= 0 && dt <= TUNING.gapMs);
    if (gap) this.drop(0);

    const offset = this.locate(frame, sample);
    if (!offset) {
      // A bump, a tap on the temple, a shake or a step: the reading says nothing about the
      // pose, except that the head is not resting at neutral. Dropping out of "ready" too
      // matters at low sample rates, where only some samples of a bouncing head are caught.
      this.drop();
      return undefined;
    }

    const absPitch = dot(offset, frame.pitchAxis);
    const absTilt = dot(offset, frame.tiltAxis);
    const pitch = absPitch - this.basePitch;
    const tilt = absTilt - this.baseTilt;
    this.pitch = pitch / frame.up;
    this.tilt = tilt / frame.right;

    const wasDown = this.state === 'down';
    const down = this.pitch <= -(wasDown ? TUNING.downExit : TUNING.down)
      || absPitch / frame.up <= -(wasDown ? TUNING.zone : TUNING.downAbsolute);
    if (down) {
      this.state = 'down';
    } else {
      if (this.state === 'down') this.drop();
      const fired = this.step(frame, t, pitch, tilt, absPitch, absTilt);
      if (fired) return fired;
    }

    this.follow(frame, gap ? 0 : dt, absPitch, absTilt);
    return undefined;
  }

  private locate(frame: Frame, sample: Vec3): Vec3 | undefined {
    if (frame.space === 'gravity') {
      const ratio = norm(sample) / frame.neutralLength;
      if (ratio > TUNING.magnitudeGate || ratio < 1 / TUNING.magnitudeGate) return undefined;
    }
    return offsetFrom(frame.space, frame.origin, sample);
  }

  private step(
    frame: Frame, t: number, pitch: number, tilt: number, absPitch: number, absTilt: number,
  ): HeadGesture | undefined {
    const atRest = Math.hypot(this.pitch, this.tilt) <= this.rest;
    const tooLong = (): boolean => t - this.leftAt > this.options.maxGestureMs;

    if (this.state === 'away') {
      if (!atRest) {
        this.restSince = undefined;
        // The no-wait allowance after a silence is only for a first sample that is at neutral.
        this.dwellMs = TUNING.settleMs;
      } else {
        this.restSince ??= t;
        if (t - this.restSince >= this.dwellMs) this.state = 'idle';
      }
    }
    if (this.state === 'idle' && !atRest) {
      this.state = 'moving';
      this.leftAt = t;
    }

    switch (this.state) {
      case 'moving': {
        if (atRest) {
          // Never got anywhere: ordinary small movement, still ready.
          this.state = 'idle';
        } else if (tooLong()) {
          this.drop();
        } else {
          const found = this.classify(frame, pitch, tilt, absPitch, absTilt);
          if (found === 'reject' || (found && t < this.cooldownUntil)) {
            this.drop();
          } else if (found) {
            this.state = 'hold';
            this.gesture = found;
            this.aboveAt = t;
            this.heldAt = t;
          }
        }
        return undefined;
      }
      case 'hold': {
        const m = measure(frame, this.gesture, pitch, tilt);
        if (atRest) {
          // Hold time runs between samples seen past the threshold, so a stream that pauses
          // while the head is still measures the same as one that keeps reporting.
          const held = this.heldAt - this.aboveAt >= this.options.holdMs;
          if (held && !tooLong()) {
            this.state = 'settle';
            this.returnedAt = t;
          } else {
            this.drop();
          }
        } else if (m.along < 0 || m.across > TUNING.dominance * Math.max(m.along, this.enter) || tooLong()) {
          // On the other side of neutral, off to the side, or out for too long. The first of
          // these matters at low sample rates: a head rocking at 2 Hz sampled at 5 Hz shows
          // up on the same side every other sample, which would otherwise pass for a hold.
          this.drop();
        } else if (m.along >= this.sustain) {
          this.heldAt = t;
        }
        return undefined;
      }
      case 'settle': {
        if (!atRest) {
          // Passing through neutral on the way somewhere else (up at a shelf, then down at the bench).
          this.drop();
          return undefined;
        }
        if (t - this.returnedAt < TUNING.settleMs) return undefined;
        this.state = 'idle';
        this.cooldownUntil = t + this.options.cooldownMs;
        return this.gesture;
      }
      default:
        return undefined;
    }
  }

  /**
   * Abandons whatever was in progress. Before anything new can start the head must be seen
   * at neutral, and after a rejected movement it must stay there for a moment: the last swing
   * of a shake or of rocking from side to side starts from a pass through neutral, and would
   * otherwise look exactly like a gesture.
   */
  private drop(dwellMs: number = TUNING.settleMs): void {
    this.state = 'away';
    this.restSince = undefined;
    this.dwellMs = dwellMs;
  }

  /**
   * Undefined while nothing is past its threshold; 'reject' when something is but no single
   * gesture explains the movement.
   */
  private classify(
    frame: Frame, pitch: number, tilt: number, absPitch: number, absTilt: number,
  ): HeadGesture | 'reject' | undefined {
    let past = false;
    const clean: HeadGesture[] = [];
    for (const gesture of GESTURES) {
      const m = measure(frame, gesture, pitch, tilt);
      // Not far enough from the calibrated neutral is "not yet", like not far enough from the baseline.
      const fromCalibrated = measure(frame, gesture, absPitch, absTilt).along;
      if (m.along < this.enter || fromCalibrated < TUNING.absoluteFloor * this.enter) continue;
      past = true;
      if (m.across <= TUNING.dominance * m.along) clean.push(gesture);
    }
    if (!past) return undefined;
    return clean.length === 1 ? clean[0] : 'reject';
  }

  /** Lets the baseline drift toward the head, but only at rest and only near the calibrated neutral. */
  private follow(frame: Frame, dt: number, absPitch: number, absTilt: number): void {
    if (this.state !== 'idle' && this.state !== 'away' && this.state !== 'down') return;
    const nearNeutral = Math.abs(absPitch) <= TUNING.zone * frame.up && Math.abs(absTilt) <= TUNING.zone * frame.right;
    if (!nearNeutral) return;
    const share = 1 - Math.exp(-dt / TUNING.baselineMs);
    this.basePitch += share * (absPitch - this.basePitch);
    this.baseTilt += share * (absTilt - this.baseTilt);
  }
}
