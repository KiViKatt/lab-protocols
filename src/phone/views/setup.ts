import { setSettings } from '../../core/app';
import type { AppState, Settings } from '../../core/types';
import {
  HeadGestureDetector, PoseRecorder, TUNING, validateCalibration,
  type DetectorDebug, type DetectorState, type HeadCalibration, type HeadGesture, type HeadSample, type Vec3,
} from '../../glasses/headGestures';
import { h } from '../dom';
import type { PhoneView, ViewContext } from './context';
import './setup.css';

/* =============================================================================================
 * Pure parts (no DOM, no clock): tested in tests/setupView.test.ts.
 * ============================================================================================= */

const RAD = Math.PI / 180;

/** Angle between two readings, in degrees. 0 when either has no direction. */
export function angleDeg(a: Vec3, b: Vec3): number {
  const la = Math.hypot(a.x, a.y, a.z);
  const lb = Math.hypot(b.x, b.y, b.z);
  if (!(la > 0) || !(lb > 0)) return 0;
  const cos = (a.x * b.x + a.y * b.y + a.z * b.z) / (la * lb);
  return Math.acos(Math.min(1, Math.max(-1, cos))) / RAD;
}

/** How far the two calibrated poses are from straight ahead, in whole degrees. */
export function poseAngles(calibration: Pick<HeadCalibration, 'neutral' | 'right' | 'up'>): { right: number; up: number } {
  return {
    right: Math.round(angleDeg(calibration.neutral, calibration.right)),
    up: Math.round(angleDeg(calibration.neutral, calibration.up)),
  };
}

/* ----- sensitivity ----- */

export interface SensitivityStep {
  /** Settings.headSensitivity for this step. */
  value: number;
  label: string;
}

/** Five steps over the detector's range, 0.6 (easy) to 1.4 (strict). */
export const SENSITIVITY_STEPS: readonly SensitivityStep[] = [
  { value: 0.6, label: 'Easiest' },
  { value: 0.8, label: 'Easy' },
  { value: 1, label: 'Normal' },
  { value: 1.2, label: 'Firm' },
  { value: 1.4, label: 'Strict' },
];

const NORMAL_STEP = 2;

/** The step nearest to a stored sensitivity. Anything that is not a number reads as Normal. */
export function sensitivityStep(value: number): number {
  if (!Number.isFinite(value)) return NORMAL_STEP;
  let best = 0;
  SENSITIVITY_STEPS.forEach((step, i) => {
    if (Math.abs(step.value - value) < Math.abs(SENSITIVITY_STEPS[best].value - value) - 1e-9) best = i;
  });
  return best;
}

/** The sensitivity a step stands for; a step outside the list is clamped. */
export function sensitivityValue(step: number): number {
  const index = Number.isFinite(step) ? Math.min(SENSITIVITY_STEPS.length - 1, Math.max(0, Math.round(step))) : NORMAL_STEP;
  return SENSITIVITY_STEPS[index].value;
}

/** What a step means for the wearer: how far, relative to the calibrated pose, the head must go. */
export function sensitivityNote(step: number): string {
  const value = sensitivityValue(step);
  const label = SENSITIVITY_STEPS[sensitivityStep(value)].label;
  return `${label}: a gesture needs about ${Math.round(TUNING.enter * value * 100)}% of your calibrated tilt or look-up.`;
}

/* ----- gestures ----- */

export const GESTURE_ACTIONS: Record<HeadGesture, { name: string; action: string }> = {
  right: { name: 'Tilt right', action: 'next step' },
  left: { name: 'Tilt left', action: 'previous step' },
  up: { name: 'Look up', action: 'tap (start the timer, count, or check off)' },
};

/** "Tilt right → next step": what a detected gesture would do on a protocol step. */
export function describeGesture(gesture: HeadGesture): string {
  const { name, action } = GESTURE_ACTIONS[gesture];
  return `${name} → ${action}`;
}

export const DETECTOR_STATE_TEXT: Record<DetectorState, string> = {
  invalid: 'The saved calibration cannot be used. Recalibrate.',
  away: 'Not ready: hold your head straight for a moment.',
  idle: 'Ready. Try a gesture.',
  moving: 'Moving…',
  hold: 'Holding. Now come back to straight ahead.',
  settle: 'Back at straight ahead…',
  down: 'Looking down: ignored.',
};

/** The meter shows this many calibrated poses either side of neutral. */
export const METER_RANGE = 1.6;

/** Where a tilt or pitch fraction sits on the meter, in percent from the low edge (kept inside the frame). */
export function meterPosition(value: number, range: number = METER_RANGE): number {
  if (!Number.isFinite(value)) return 50;
  return Math.min(97, Math.max(3, 50 + (value / range) * 50));
}

const percent = (fraction: number): string => `${Math.round(Math.abs(fraction) * 100)}%`;

/** The meter in words, for the line under it. */
export function meterReadout(debug: Pick<DetectorDebug, 'tilt' | 'pitch' | 'threshold'>): string {
  const tilt = `Tilt ${debug.tilt < 0 ? 'left' : 'right'} ${percent(debug.tilt)}`;
  const pitch = `${debug.pitch < 0 ? 'Down' : 'Up'} ${percent(debug.pitch)}`;
  return `${tilt} · ${pitch} · a gesture needs ${percent(debug.threshold)}`;
}

/* ----- simulated motion ----- */

export type SimPose = 'neutral' | 'right' | 'left' | 'up' | 'down';

/**
 * Gravity vectors for a simulated head. Neutral, tilt right and look up are the poses measured
 * on G2 hardware that the head-gesture tests use; tilt left is the mirror image of tilt right
 * (the same chin lift, the opposite roll) and look down the opposite of look up.
 */
export const SIM_POSES: Record<SimPose, Vec3> = {
  neutral: { x: -0.06, y: -0.05, z: 1.0 },
  right: { x: 0.24, y: 0.39, z: 0.86 },
  left: { x: 0.15, y: -0.51, z: 0.85 },
  up: { x: 0.54, y: -0.12, z: 0.74 },
  down: { x: -0.45, y: 0, z: 0.89 },
};

export const SIM_POSE_LABELS: Record<SimPose, string> = {
  neutral: 'Straight',
  right: 'Tilt right',
  left: 'Tilt left',
  up: 'Look up',
  down: 'Look down',
};

export const SIM_ORDER: readonly SimPose[] = ['neutral', 'right', 'left', 'up', 'down'];

/** The glasses report at about 10 Hz at their fastest pace. */
export const SIM_INTERVAL_MS = 100;

/**
 * A head that holds one pose at a time and takes a moment to move to the next, read as a noisy
 * gravity vector. For trying the screens without glasses; `rng` is injected for tests.
 */
export class SimulatedHead {
  private from: Vec3 = SIM_POSES.neutral;
  private to: Vec3 = SIM_POSES.neutral;
  private movedAt = -Infinity;
  private held: SimPose = 'neutral';

  constructor(
    private readonly rng: () => number = Math.random,
    /** Standard deviation per axis; resting noise on the glasses is about 0.015 in total. */
    private readonly noise: number = 0.008,
    private readonly moveMs: number = 300,
  ) {}

  /** The pose being held (or moved to). */
  get pose(): SimPose {
    return this.held;
  }

  /** Starts moving to `pose` at time `t`. */
  hold(pose: SimPose, t: number): void {
    this.from = this.at(t);
    this.to = SIM_POSES[pose];
    this.movedAt = t;
    this.held = pose;
  }

  /** The reading at time `t`. */
  sample(t: number): HeadSample {
    const v = this.at(t);
    return { x: v.x + this.noise * this.gaussian(), y: v.y + this.noise * this.gaussian(), z: v.z + this.noise * this.gaussian(), t };
  }

  private at(t: number): Vec3 {
    const f = this.moveMs > 0 ? Math.min(1, Math.max(0, (t - this.movedAt) / this.moveMs)) : 1;
    return {
      x: this.from.x + (this.to.x - this.from.x) * f,
      y: this.from.y + (this.to.y - this.from.y) * f,
      z: this.from.z + (this.to.z - this.from.z) * f,
    };
  }

