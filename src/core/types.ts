export interface StepTimer {
  /** Length of one round in seconds. */
  seconds: number;
  /** How many times the timer repeats (e.g. "wash 3 × 5 min" = 3). */
  rounds: number;
}

export interface Step {
  text: string;
  /** Safety / critical notes, shown highlighted under the step. */
  warnings: string[];
  /** Extra detail lines. */
  notes: string[];
  timer?: StepTimer;
  /** Section heading this step belongs to (e.g. "Day 1"). */
  section?: string;
}

export interface Protocol {
  id: string;
  title: string;
  materials: string[];
  steps: Step[];
  /** The text the protocol was written in; the editor round-trips this. */
  source: string;
  updatedAt: number;
}

export type TimerStatus = 'running' | 'roundDone' | 'done';

export interface TimerState {
  status: TimerStatus;
  /** 0-based index of the current (or last finished) round. */
  round: number;
  /** Wall-clock end of the current round, while running. */
  endsAt?: number;
  /** False until the user has seen that the timer finished. */
  acked: boolean;
}

export type RunEventKind =
  | 'started'
  | 'step-done'
  | 'timer-start'
  | 'timer-end'
  | 'timer-reset'
  | 'timer-extend'
  | 'jump'
  | 'finished';

export interface RunEvent {
  t: number;
  step: number;
  kind: RunEventKind;
  info?: string;
}

export interface Run {
  protocolId: string;
  startedAt: number;
  finishedAt?: number;
  /** Step the user is currently looking at. */
  stepIndex: number;
  /** stepIndex -> time it was checked off. */
  done: Record<number, number>;
  timers: Record<number, TimerState>;
  events: RunEvent[];
}

export type Screen =
  | { kind: 'library'; page: number }
  | { kind: 'menu'; protocolId: string }
  | { kind: 'step'; protocolId: string; page: number }
  | { kind: 'steps'; protocolId: string; page: number }
  | { kind: 'materials'; protocolId: string; page: number }
  | { kind: 'confirmRestart'; protocolId: string }
  | { kind: 'finished'; protocolId: string };

export interface AppState {
  protocols: Protocol[];
  /** At most one run per protocol, keyed by protocol id. */
  runs: Record<string, Run>;
  screen: Screen;
}

/** Input coming from the glasses (or the phone preview controls). */
export type Gesture =
  | { type: 'tap' }
  | { type: 'double' }
  | { type: 'up' }
  | { type: 'down' }
  | { type: 'select'; index: number }
  | { type: 'menu'; id: number };
