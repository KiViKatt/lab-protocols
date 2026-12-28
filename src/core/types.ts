export interface StepTimer {
  /** Length of one round in seconds. For a range ("2–3 min") this is the lower bound. */
  seconds: number;
  /** How many times the timer repeats (e.g. "wash 3 × 5 min" = 3). */
  rounds: number;
  /** Upper bound of a range, in seconds: the step should not run longer than this. */
  maxSeconds?: number;
}

export interface Step {
  /** The instruction, or the title of a card-style step. */
  text: string;
  /** Lines shown under the text exactly as written (card-style steps). */
  body: string[];
  /** Safety / critical notes, shown highlighted under the step. */
  warnings: string[];
  /** Extra detail lines. */
  notes: string[];
  timer?: StepTimer;
  /** Tally target: the step is repeated this many times, one tap each (e.g. 5 rinses). */
  count?: number;
  /** Stop point: has to be confirmed with a second tap and cannot be swiped past. */
  hold?: boolean;
  /** Section heading this step belongs to (e.g. "Day 1"). */
  section?: string;
  /** Index, within the protocol, of this step's first fill-in blank ("____"). */
  blankStart: number;
  /** Number of fill-in blanks in this step. */
  blankCount: number;
}

export interface Protocol {
  id: string;
  title: string;
  materials: string[];
  steps: Step[];
  /** The text the protocol was written in; the editor round-trips this. */
  source: string;
  updatedAt: number;
  /** Set for protocols that ship with the app. */
  builtin?: string;
}

export type TimerStatus = 'running' | 'roundDone' | 'done';

export interface TimerState {
  status: TimerStatus;
  /** 0-based index of the current (or last finished) round. */
  round: number;
  /** Wall-clock end of the current round, while running. */
  endsAt?: number;
  /** When the current round was started. */
  startedAt?: number;
  /** When the current round reached its time (it keeps counting up from here). */
  endedAt?: number;
  /** A range timer has passed its upper bound. */
  over?: boolean;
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
  | 'timer-over'
  | 'jump'
  | 'flag'
  | 'note'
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
  /** stepIndex -> taps so far on a tally step. */
  counts: Record<number, number>;
  events: RunEvent[];
}

export type Screen =
  | { kind: 'library'; page: number }
  | { kind: 'menu'; protocolId: string }
  | {
      kind: 'step';
      protocolId: string;
      page: number;
      /** A stop point has had its first tap and is waiting for the confirming one. */
      armed?: boolean;
      /** A swipe past an unconfirmed stop point was just refused. */
      blocked?: boolean;
      /** Finishing the run was just refused because one of its timers is still counting. */
      busy?: boolean;
    }
  | { kind: 'sections'; protocolId: string; page: number }
  | { kind: 'steps'; protocolId: string; page: number; section?: number }
  | { kind: 'materials'; protocolId: string; page: number }
  | { kind: 'confirmRestart'; protocolId: string }
  | { kind: 'finished'; protocolId: string };

export interface AppState {
  protocols: Protocol[];
  /** At most one run per protocol, keyed by protocol id. */
  runs: Record<string, Run>;
  /** Fill-in values per protocol, indexed by blank number. */
  values: Record<string, string[]>;
  /** Ids of built-in protocols this library has already been given (so deleted ones stay deleted). */
  builtins: string[];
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