  private gaussian(): number {
    return Math.sqrt(-2 * Math.log(1 - this.rng())) * Math.cos(2 * Math.PI * this.rng());
  }
}

/* ----- calibration wizard ----- */

export type WizardPose = 'neutral' | 'right' | 'up';

export const WIZARD_POSES: readonly WizardPose[] = ['neutral', 'right', 'up'];

export const POSE_TEXT: Record<WizardPose, { short: string; instruction: string; detail: string; further: string }> = {
  neutral: {
    short: 'Straight ahead',
    instruction: 'Look straight ahead, as you would at the bench',
    detail: 'Stand or sit the way you work. Tap Start, look ahead and hold still for a few seconds, then look back here.',
    further: '',
  },
  right: {
    short: 'Tilt right',
    instruction: 'Tilt your head toward your right shoulder and hold',
    detail: 'Right ear toward the shoulder, as far as you want "next step" to need. Tap Start, hold the tilt for a few seconds, then look back here.',
    further: 'Tilt further',
  },
  up: {
    short: 'Look up',
    instruction: 'Look up a little and hold',
    detail: 'Raise your chin as far as you want a tap to need, without tilting sideways. Tap Start, hold for a few seconds, then look back here.',
    further: 'Look up further',
  },
};

export const NO_DATA_MESSAGE = 'No motion data from the glasses. Wear them, keep the app open on the glasses, and try again.';

export interface WizardOptions {
  /** After Start: time to get into the pose before anything can be captured. */
  readyMs: number;
  /** No sample for this long is "no motion data". */
  noDataMs: number;
  /** How far back the steadiness is judged. */
  windowMs: number;
  /** A pose held steady for this long is captured by itself. */
  steadyMs: number;
  /** Fewer samples than this are never captured automatically. */
  minSamples: number;
  /** Largest spread (radians for a gravity vector) that still counts as steady; see PoseRecorder. */
  maxSpread: number;
}

export const WIZARD_DEFAULTS: WizardOptions = {
  readyMs: 3000,
  noDataMs: 4000,
  // Long enough to hold five samples of a stream that only runs at 2 Hz.
  windowMs: 2500,
  steadyMs: 1000,
  minSamples: 5,
  maxSpread: 0.05,
};

/**
 * - `idle`: the pose is explained; waiting for Start.
 * - `ready`: counting down while the wearer gets into the pose.
 * - `recording`: capturing as soon as the pose has been held steady.
 * - `paused`: the tab was left; nothing is listened to.
 * - `failed`: all three poses were taken but validateCalibration rejected them.
 * - `done`: `calibration` is ready to be stored.
 */
export type WizardPhase = 'idle' | 'ready' | 'recording' | 'paused' | 'failed' | 'done';

export type WizardEvent =
  | { kind: 'captured'; pose: WizardPose }
  | { kind: 'done'; calibration: HeadCalibration }
  | { kind: 'failed'; reason: string };

export type CaptureResult = WizardEvent | { kind: 'refused'; reason: string };

export type Steadiness = 'none' | 'moving' | 'close' | 'steady';

export interface WizardStatus {
  phase: WizardPhase;
  /** 0-based index of the pose being taken. */
  step: number;
  pose: WizardPose;
  /** Whole seconds until recording starts; 0 outside the countdown. */
  countdown: number;
  /** `close`: steady, but too near the straight-ahead pose to be a tilt or a look up. */
  steadiness: Steadiness;
  /** 0 to 1: how much of the hold has been seen while recording. */
  progress: number;
  /** How much the last few readings wobble, in degrees. Undefined without readings. */
  movementDeg: number | undefined;
  /** No sample has arrived for `noDataMs`. */
  silent: boolean;
  /** Why the finished calibration was rejected (phase `failed`). */
  reason: string;
}

const MAX_WINDOW = 64;
const MIN_STEADY_SAMPLES = 3;

/**
 * The calibration as a state machine: three held poses, one after the other, each started by
 * the wearer and captured once the head has been still for about a second of recording.
 *
 * Starting each pose by hand is deliberate. The wearer reads the phone between poses, which
 * means looking down and holding still: capturing that as "look up" would turn every glance
 * at the bench into a tap.
 *
 * No clock and no DOM: the caller passes the time with every call. `now` is the caller's
 * clock and is only compared with itself; sample timestamps are only compared with each other.
 */
export class CalibrationWizard {
  private readonly options: WizardOptions;
  private current: WizardPhase = 'idle';
  private index = 0;
  private poses: Vec3[] = [];
  private window: HeadSample[] = [];
  private startedAt: number;
  private lastDataAt: number;
  private silent = false;
  private failure = '';
  private made: HeadCalibration | undefined;

  constructor(now: number, options: Partial<WizardOptions> = {}) {
    this.options = { ...WIZARD_DEFAULTS, ...options };
    this.startedAt = now;
    this.lastDataAt = now;
  }

  get phase(): WizardPhase {
    return this.current;
  }

  get step(): number {
    return this.index;
  }

  /** The finished calibration (phase `done`). */
  get calibration(): HeadCalibration | undefined {
    return this.made;
  }

  /** How far each pose taken so far is from the straight-ahead one, in whole degrees (0 for the first). */
  get angles(): number[] {
    return this.poses.map((pose) => Math.round(angleDeg(pose, this.poses[0])));
  }

  /** True while samples are wanted. */
  get listening(): boolean {
    return this.current === 'idle' || this.current === 'ready' || this.current === 'recording';
  }

  /** Starts the countdown for the current pose. */
  start(now: number): void {
    if (this.current !== 'idle' && this.current !== 'ready' && this.current !== 'recording') return;
    this.current = 'ready';
    this.startedAt = now;
    // "Try again" after a silence gets a full wait before the stream is called silent again.
    this.lastDataAt = now;
    this.silent = false;
    this.window = [];
  }

  /** Feeds one sample. Returns what it led to, if anything. */
  sample(sample: HeadSample, now: number): WizardEvent | undefined {
    if (!this.listening) return undefined;
    if (![sample.x, sample.y, sample.z, sample.t].every(Number.isFinite)) return undefined;
    this.lastDataAt = now;
    this.silent = false;
    this.advance(now);

    const last = this.window[this.window.length - 1];
    // After a pause in the stream (or a clock that went backwards) the older samples say nothing about a hold.
    if (last && !(sample.t - last.t >= 0 && sample.t - last.t <= TUNING.gapMs)) this.window = [];
    this.window.push(sample);
    while (this.window.length > MAX_WINDOW || (this.window.length > 1 && sample.t - this.window[0].t > this.options.windowMs)) {
      this.window.shift();
    }

    if (this.current !== 'recording') return undefined;
    const held = this.held();
    if (!held || held.spanMs < this.options.steadyMs || held.samples.length < this.options.minSamples || this.tooClose(held.pose)) {
      return undefined;
    }
    const recorder = new PoseRecorder({
      minSamples: this.options.minSamples, minSpanMs: this.options.steadyMs, maxSpread: this.options.maxSpread,
    });
    held.samples.forEach((s) => recorder.add(s));
    const result = recorder.result();
    return result?.steady ? this.accept(result.pose, now) : undefined;
  }

  /** Moves time on without a sample: ends the countdown and notices a silent stream. */
  tick(now: number): void {
    if (!this.listening) return;
    this.advance(now);
    if (now - this.lastDataAt >= this.options.noDataMs) this.noData();
  }

  /** The stream is known to be dead (the glasses refused, or nothing arrives). */
  noData(): void {
    if (!this.listening) return;
    this.silent = true;
    this.current = 'idle';
    this.window = [];
  }

