import type { HeadCalibration } from '../glasses/headGestures';
import type { PlanEvent } from './schedule';

export type { HeadCalibration, PlanEvent };

export interface StepTimer {
  /** Length of one round in seconds. For a range ("2–3 min") this is the lower bound. */
  seconds: number;
  /** How many times the timer repeats (e.g. "wash 3 × 5 min" = 3). */
  rounds: number;
  /** Upper bound of a range, in seconds: the step should not run longer than this. */
  maxSeconds?: number;
}

/** One line of a recipe's ingredient list. */
export interface Ingredient {
  /** What to add, without the amount ("ultrafiltered water"). */
  name: string;
  /** The amount at scale 1; missing for items without a fixed amount ("L-cysteine, per SOP"). */
  amount?: { value: number; unit: string };
  /** The amount exactly as the author wrote it ("80.0 g"), shown unchanged at scale 1. */
  amountText?: string;
  /** Optional third column, e.g. the final concentration ("1x", "10 mg/mL"). */
  note?: string;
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
  /** The card code ("15.2") when the step was written as a note card; its text starts with it. */
  code?: string;
  /** Set on the steps generated from a recipe's ingredient list: tap = "added". */
  ingredient?: Ingredient;
  /** Index, within the protocol, of this step's first fill-in blank ("____"). */
  blankStart: number;
  /** Number of fill-in blanks in this step. */
  blankCount: number;
}

export interface Protocol {
  id: string;
  title: string;
  materials: string[];
  /** A recipe's ingredients; a protocol with ingredients is listed under Recipes. */
  ingredients: Ingredient[];
  /** Batch size of a recipe as written ("500 mL"), and parsed when it is a plain amount. */
  makes?: { text: string; amount?: { value: number; unit: string } };
  /** Written steps that stand above the ingredient list, then one step per ingredient, then the other written steps. */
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
  | 'stop-confirmed'
  | 'undo'
  | 'jump'
  | 'flag'
  | 'note'
  /** An edit of the protocol text took something away from the run; `info` says what (timer, check-off, …). */
  | 'edit-drop'
  | 'finished';

export interface RunEvent {
  t: number;
  step: number;
  kind: RunEventKind;
  info?: string;
  /** The step's name as it read when this was logged, so later edits to the protocol cannot rewrite the record. */
  label?: string;
}

/**
 * What the printed record of a run needs besides its events, frozen when the run finished or
 * was archived. The protocol text keeps changing (edits, corrected built-ins) and the values
 * are retyped for the next run; a past record must not change with them.
 */
export interface RunSummary {
  /** The protocol's title at that time. */
  title: string;
  /** Every line that has a fill-in blank, as it read with this run's values (an open blank stays "____"). */
  valueLines: string[];
  /** How many steps the protocol had. */
  stepCount: number;
  /** Names of the steps that were not checked off. */
  unchecked: string[];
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
  /** stepIndex -> time its stop point was confirmed. */
  held: Record<number, number>;
  /** The fill-in values this run used, kept with it once it has finished or was archived (empty when none were filled in). */
  values?: string[];
  /** Set once the run has finished or was archived; missing in runs saved by earlier versions. */
  summary?: RunSummary;
  /** Batch scale this run was started at (amounts in braces and ingredient amounts are multiplied by it). */
  scale: number;
  events: RunEvent[];
}

/** A free-standing countdown, not tied to a protocol step. */
export interface QuickTimer {
  id: string;
  label: string;
  seconds: number;
  startedAt: number;
  /** Wall-clock end while running. */
  endsAt: number;
  status: 'running' | 'done';
  endedAt?: number;
  /** False until the user has seen that it finished. */
  acked: boolean;
}

export interface Settings {
  /** Head gestures drive the step screen (tilt right = next, left = previous, look up = tap). */
  handsFree: boolean;
  headCalibration?: HeadCalibration;
  /** 0.6 (easy) … 1.4 (strict). */
  headSensitivity: number;
}

export type LibraryKind = 'protocol' | 'recipe';

export type Screen =
  | { kind: 'home' }
  | { kind: 'library'; page: number; list: LibraryKind }
  | { kind: 'menu'; protocolId: string }
  | { kind: 'scale'; protocolId: string }
  | {
      kind: 'step';
      protocolId: string;
      page: number;
      /** When a stop point got its first tap; the confirming tap has to follow within a few seconds. */
      armedAt?: number;
      /** What was just refused: moving past an unconfirmed stop point, or finishing while a timer is still counting. */
      blocked?: 'stop' | 'timers';
    }
  | { kind: 'sections'; protocolId: string; /** Index of the first section listed. */ from: number }
  | { kind: 'steps'; protocolId: string; /** Index of the first step listed. */ from: number; section?: number }
  | { kind: 'materials'; protocolId: string; page: number }
  | { kind: 'confirmRestart'; protocolId: string }
  | { kind: 'confirmStart'; protocolId: string; index: number }
  | { kind: 'flag'; protocolId: string }
  | { kind: 'finished'; protocolId: string }
  | { kind: 'timers'; page: number }
  | { kind: 'timerNew' }
  | { kind: 'today'; page: number }
  | { kind: 'event'; eventId: string }
  /** `back` is the screen the note covered; closing the note returns there. */
  | { kind: 'note'; title: string; lines: string[]; back?: Screen }
  | { kind: 'confirmExit' };

export interface AppState {
  protocols: Protocol[];
  /** The current (or last finished) run of each protocol, keyed by protocol id. */
  runs: Record<string, Run>;
  /** Earlier runs of each protocol, newest first, so starting again never destroys a record. */
  history: Record<string, Run[]>;
  /** Fill-in values per protocol, indexed by blank number. */
  values: Record<string, string[]>;
  /** Ids of built-in protocols this library has already been given (so deleted ones stay deleted). */
  builtins: string[];
  /** Batch scale per protocol or recipe, used for its next run (1 when absent). */
  scales: Record<string, number>;
  quickTimers: QuickTimer[];
  /** Lab calendar. */
  events: PlanEvent[];
  /** Ids of protocols and recipes, most recently opened first. */
  recent: string[];
  settings: Settings;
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