  /**
   * The Capture button: takes the pose as it is now, without waiting for the full steady hold.
   * It uses the stretch for which the head has been still up to this moment (a few samples are
   * enough) and allows twice the wobble of the automatic capture, but not a head that is moving.
   */
  capture(now: number): CaptureResult {
    const refuse = (reason: string): CaptureResult => ({ kind: 'refused', reason });
    this.advance(now);
    if (this.current !== 'recording') return refuse('Tap Start first, then hold the pose.');
    if (!this.window.length || now - this.lastDataAt > TUNING.gapMs) return refuse('No motion data yet. Hold the pose for a moment, then tap Capture.');
    if (this.window.length < MIN_STEADY_SAMPLES) return refuse('Not enough motion data yet. Hold the pose for a moment, then tap Capture.');
    const held = this.held(2 * this.options.maxSpread);
    if (!held) return refuse('Too much movement. Hold the pose still, then tap Capture.');
    if (this.tooClose(held.pose)) {
      return refuse(`That is too close to straight ahead. ${POSE_TEXT[WIZARD_POSES[this.index]].further}, then tap Capture.`);
    }
    return this.accept(held.pose, now);
  }

  /** Takes the current pose again, from the countdown. */
  retry(now: number): void {
    if (this.current !== 'ready' && this.current !== 'recording') return;
    this.start(now);
  }

  /** Goes back to the previous pose and forgets it. */
  back(now: number): void {
    if (this.current !== 'idle' || this.index === 0) return;
    this.index -= 1;
    this.poses.length = this.index;
    this.begin(now);
  }

  /** Starts again from the first pose (after a rejected calibration, or at any time). */
  restart(now: number): void {
    this.index = 0;
    this.poses = [];
    this.failure = '';
    this.made = undefined;
    this.begin(now);
  }

  /** The tab was left: stop listening, keep the poses taken so far. */
  pause(): void {
    if (this.listening) this.current = 'paused';
  }

  resume(now: number): void {
    if (this.current === 'paused') this.begin(now);
  }

  status(now: number): WizardStatus {
    const recording = this.current === 'recording';
    const held = this.listening ? this.held() : undefined;
    let steadiness: Steadiness = 'none';
    if (this.listening && this.window.length >= MIN_STEADY_SAMPLES) {
      steadiness = !held ? 'moving' : this.tooClose(held.pose) ? 'close' : 'steady';
    }
    const progress = recording && held && steadiness === 'steady'
      ? Math.min(1, held.spanMs / this.options.steadyMs, held.samples.length / this.options.minSamples)
      : 0;
    return {
      phase: this.current,
      step: this.index,
      pose: WIZARD_POSES[this.index],
      countdown: this.current === 'ready' ? Math.max(1, Math.ceil((this.options.readyMs - (now - this.startedAt)) / 1000)) : 0,
      steadiness,
      progress,
      movementDeg: this.listening ? this.movement() : undefined,
      silent: this.silent,
      reason: this.failure,
    };
  }

  private begin(now: number): void {
    this.current = 'idle';
    this.startedAt = now;
    this.lastDataAt = now;
    this.silent = false;
    this.window = [];
  }

  /**
   * Ends the countdown. The hold is counted from here, not from the countdown: someone who
   * watches the numbers run down is still looking at the phone, and holding it still, so a
   * pose captured the instant the countdown ends would be the head bent over the phone.
   */
  private advance(now: number): void {
    if (this.current !== 'ready' || now - this.startedAt < this.options.readyMs) return;
    this.current = 'recording';
    this.window = [];
  }

  /** A tilt or a look up within a few degrees of straight ahead is the wearer not having moved yet. */
  private tooClose(pose: Vec3): boolean {
    return this.index > 0 && angleDeg(pose, this.poses[0]) < TUNING.minPoseDeg;
  }

  /** The stretch, counted back from the newest sample, over which the head has been steady. */
  private held(maxSpread: number = this.options.maxSpread): { pose: Vec3; spanMs: number; samples: HeadSample[] } | undefined {
    const w = this.window;
    const recorder = new PoseRecorder({ minSamples: MIN_STEADY_SAMPLES, minSpanMs: 0, maxSpread });
    let from = -1;
    let pose: Vec3 | undefined;
    for (let i = w.length - 1; i >= 0; i -= 1) {
      recorder.add(w[i]);
      const result = recorder.result();
      if (!result) continue;
      if (result.spread > maxSpread) break;
      from = i;
      pose = result.pose;
    }
    if (from < 0 || !pose) return undefined;
    return { pose, spanMs: w[w.length - 1].t - w[from].t, samples: w.slice(from) };
  }

  /** The wobble of the newest few readings: the same ones that decide between "moving" and "steady". */
  private movement(): number | undefined {
    const recorder = new PoseRecorder({ minSamples: MIN_STEADY_SAMPLES, minSpanMs: 0 });
    this.window.slice(-MIN_STEADY_SAMPLES).forEach((s) => recorder.add(s));
    const result = recorder.result();
    return result && Number.isFinite(result.spread) ? result.spread / RAD : undefined;
  }

  private accept(pose: Vec3, now: number): WizardEvent {
    const taken = WIZARD_POSES[this.index];
    this.poses[this.index] = pose;
    if (this.index < WIZARD_POSES.length - 1) {
      this.index += 1;
      this.begin(now);
      return { kind: 'captured', pose: taken };
    }
    const calibration: HeadCalibration = { neutral: this.poses[0], right: this.poses[1], up: this.poses[2], createdAt: now };
    const check = validateCalibration(calibration);
    this.window = [];
    if (check.ok) {
      this.current = 'done';
      this.made = calibration;
      return { kind: 'done', calibration };
    }
    this.current = 'failed';
    this.failure = check.reason;
    return { kind: 'failed', reason: check.reason };
  }
}

/** The word in the steadiness indicator. */
export function steadinessLabel(status: Pick<WizardStatus, 'phase' | 'steadiness' | 'silent' | 'countdown'>): string {
  if (status.silent) return 'No data';
  if (status.phase === 'ready') return `Starts in ${status.countdown}`;
  switch (status.steadiness) {
    case 'none':
      return 'Waiting';
    case 'moving':
      return 'Moving';
    case 'close':
      return 'Too close';
    case 'steady':
      return 'Steady';
  }
}

/** The one-line status under the instruction. */
export function wizardStatusText(status: WizardStatus): string {
  switch (status.phase) {
    case 'idle':
      if (status.silent) return 'Waiting for motion data.';
      return status.steadiness === 'none' ? 'Waiting for motion data…' : 'Ready when you are. Tap Start, then take the pose.';
    case 'ready':
      return `Get into the pose. Recording starts in ${status.countdown}…`;
    case 'recording':
      switch (status.steadiness) {
        case 'none':
          return 'Recording. Waiting for motion data…';
        case 'moving':
          return 'Recording. Moving: hold still.';
        case 'close':
          return `Too close to straight ahead. ${POSE_TEXT[status.pose].further}.`;
        case 'steady':
          return 'Steady. Keep holding…';
      }
      return '';
    case 'paused':
      return 'Paused. The poses taken so far are kept.';
    case 'failed':
      return 'Nothing was saved. Start over and take the three poses again.';
    case 'done':
      return 'Calibration saved.';
  }
}

/** validateCalibration's reason as a sentence for the phone page, with what to do differently where that is known. */
export function failureText(reason: string): string {
  const text = reason.trim();
  if (!text) return 'These poses cannot be used.';
  const sentence = `${text[0].toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? '' : '.'}`;
  let advice = '';
  if (/same direction/.test(text)) advice = ' Tilt sideways for the one, and lift your chin without tilting for the other.';
  else if (/too far/.test(text)) advice = ' A smaller movement is enough.';
  else if (/too close/.test(text)) advice = ' Move further for that pose.';
  else if (/magnitude/.test(text)) advice = ' Hold each pose still while it is recorded.';
  return sentence + advice;
}

/** Why hands-free is off for the moment, or why the calibration stopped listening; '' when neither. */
export type WizardPause = '' | 'left' | 'idle';

export const PAUSE_TEXT: Record<Exclude<WizardPause, ''>, string> = {
  left: 'Paused when you left this tab. The poses taken so far are kept.',
  idle: 'Paused after three minutes without a pose, to save the battery of the glasses. The poses taken so far are kept.',
};

/**
 * Whether a second tap on a two-step button counts as the confirmation. One that follows the
 * first within `guardMs` is the same touch bouncing (or a double tap out of habit), not a decision.
 */
export function confirmsTap(armedAt: number | undefined, now: number, guardMs: number = CONFIRM_GUARD_MS, windowMs: number = CONFIRM_MS): boolean {
  if (armedAt === undefined) return false;
  const since = now - armedAt;
  return since >= guardMs && since <= windowMs;
}

/**
 * Whether hands-free has to be switched off for the moment: poses are being taken from the
 * real glasses while they would act on them. A held tilt or look up is exactly what the
 * glasses read as "next step" or a tap, so recalibrating with a step open would move the protocol.
 * The same goes for the test (`testing`): a gesture tried there must only be shown, not carried out.
 */
export function mustSuspendHandsFree(
  wizard: { listening: boolean } | undefined, realMotion: boolean, settings: Pick<Settings, 'handsFree' | 'headCalibration'>, testing = false,
): boolean {
  return posesAreTaken(wizard, testing) && realMotion && settings.handsFree && !!settings.headCalibration;
}

/** Whether the phone is reading head poses right now: the calibration is listening, or the test runs. */
export function posesAreTaken(wizard: { listening: boolean } | undefined, testing: boolean): boolean {
  return (!!wizard && wizard.listening) || testing;
}

/** What the test card says above the meter. It promises "never changes the protocol" only while that holds. */
export function testIntroText(glassesAct: boolean): string {
  return glassesAct
    ? 'Try each gesture here before the bench.'
    : 'Try each gesture here before the bench. The test only shows what a gesture would do: it never changes the protocol on the glasses.';
}

/* =============================================================================================
 * The view.
 * ============================================================================================= */

const APP_NAME = 'Lab Protocols';
const LOG_SIZE = 5;
const CONFIRM_MS = 4000;
const CONFIRM_GUARD_MS = 500;
const TICK_MS = 250;
/** The test stops by itself this long after it was started or last saw a gesture: the stream costs the glasses battery. */
const TEST_MAX_MS = 3 * 60_000;
/** A calibration left open stops listening this long after the last thing that happened in it, for the same reason. */
const WIZARD_IDLE_MS = 3 * 60_000;

const TOUCH_GESTURES: ReadonlyArray<[string, string]> = [
  ['Tap', 'On a step: start its timer, count one repetition, or check the step off and move on. On a step longer than one screen: turn the page first. On a list: select.'],
  ['Swipe down / up', 'Next / previous step, or page of a long step. On a list: move the highlight.'],
  ['Double-tap', 'On a step: the protocol menu. On a list: back; on the library, the exit prompt.'],
];

const HEAD_GESTURES: ReadonlyArray<[string, string]> = [
  ['Tilt right, then back', 'Next step, or the next page of a long step.'],
  ['Tilt left, then back', 'Previous step, or the previous page of a long step.'],
  ['Look up, then back', 'The same as a tap: start the timer, count, or check off; on a long step, turn the page first.'],
  ['Look down', 'Ignored, so you can work at the bench.'],
];

const EXPECT: readonly string[] = [
  'A gesture is a deliberate hold: go to the pose, stay there for about half a second, and come back to straight ahead. It acts when you are back, not while you hold.',
  'Looking down at the bench is ignored. So is a pose you stay in for more than two seconds: that is posture, not a gesture.',
  'Head gestures only act on a protocol step. Lists and menus stay touch-only.',
  'So far this has only been tried on recorded motion, not on your glasses. Until you have calibrated and tried the test here, treat it as untested.',
  'Touch always keeps working, whether hands-free is on or off.',
  'Once calibrated, the protocol menu on the glasses (double-tap on a step) has a "Hands-free: on/off" row.',
];

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

function setAttr(el: HTMLElement, name: string, value: string): void {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

function show(el: HTMLElement, visible: boolean): void {
  if (el.hidden === visible) el.hidden = !visible;
}

function buzz(pattern: number | number[]): void {
  try {
    (navigator as Navigator & { vibrate?: (p: number | number[]) => boolean }).vibrate?.(pattern);
  } catch {
    // Not every WebView vibrates (iOS never does); the sound, the toast and the page say the same.
  }
}

/**
 * Short tones for "pose captured": while holding a pose the wearer is not looking at the phone.
 * Best effort: needs a touch on the page first (Start is one) and is silent on a muted phone.
 */
function createCue(): { unlock(): void; play(notes: readonly number[]): void } {
  let audio: AudioContext | undefined;
  return {
    unlock() {
      try {
        audio ??= new AudioContext();
        if (audio.state !== 'running') void audio.resume().catch(() => undefined);
      } catch {
        audio = undefined;
      }
    },
    play(notes) {
      const context = audio;
      if (!context || context.state !== 'running') return;
      try {
        const start = context.currentTime;
        notes.forEach((frequency, i) => {
          const osc = context.createOscillator();
          const gain = context.createGain();
          const at = start + i * 0.16;
          osc.frequency.value = frequency;
          gain.gain.setValueAtTime(0.0001, at);
          gain.gain.exponentialRampToValueAtTime(0.2, at + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.14);
          osc.connect(gain).connect(context.destination);
          osc.start(at);
          osc.stop(at + 0.15);
        });
      } catch {
        // Sound is a convenience only.
      }
    },
  };
}

function gestureTable(caption: string, rows: ReadonlyArray<[string, string]>): HTMLElement {
  return h('table', { class: 'setup-table' },
    h('caption', {}, caption),
    h('tbody', {}, ...rows.map(([gesture, effect]) => h('tr', {}, h('th', { scope: 'row' }, gesture), h('td', {}, effect)))),
  );
}

function formatWhen(t: number): string {
  const date = new Date(t);
  try {
    return date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return date.toLocaleString();
  }
}

/**
 * The Setup tab: head-gesture calibration, the hands-free switch, a live test, and the About
 * block. Everything is built once and then updated in place, so `update` never replaces a
 * control that has the focus.
 *
 * Simulated motion (offered only where there is no motion sensor) never reaches the store: a
 * calibration made from it describes nobody's head, so it is kept here as a practice
 * calibration and is gone when simulated motion is turned off or the page is reloaded.
 */
export function createSetupView(ctx: ViewContext, info: { version?: string } = {}): PhoneView {
  let state = ctx.store.get();
  let wizard: CalibrationWizard | undefined;
  let testing = false;
  let simMode = false;
  /** Settings made with simulated motion; shown in place of the stored ones while simulated motion is on. */
  let practice: Settings | undefined;
  let source: 'imu' | 'sim' | undefined;
  let streamToken = 0;
  let simTimer: ReturnType<typeof setInterval> | undefined;
  let tickTimer: ReturnType<typeof setInterval> | undefined;
  let confirmTimer: ReturnType<typeof setTimeout> | undefined;
  let removeArmedAt: number | undefined;
  /** Why the wizard is paused, when it is. */
  let pausedBy: WizardPause = '';
  let wizardActiveAt = 0;
  /** Hands-free was on when poses began to be taken from the glasses (calibration or test), and is off until that ends. */
  let handsFreeSuspended = false;
  let detector: HeadGestureDetector | undefined;
  let detectorKey = '';
  let checked: { calibration: HeadCalibration; problem: string } | undefined;
  let testSince = 0;
  let lastTestSampleAt = 0;
  let testSilent = false;
  let testSamples = 0;
  let testNote = '';
  const log: Array<{ t: number; gesture: HeadGesture }> = [];
  let logShown = -1;
  const sim = new SimulatedHead();
  const cue = createCue();

  const simActive = (): boolean => simMode && !ctx.imu.available;
  const canRun = (): boolean => ctx.imu.available || simMode;
  const settings = (): Settings => (simActive() && practice) || state.settings;
  const practising = (): boolean => simActive() && !!practice;
  /** Hands-free is off in the store only for the length of the test, and comes back when the test ends. */
  const pausedForTest = (): boolean => handsFreeSuspended && testing && !wizard;

  /** Changes the hands-free settings: the stored ones, or the practice ones while those are shown. */
  function change(patch: Partial<Settings>): void {
    if (practising() && practice) {
      const next = setSettings({ ...state, settings: practice }, patch).settings;
      practice = next.headCalibration ? next : undefined;
      return;
    }
    ctx.store.set(setSettings(ctx.store.get(), patch));
    state = ctx.store.get();
  }

  /* ---------- stream ---------- */

  const onSample = (sample: HeadSample): void => {
    const now = ctx.now();
    if (wizard) {
      const event = wizard.sample(sample, now);
      if (event) onWizardEvent(event);
      else renderWizard(now);
      return;
    }
    if (!testing || !detector) return;
    lastTestSampleAt = now;
    testSilent = false;
    testSamples += 1;
    // Only this view's own detector sees the sample: nothing is sent to the app or the glasses.
    const gesture = detector.push(sample);
    if (gesture) {
      log.unshift({ t: now, gesture });
      log.length = Math.min(log.length, LOG_SIZE);
      testSince = now;
      buzz(40);
      renderLog();
    }
    renderTest();
  };

  const onRefused = (): void => {
    wizard?.noData();
    if (testing) testSilent = true;
    render();
  };

  function startStream(): void {
    const token = ++streamToken;
    if (simActive()) {
      source = 'sim';
      simTimer = setInterval(() => onSample(sim.sample(ctx.now())), SIM_INTERVAL_MS);
    } else {
      source = 'imu';
      ctx.imu.subscribe(onSample).then(
        (ok) => {
          if (token !== streamToken) {
            // Stopped while the glasses were still answering: make sure the stream is not left running.
            if (source !== 'imu') ctx.imu.unsubscribe(onSample);
            return;
          }
          if (!ok) onRefused();
        },
        () => {
          if (token === streamToken) onRefused();
        },
      );
    }
    tickTimer = setInterval(onTick, TICK_MS);
  }

  function stopStream(): void {
    streamToken += 1;
    if (source === 'imu') ctx.imu.unsubscribe(onSample);
    clearInterval(simTimer);
    clearInterval(tickTimer);
    simTimer = undefined;
    tickTimer = undefined;
    source = undefined;
  }

  /**
   * Keeps the glasses from acting on poses made for the phone: hands-free is off in the store
   * exactly while poses are taken from the real glasses (by the calibration, or by the test,
   * which only shows what a gesture would do), and is put back when that ends: the calibration
   * cancelled, paused or rejected, the test stopped, timed out, or the tab left. A finished
   * calibration switches it on anyway.
   */
  function syncHandsFree(): void {
    const stored = ctx.store.get().settings;
    if (!handsFreeSuspended) {
      if (!mustSuspendHandsFree(wizard, !simActive(), stored, testing)) return;
      handsFreeSuspended = true;
      // Paused in the wiring where that is offered, so the saved setting is never touched: a page
      // closed mid-test, or a choice made on the glasses menu meanwhile, cannot be overwritten.
      if (ctx.pauseHandsFree) ctx.pauseHandsFree(true);
      else ctx.store.set(setSettings(ctx.store.get(), { handsFree: false }));
    } else if (!posesAreTaken(wizard, testing) || simActive()) {
      handsFreeSuspended = false;
      if (ctx.pauseHandsFree) ctx.pauseHandsFree(false);
      // Unless it was switched back on from the glasses menu, or the calibration is gone.
      else if (!stored.handsFree && stored.headCalibration) ctx.store.set(setSettings(ctx.store.get(), { handsFree: true }));
    }
    state = ctx.store.get();
  }

  /** Listens exactly while the wizard or the test needs samples, from the right source. */
  function syncStream(): void {
    syncHandsFree();
    const wanted = wizard ? wizard.listening : testing;
    const wantedSource = simActive() ? 'sim' : 'imu';
    if (source && (!wanted || source !== wantedSource)) stopStream();
    if (wanted && !source) startStream();
  }

  function onTick(): void {
    const now = ctx.now();
    if (wizard) {
      wizard.tick(now);
      if (wizard.listening && now - wizardActiveAt >= WIZARD_IDLE_MS) {
        wizard.pause();
        pausedBy = 'idle';
        syncStream();
        render();
      } else {
        renderWizard(now);
      }
      return;
    }
    if (!testing) return;
    if (now - testSince >= TEST_MAX_MS) {
      endTest('The test stopped by itself after three minutes, to save the battery of the glasses.');
      syncStream();
      render();
    } else if (!testSilent && now - lastTestSampleAt >= WIZARD_DEFAULTS.noDataMs) {
      testSilent = true;
      renderTest();
    }
  }

  /* ---------- actions ---------- */

  function startWizard(): void {
    if (!canRun()) return;
    cue.unlock();
    wizard = new CalibrationWizard(ctx.now());
    wizardActiveAt = ctx.now();
    pausedBy = '';
    endTest();
    disarmRemove();
    if (simActive()) sim.hold('neutral', ctx.now());
    syncStream();
    render();
  }

  function cancelWizard(): void {
    wizard = undefined;
    syncStream();
    render();
  }

  function onWizardEvent(event: WizardEvent): void {
    wizardActiveAt = ctx.now();
    if (event.kind === 'captured') {
      buzz(60);
      cue.play([880]);
      ctx.toast(`Captured: ${POSE_TEXT[event.pose].short.toLowerCase()}.`);
      renderWizard(ctx.now());
      return;
    }
    if (event.kind === 'failed') {
      buzz([60, 80, 60]);
      cue.play([330, 262]);
      syncStream();
      render();
      return;
    }
    buzz([60, 80, 120]);
    cue.play([660, 880, 1175]);
    const simulated = source === 'sim';
    wizard = undefined;
    // The new calibration switches hands-free on; there is nothing left to put back.
    handsFreeSuspended = false;
    log.length = 0;
    if (simulated) {
      // Simulated motion describes nobody's head: this calibration stays on this page.
      practice = { ...settings(), headCalibration: event.calibration, handsFree: true };
      ctx.toast('Practice calibration ready. Nothing was saved.');
    } else {
      change({ headCalibration: event.calibration, handsFree: true });
      ctx.toast('Calibration saved. Hands-free is on.');
    }
    // The test is offered, not started: while it runs the glasses ignore the head, and a wearer
    // who walks to the bench with the phone still on this tab must not be left without hands-free.
    syncStream();
    render();
  }

  function beginTest(): void {
    testing = true;
    testSilent = false;
    testSamples = 0;
    testNote = '';
    testSince = ctx.now();
    lastTestSampleAt = testSince;
    detector?.reset();
  }

  function endTest(note = ''): void {
    testing = false;
    testNote = note;
  }

  function toggleTest(): void {
    if (testing) endTest();
    else if (canRun()) beginTest();
    syncStream();
    render();
  }

  function toggleSim(): void {
    simMode = !simMode;
    if (simMode) {
      sim.hold('neutral', ctx.now());
    } else {
      practice = undefined;
      // Without a motion source there is nothing to run the wizard or the test on.
      if (!ctx.imu.available) {
        wizard = undefined;
        endTest();
      }
    }
    disarmRemove();
    syncStream();
    render();
  }

  function disarmRemove(): void {
    removeArmedAt = undefined;
    clearTimeout(confirmTimer);
    confirmTimer = undefined;
  }

  function removeCalibration(): void {
    const now = ctx.now();
    if (removeArmedAt === undefined) {
      removeArmedAt = now;
      confirmTimer = setTimeout(() => {
        removeArmedAt = undefined;
        renderSettings();
      }, CONFIRM_MS);
      renderSettings();
      return;
    }
    // A second tap right on the heels of the first is a bounce or a double tap, not a decision.
    if (!confirmsTap(removeArmedAt, now)) return;
    disarmRemove();
    const wasPractice = practising();
    endTest();
    change({ headCalibration: undefined, handsFree: false });
    ctx.toast(wasPractice ? 'Practice calibration removed.' : 'Calibration removed. Hands-free is off.');
    syncStream();
    render();
  }

  /* ---------- elements: no motion sensor ---------- */

  const noticeText = h('p', {});
  const simToggle = h('button', { class: 'btn small', type: 'button', 'data-action': 'sim-toggle', 'aria-pressed': 'false', onClick: toggleSim }, 'Try with simulated motion');
  const notice = h('div', { class: 'card setup-card setup-notice', 'data-role': 'notice' },
    h('h3', {}, 'Head gestures need the real glasses'),
    noticeText,
    h('div', { class: 'row wrap' }, simToggle),
  );

  /** Buttons that hold the simulated head in a pose; one panel in the wizard and one in the test. */
  function simPanel(hint: string): { panel: HTMLElement; buttons: HTMLButtonElement[] } {
    const buttons = SIM_ORDER.map((pose) => h('button', {
      class: 'btn setup-sim-btn', type: 'button', 'data-pose': pose, 'aria-pressed': 'false',
      onClick: () => {
        sim.hold(pose, ctx.now());
        renderSim();
      },
    }, SIM_POSE_LABELS[pose]));
    const panel = h('div', { class: 'setup-sim', role: 'group', 'aria-label': 'Simulated head', 'data-role': 'sim' },
      h('p', { class: 'sub setup-sub' }, 'Simulated head'),
      h('div', { class: 'setup-sim-grid' }, ...buttons),
      h('p', { class: 'meta' }, hint),
    );
    return { panel, buttons };
  }
  const wizardSim = simPanel('A practice run: nothing is saved. The simulated head stays in a pose until you pick another.');
  const testSim = simPanel('For a gesture: pick a pose, wait about a second, then pick Straight.');

  /* ---------- elements: not calibrated ---------- */

  const introTitle = h('h3', { tabindex: -1 }, 'Not calibrated yet');
  const introHint = h('p', { class: 'meta', 'data-role': 'intro-hint' });
  const startButton = h('button', { class: 'btn primary', type: 'button', 'data-action': 'calibrate', onClick: startWizard }, 'Start calibration');
  const intro = h('div', { class: 'card setup-card', 'data-role': 'intro' },
    introTitle,
    h('p', {}, 'Calibration takes about a minute: three poses, each held still for a moment, with the glasses on. Do it standing or sitting the way you work at the bench, before you put gloves on.'),
    introHint,
    h('div', { class: 'row wrap' }, startButton),
  );

  /* ---------- elements: wizard ---------- */

  const wizTitle = h('h3', { tabindex: -1 }, 'Calibration');
  const wizCount = h('p', { class: 'meta', 'data-role': 'wizard-count' });
  const stepItems = WIZARD_POSES.map((pose) => {
    const num = h('span', { class: 'setup-step-num', 'aria-hidden': 'true' });
    const label = h('span', { class: 'setup-step-label' });
    return { item: h('li', { class: 'setup-step', 'data-pose': pose }, num, label), num, label };
  });
  const instruction = h('p', { class: 'setup-instruction', 'data-role': 'wizard-instruction' });
  const detail = h('p', { class: 'setup-detail' });
  const wizStatus = h('p', { class: 'setup-status', role: 'status', 'aria-live': 'polite', 'data-role': 'wizard-status' });
  const pill = h('span', { class: 'setup-pill', 'data-role': 'steadiness' });
  const barFill = h('div', { class: 'setup-bar-fill' });
  const bar = h('div', {
    class: 'setup-bar', role: 'progressbar', 'aria-label': 'Hold progress', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': 0,
  }, barFill);
  const steady = h('div', { class: 'setup-steady', 'data-level': 'none' }, pill, bar);
  const wizReadout = h('p', { class: 'meta setup-readout', 'data-role': 'wizard-readout' });
  const wizProblem = h('p', { class: 'setup-problem', role: 'alert', 'data-role': 'wizard-problem' });
  const wizSuspended = h('p', { class: 'meta', 'data-role': 'wizard-suspended' },
    'Hands-free is off while you calibrate, so the glasses do not act on these poses. Touch keeps working.');

  const wizStart = h('button', {
    class: 'btn primary', type: 'button', 'data-action': 'pose-start',
    onClick: () => {
      if (!wizard) return;
      cue.unlock();
      const now = ctx.now();
      if (wizard.status(now).silent) {
        // "Try again": ask the glasses for the stream once more, not only wait longer.
        stopStream();
      }
      wizard.start(now);
      wizardActiveAt = now;
      syncStream();
      renderWizard(now);
    },
  }, 'Start');
  const wizCapture = h('button', {
    class: 'btn primary', type: 'button', 'data-action': 'pose-capture',
    onClick: () => {
      if (!wizard) return;
      const result = wizard.capture(ctx.now());
      if (result.kind === 'refused') {
        ctx.toast(result.reason);
        renderWizard(ctx.now());
      } else {
        onWizardEvent(result);
      }
    },
  }, 'Capture now');
  const wizRetry = h('button', {
    class: 'btn', type: 'button', 'data-action': 'pose-retry',
    onClick: () => {
      wizard?.retry(ctx.now());
      wizardActiveAt = ctx.now();
      renderWizard(ctx.now());
    },
  }, 'Retry');
  const wizBack = h('button', {
    class: 'btn', type: 'button', 'data-action': 'pose-back',
    onClick: () => {
      wizard?.back(ctx.now());
      wizardActiveAt = ctx.now();
      renderWizard(ctx.now());
    },
  }, 'Redo previous pose');
  const wizResume = h('button', {
    class: 'btn primary', type: 'button', 'data-action': 'wizard-resume',
    onClick: () => {
      wizard?.resume(ctx.now());
      wizardActiveAt = ctx.now();
      pausedBy = '';
      syncStream();
      render();
    },
  }, 'Resume');
  const wizRestart = h('button', {
    class: 'btn primary', type: 'button', 'data-action': 'wizard-restart',
    onClick: () => {
      wizard?.restart(ctx.now());
      wizardActiveAt = ctx.now();
      if (simActive()) sim.hold('neutral', ctx.now());
      syncStream();
      render();
    },
  }, 'Start over');

  const wizardCard = h('div', { class: 'card setup-card setup-wizard', 'data-role': 'wizard' },
    h('div', { class: 'row between setup-card-head' },
      h('div', {}, wizTitle, wizCount),
      h('button', { class: 'btn', type: 'button', 'data-action': 'wizard-cancel', onClick: cancelWizard }, 'Cancel'),
    ),
    h('ol', { class: 'setup-steps' }, ...stepItems.map((step) => step.item)),
    instruction,
    detail,
    wizStatus,
    steady,
    wizReadout,
    wizProblem,
    wizSuspended,
    h('div', { class: 'row wrap setup-actions' }, wizStart, wizCapture, wizRetry, wizResume, wizRestart, wizBack),
    wizardSim.panel,
  );

  /* ---------- elements: calibrated ---------- */

  const settingsTitle = h('h3', { tabindex: -1 }, 'Hands-free');
  const practiceNote = h('p', { class: 'setup-caution', 'data-role': 'practice-note' },
    'Practice calibration, made with simulated motion. It is not saved, and nothing on this card reaches the glasses.');
  const switchState = h('span', { class: 'setup-switch-state', 'aria-hidden': 'true' });
  const handsFreeSwitch = h('button', {
    class: 'setup-switch', type: 'button', role: 'switch', 'aria-checked': 'false', 'data-action': 'hands-free',
    onClick: () => {
      if (pausedForTest()) {
        // It shows "On" although the store says off for the length of the test: switching it off means not putting it back.
        handsFreeSuspended = false;
      } else {
        change({ handsFree: !settings().handsFree });
        // Switched on in the middle of a test: the test still only shows.
        syncHandsFree();
      }
      render();
    },
  },
    h('span', { class: 'setup-switch-label' }, 'Head gestures on the glasses'),
    switchState,
    h('span', { class: 'setup-switch-track', 'aria-hidden': 'true' }, h('span', { class: 'setup-switch-knob' })),
  );
  const switchHint = h('p', { class: 'meta', 'data-role': 'switch-hint' });
  const settingsProblem = h('p', { class: 'setup-problem', role: 'alert', 'data-role': 'settings-problem' });

  const sensNote = h('p', { class: 'meta', 'data-role': 'sensitivity-note' });
  const sensButtons = SENSITIVITY_STEPS.map((step, i) => h('button', {
    class: 'setup-sens-btn', type: 'button', 'aria-pressed': 'false', 'data-step': i,
    onClick: () => {
      change({ headSensitivity: sensitivityValue(i) });
      render();
    },
  }, h('span', { class: 'setup-sens-num', 'aria-hidden': 'true' }, String(i + 1)), h('span', { class: 'setup-sens-word' }, step.label)));

  const madeOn = h('p', { class: 'meta', 'data-role': 'calibrated-on' });
  const recalibrate = h('button', { class: 'btn', type: 'button', 'data-action': 'recalibrate', onClick: startWizard }, 'Recalibrate');
  const removeButton = h('button', { class: 'btn danger setup-remove', type: 'button', 'data-action': 'remove', onClick: removeCalibration }, 'Remove calibration');

  const settingsCard = h('div', { class: 'card setup-card', 'data-role': 'settings' },
    settingsTitle,
    practiceNote,
    handsFreeSwitch,
    switchHint,
    settingsProblem,
    h('div', { class: 'setup-block' },
      h('h4', { id: 'setup-sens-title' }, 'Sensitivity'),
      h('p', { class: 'meta' }, 'How far you have to move for a gesture to count.'),
      h('div', { class: 'setup-sens', role: 'group', 'aria-labelledby': 'setup-sens-title' }, ...sensButtons),
      sensNote,
    ),
    h('div', { class: 'setup-block' },
      h('h4', {}, 'Calibration'),
      madeOn,
      h('div', { class: 'row wrap setup-actions' }, recalibrate, removeButton),
    ),
  );

  const testButton = h('button', { class: 'btn', type: 'button', 'data-action': 'test-toggle', onClick: toggleTest }, 'Start test');
  const testIntro = h('p', { class: 'meta', 'data-role': 'test-intro' }, testIntroText(false));
  const testProblem = h('p', { class: 'setup-caution', role: 'status', 'data-role': 'test-problem' });
  const dot = h('div', { class: 'setup-meter-dot' });
  // The side thresholds stop where looking down begins: below that everything is suspended.
  const aboveDown = `bottom:${100 - meterPosition(TUNING.down)}%`;
  const lineRight = h('div', { class: 'setup-meter-line is-v', style: aboveDown });
  const lineLeft = h('div', { class: 'setup-meter-line is-v', style: aboveDown });
  const lineUp = h('div', { class: 'setup-meter-line is-h' });
  const meter = h('div', {
    class: 'setup-meter is-off', role: 'img', 'data-role': 'meter',
    'aria-label': 'Head position. Across: tilt left and right. Up and down: looking up and down. Dashed lines mark how far a gesture needs.',
  },
    h('div', { class: 'setup-meter-down', style: `top:${meterPosition(TUNING.down)}%` }),
    h('div', { class: 'setup-meter-axis is-h' }),
    h('div', { class: 'setup-meter-axis is-v', style: aboveDown }),
    lineLeft, lineRight, lineUp,
    h('span', { class: 'setup-meter-label is-top' }, 'Up: tap'),
    h('span', { class: 'setup-meter-label is-right' }, 'Next'),
    h('span', { class: 'setup-meter-label is-left' }, 'Previous'),
    h('span', { class: 'setup-meter-label is-bottom' }, 'Down: ignored'),
    dot,
  );
  const testState = h('p', { class: 'setup-status', 'data-role': 'test-state' });
  const testReadout = h('p', { class: 'meta setup-readout', 'data-role': 'test-readout' });
  const logList = h('ol', { class: 'setup-log', 'data-role': 'gesture-log', 'aria-live': 'polite' });
  const logEmpty = h('p', { class: 'meta', 'data-role': 'log-empty' }, 'Nothing detected yet. Tilt or look up, hold for half a second, and come back.');

  const testCard = h('div', { class: 'card setup-card', 'data-role': 'test' },
    h('div', { class: 'row between setup-card-head' }, h('h3', {}, 'Test'), testButton),
    testIntro,
    testProblem,
    meter,
    testState,
    testReadout,
    h('h4', { class: 'sub setup-sub' }, 'Detected gestures'),
    logList,
    logEmpty,
    testSim.panel,
  );

  /* ---------- elements: fixed ---------- */

  const about = h('div', { class: 'card setup-card', 'data-role': 'about' },
    h('h3', {}, 'About'),
    h('p', {},
      h('strong', {}, APP_NAME),
      info.version ? h('span', { 'data-role': 'version' }, ` · version ${info.version}`) : false,
    ),
    h('p', { class: 'meta' }, 'Step-by-step lab protocols on Even Realities G2 glasses.'),
    h('h4', {}, 'Gestures'),
    gestureTable('Touch, on the temple of the glasses', TOUCH_GESTURES),
    gestureTable('Head, with hands-free on', HEAD_GESTURES),
  );

  const element = h('section', { class: 'stack setup' },
    h('div', { class: 'setup-head' },
      h('h2', {}, 'Setup'),
      h('p', { class: 'meta' }, 'Hands-free control for when you are wearing gloves: tilt your head right for the next step, left for the previous one, and look up for the tap.'),
    ),
    notice,
    intro,
    wizardCard,
    settingsCard,
    testCard,
    h('div', { class: 'card setup-card', 'data-role': 'expect' },
      h('h3', {}, 'What to expect'),
      h('ul', { class: 'setup-list' }, ...EXPECT.map((line) => h('li', {}, line))),
    ),
    about,
  );

  /* ---------- rendering ---------- */

  /**
   * A control that is hidden or disabled while it has the focus (Start, once tapped) hands the
   * focus to its card's heading, so a keyboard or a screen reader is not sent back to the top
   * of the page. The focus is never taken from anything else.
   */
  let focused: HTMLElement | undefined;
  const gone = (el: HTMLElement): boolean => !!el.closest('[hidden]') || (el as HTMLButtonElement).disabled === true;
  element.addEventListener('focusin', (event) => {
    focused = event.target instanceof HTMLElement ? event.target : undefined;
  });
  element.addEventListener('focusout', (event) => {
    // Losing the focus by being hidden is handled in keepFocus; anything else is the user moving on.
    if (!(event.target instanceof HTMLElement) || !gone(event.target)) focused = undefined;
  });
  function keepFocus(): void {
    const lost = focused;
    if (!lost || !gone(lost)) return;
    focused = undefined;
    const active = document.activeElement;
    if (active && active !== document.body && active !== lost) return;
    const heading = wizard ? wizTitle : settings().headCalibration ? settingsTitle : introTitle;
    heading.focus({ preventScroll: true });
  }

  function renderSim(): void {
    const on = simActive();
    show(wizardSim.panel, on);
    show(testSim.panel, on);
    if (!on) return;
    for (const { buttons } of [wizardSim, testSim]) {
      buttons.forEach((button) => setAttr(button, 'aria-pressed', String(button.dataset.pose === sim.pose)));
    }
  }

  function renderWizard(now: number): void {
    if (!wizard) return;
    const status = wizard.status(now);
    const { phase } = status;
    const text = POSE_TEXT[status.pose];
    const angles = wizard.angles;
    setText(wizCount, phase === 'failed' ? 'Not saved' : `Pose ${status.step + 1} of ${WIZARD_POSES.length}`);
    stepItems.forEach(({ item, num, label }, i) => {
      const done = i < status.step || phase === 'failed';
      const current = i === status.step && phase !== 'failed';
      item.classList.toggle('is-done', done);
      item.classList.toggle('is-current', current);
      if (current) setAttr(item, 'aria-current', 'step');
      else item.removeAttribute('aria-current');
      setText(num, done ? '✓' : String(i + 1));
      const short = POSE_TEXT[WIZARD_POSES[i]].short;
      setText(label, done && i > 0 && angles[i] !== undefined ? `${short} ${angles[i]}°` : short);
    });
    setText(instruction, phase === 'failed' ? 'These poses cannot be used' : text.instruction);
    setText(detail, text.detail);
    show(detail, phase === 'idle');
    setText(wizStatus, phase === 'paused' && pausedBy ? PAUSE_TEXT[pausedBy] : wizardStatusText(status));
    show(wizSuspended, handsFreeSuspended);

    const live = phase === 'ready' || phase === 'recording';
    const listening = live || phase === 'idle';
    show(steady, listening);
    setAttr(steady, 'data-level', status.silent ? 'none' : phase === 'ready' ? 'ready' : status.steadiness);
    setText(pill, steadinessLabel(status));
    const filled = Math.round(status.progress * 100);
    barFill.style.width = `${filled}%`;
    setAttr(bar, 'aria-valuenow', String(filled));
    show(wizReadout, listening && !status.silent);
    setText(wizReadout, status.movementDeg === undefined
      ? 'No readings yet.'
      : `Head movement ±${status.movementDeg.toFixed(1)}° · steady is under ±${(WIZARD_DEFAULTS.maxSpread / RAD).toFixed(1)}°`);

    const problem = phase === 'failed' ? failureText(status.reason) : status.silent ? NO_DATA_MESSAGE : '';
    setText(wizProblem, problem);
    show(wizProblem, problem !== '');

    show(wizStart, phase === 'idle');
    setText(wizStart, status.silent ? 'Try again' : 'Start');
    show(wizCapture, live);
    wizCapture.disabled = phase !== 'recording';
    show(wizRetry, live);
    show(wizBack, phase === 'idle' && status.step > 0);
    show(wizResume, phase === 'paused');
    show(wizRestart, phase === 'failed');
    keepFocus();
  }

  function ensureDetector(): void {
    const { headCalibration: calibration, headSensitivity } = settings();
    const key = calibration ? `${calibration.createdAt}:${headSensitivity}:${practising()}` : '';
    if (key === detectorKey) return;
    detectorKey = key;
    detector = calibration ? new HeadGestureDetector(calibration, { sensitivity: headSensitivity }) : undefined;
    if (!detector) return;
    const { threshold } = detector.debug;
    lineRight.style.left = `${meterPosition(threshold)}%`;
    lineLeft.style.left = `${meterPosition(-threshold)}%`;
    lineUp.style.top = `${meterPosition(-threshold)}%`;
  }

  function calibrationProblem(calibration: HeadCalibration): string {
    if (checked?.calibration !== calibration) {
      const check = validateCalibration(calibration);
      checked = { calibration, problem: check.ok ? '' : `The saved calibration cannot be used (${check.reason}). Recalibrate.` };
    }
    return checked.problem;
  }

  function renderSettings(): void {
    const current = settings();
    const calibration = current.headCalibration;
    if (!calibration) return;
    show(practiceNote, practising());
    // During the test the store says "off" so the glasses do not act; the switch keeps saying what was chosen.
    const paused = pausedForTest();
    const on = current.handsFree || paused;
    setAttr(handsFreeSwitch, 'aria-checked', String(on));
    setText(switchState, on ? 'On' : 'Off');
    const problem = calibrationProblem(calibration);
    setText(switchHint, practising()
      ? 'Practice only: the glasses are not affected.'
      : problem
        ? 'The glasses only react to touch until you recalibrate.'
        : paused
          ? 'Paused while the test runs: the glasses only react to touch. Stop the test and they follow your head again.'
          : current.handsFree
            ? 'On a protocol step the glasses follow your head. Touch keeps working.'
            : 'Off: the glasses only react to touch.');
    setText(settingsProblem, problem);
    show(settingsProblem, problem !== '');

    const step = sensitivityStep(current.headSensitivity);
    sensButtons.forEach((button, i) => setAttr(button, 'aria-pressed', String(i === step)));
    setText(sensNote, sensitivityNote(step));
    const angles = poseAngles(calibration);
    setText(madeOn, `Made ${formatWhen(calibration.createdAt)} · tilt ${angles.right}°, look up ${angles.up}°`);
    const armed = removeArmedAt !== undefined;
    setText(removeButton, armed ? 'Tap again to remove' : 'Remove calibration');
    removeButton.classList.toggle('is-armed', armed);
    recalibrate.disabled = !canRun();
  }

  function renderLog(): void {
    const stamp = log.length ? log[0].t + log.length : 0;
    if (stamp === logShown) return;
    logShown = stamp;
    show(logEmpty, log.length === 0);
    show(logList, log.length > 0);
    logList.replaceChildren(...log.map((entry) => h('li', {},
      h('span', { class: 'setup-log-time' }, new Date(entry.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })),
      h('span', {}, describeGesture(entry.gesture)),
    )));
  }

  function renderTest(): void {
    if (!settings().headCalibration) return;
    setText(testButton, testing ? 'Stop test' : 'Start test');
    testButton.disabled = !testing && !canRun();
    testButton.classList.toggle('primary', !testing);

    // Hands-free is paused for the test. It can still be on if it was switched on from somewhere else meanwhile.
    const glassesAct = testing && !practising() && source === 'imu' && state.settings.handsFree && state.screen.kind === 'step';
    setText(testIntro, testIntroText(glassesAct));
    let problem = testNote;
    if (testing && testSilent) problem = NO_DATA_MESSAGE;
    else if (glassesAct) {
      problem = 'Hands-free is on and a step is open on the glasses, so the glasses also act on the gestures you try now. Switch hands-free off above to test without that.';
    }
    setText(testProblem, problem);
    show(testProblem, problem !== '');

    const debug = detector?.debug;
    const live = testing && !!debug && testSamples > 0 && !testSilent;
    meter.classList.toggle('is-off', !live);
    show(dot, live);
    if (live && debug) {
      dot.style.left = `${meterPosition(debug.tilt)}%`;
      dot.style.top = `${meterPosition(-debug.pitch)}%`;
      dot.classList.toggle('is-hold', debug.state === 'hold' || debug.state === 'settle');
      setAttr(meter, 'data-state', debug.state);
      setText(testState, DETECTOR_STATE_TEXT[debug.state]);
      setText(testReadout, meterReadout(debug));
    } else {
      meter.removeAttribute('data-state');
      setText(testState, !testing
        ? (canRun() ? 'The test is off.' : 'The test needs motion data from the glasses.')
        : testSilent ? 'No motion data.' : 'Waiting for motion data…');
      setText(testReadout, debug ? `A gesture needs ${Math.round(debug.threshold * 100)}% of your calibrated pose.` : '');
    }
  }

  function render(): void {
    // Real motion data has appeared: the simulated head is no longer offered, and nothing made with it is kept.
    if (simMode && ctx.imu.available) {
      simMode = false;
      practice = undefined;
      wizard = undefined;
      endTest();
      syncStream();
    }
    const available = ctx.imu.available;
    const calibration = settings().headCalibration;
    if (!calibration && testing) {
      // Removed from somewhere else (a restore, another copy of the page).
      endTest();
      syncStream();
    }

    show(notice, !available);
    setText(noticeText, simMode
      ? 'Simulated motion is on, for trying these screens. A calibration made with it is practice only: it is never saved and never reaches the glasses.'
      : 'There is no motion sensor here: this page is running in a browser or the simulator, or the glasses could not be reached. Calibration and the test only work in the Even app, with the glasses on.');
    setText(simToggle, simMode ? 'Turn simulated motion off' : 'Try with simulated motion');
    setAttr(simToggle, 'aria-pressed', String(simMode));

    show(intro, !wizard && !calibration);
    startButton.disabled = !canRun();
    const hint = !available ? '' : ctx.glassesConnected() ? '' : 'The glasses do not seem to be connected. Put them on and open the app on them first.';
    setText(introHint, hint);
    show(introHint, hint !== '');
    show(wizardCard, !!wizard);
    show(settingsCard, !wizard && !!calibration);
    show(testCard, !wizard && !!calibration);

    ensureDetector();
    renderWizard(ctx.now());
    renderSettings();
    renderTest();
    renderLog();
    renderSim();
    keepFocus();
  }

  render();

  // A test nobody can see tests nothing, and it keeps hands-free paused: with the phone locked
  // or put away, the glasses have to follow the head again.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden' || !testing) return;
    endTest('The test stopped when this page went out of view.');
    syncStream();
    render();
  });

  return {
    element,
    update(next: AppState): void {
      state = next;
      render();
    },
    hide(): void {
      if (wizard?.listening) {
        wizard.pause();
        pausedBy = 'left';
      }
      endTest();
      disarmRemove();
      syncStream();
      stopStream();
      render();
    },
  };
}
