import { describe, expect, it } from 'vitest';
import {
  addNote, discardPastRun, discardRun, initialState, normalize, openProtocol, reduceGesture, saveProtocol, screenItems, setScale,
  setValue,
} from '../src/core/app';
import { parseProtocol, protocolFromSource } from '../src/core/parse';
import { planProtocol } from '../src/core/schedule';
import type { AppState, Gesture, Run } from '../src/core/types';
import { builtinProtocols } from '../src/data/builtins';
import {
  batchAmountText, cardMeta, checkedText, dayKey, deleteConfirmLabel, deletedMessage, factorText, finishedChip, homeKey, isCurrentRun,
  isUserCommit, listRedraw, logKey, readBatchNumber, runsOf, saveOutcome, shownRun, tabTapOutcome, titleNotice, valuesDiffer,
  writtenStepCount,
} from '../src/phone/library';
import { exportBlock, exportText, inLibrary, splitProtocols } from '../src/phone/split';
import { noteStatus, sentText } from '../src/phone/views/calc';
import { planDays } from '../src/phone/views/calendar';
import { glassesStateOf, openedText } from '../src/phone/views/context';
import { mustSuspendHandsFree, posesAreTaken, testIntroText } from '../src/phone/views/setup';
import calendarSource from '../src/phone/views/calendar.ts?raw';
import timersSource from '../src/phone/views/timers.ts?raw';
import calcSource from '../src/phone/views/calc.ts?raw';
import setupSource from '../src/phone/views/setup.ts?raw';
import uiSource from '../src/phone/ui.ts?raw';
// The test runner hands style sheets over empty, '?raw' included, so this one is read from disk.
// @ts-ignore The project has no Node typings; this file only ever runs under Node.
import { readFileSync } from 'node:fs';

const styles: string = readFileSync(new URL('../src/phone/style.css', import.meta.url), 'utf8');

const T0 = new Date(2026, 11, 28, 14, 0, 0).getTime();
const DAY = 86_400_000;

const DS = `# Working DS
Makes: 500 mL
Ingredients:
- 400 mL water
- 25 mL stock A
1. Mix.
`;

function library(...sources: [id: string, source: string][]): AppState {
  return normalize(initialState(sources.map(([id, source]) => protocolFromSource(source, T0, { id }))));
}

const labels = (state: AppState, now: number) => screenItems(state, now).map((i) => i.label);
function pick(state: AppState, label: string, now: number): AppState {
  const index = labels(state, now).indexOf(label);
  if (index < 0) throw new Error(`no row ${label} in ${JSON.stringify(labels(state, now))}`);
  return reduceGesture(state, { type: 'select', index }, now);
}
const play = (state: AppState, gestures: Gesture['type'][], now: number): AppState =>
  gestures.reduce<AppState>((s, type) => reduceGesture(s, { type } as Gesture, now), state);

/** Opens a protocol and starts (or starts again) a run of it. */
function start(state: AppState, id: string, now: number): AppState {
  const menu = openProtocol(state, id);
  return pick(menu, labels(menu, now).includes('▶ Start again') ? '▶ Start again' : '▶ Start', now);
}

const THREE = '# Stale log\n1. Alpha\n2. Beta\n3. Gamma\n';

/** Run 1 finished, run 2 at step 2, as the run-log finding starts. */
function twoRuns(): AppState {
  let state = start(library(['p', THREE]), 'p', T0);
  state = play(state, ['tap', 'tap', 'tap', 'tap'], T0 + 1000);
  expect(state.runs.p.finishedAt).toBeDefined();
  state = start(state, 'p', T0 + 2000);
  return play(state, ['tap'], T0 + 3000);
}

/** The glasses' own "Restart from step 1 > Yes", then two taps: a third run, the second one filed under history. */
function restartFromGlasses(state: AppState): AppState {
  let next = play(state, ['double'], T0 + 4000);
  next = pick(next, 'Restart from step 1', T0 + 4000);
  next = pick(next, 'Yes, restart from step 1', T0 + 5000);
  return play(next, ['tap', 'tap'], T0 + 6000);
}

describe('phone-1: a batch size that is still being typed', () => {
  it('is not entered by the list being redrawn under it, only by the user', () => {
    // Chromium fires "change" on a focused field that a redraw takes off the page.
    expect(isUserCommit({ drawing: true, onPage: true })).toBe(false);
    expect(isUserCommit({ drawing: false, onPage: false })).toBe(false);
    expect(isUserCommit({ drawing: true, onPage: false })).toBe(false);
    // Enter, or leaving the field.
    expect(isUserCommit({ drawing: false, onPage: true })).toBe(true);
  });

  it('keeps its field: a timer ending or a tap on the glasses redraws the list only once the field is left', () => {
    expect(listRedraw({ same: false, fieldInUse: true })).toBe('later');
    expect(listRedraw({ same: false, fieldInUse: false })).toBe('now');
    expect(listRedraw({ same: true, fieldInUse: true })).toBe('none');
    expect(listRedraw({ same: true, fieldInUse: false })).toBe('none');
  });

  it('the list is drawn again whenever what it shows is no longer what is stored', () => {
    const state = library(['ds', DS], ['p', THREE]);
    const day = dayKey(T0);
    const key = homeKey(state, 'recipe', day);
    expect(homeKey(state, 'recipe', day)).toBe(key);
    // a batch size stored, a run started on the glasses, a value filled in, the other list, another day
    expect(homeKey(setScale(state, 'ds', 0.05), 'recipe', day)).not.toBe(key);
    expect(homeKey(start(state, 'p', T0), 'recipe', day)).not.toBe(key);
    expect(homeKey(state, 'protocol', day)).not.toBe(key);
    expect(homeKey(state, 'recipe', dayKey(T0 + DAY))).not.toBe(key);
  });

  it('the shell holds the redraw back while a field is in use and checks the list after putting it up', () => {
    // The parts that need a page are checked by reading the source, as the view tests do.
    expect(uiSource).toMatch(/fieldInUse: this\.typing\(\) \|\| this\.applying/);
    expect(uiSource).toMatch(/addEventListener\('focusout'/);
    expect(uiSource).toMatch(/if \(this\.lastHomeKey !== key \|\| this\.store\.get\(\) !== state\)/);
    expect(uiSource).toMatch(/isUserCommit\(\{ drawing: this\.drawing, onPage: field\.isConnected \}\)/);
  });
});

describe('phone-2: typed text and a tap on the tab strip', () => {
  const tap = (over: Partial<Parameters<typeof tabTapOutcome>[0]>) =>
    tabTapOutcome({ sameTab: false, home: false, dirty: true, fromLibrary: true, toLibrary: false, armed: false, ...over });

  it('going to Timers with an unsaved protocol text keeps the text, and coming back shows it again', () => {
    expect(tap({ toLibrary: false })).toBe('keep');
    expect(tap({ fromLibrary: false, toLibrary: true })).toBe('keep');
  });

  it('a tap on the Protocols tab while the changed editor is showing asks first; the second tap discards', () => {
    expect(tap({ sameTab: true, toLibrary: true })).toBe('warn');
    expect(tap({ sameTab: false, toLibrary: true })).toBe('warn');
    expect(tap({ sameTab: true, toLibrary: true, armed: true })).toBe('reset');
  });

  it('an editor whose text was not changed closes as before', () => {
    expect(tap({ dirty: false, sameTab: true, toLibrary: true })).toBe('reset');
    expect(tap({ dirty: false, toLibrary: false })).toBe('reset');
  });

  it('a tap on the tab that is already showing its list does nothing', () => {
    expect(tap({ dirty: false, sameTab: true, home: true, toLibrary: true })).toBe('ignore');
    // On Timers with a kept draft: the tab view is not left (leaving Setup would stop a calibration).
    expect(tap({ sameTab: true, fromLibrary: false, toLibrary: false })).toBe('ignore');
  });

  it('the run-log note is kept on the view as it is typed, and counts as unsaved text', () => {
    expect(uiSource).toMatch(/view\.note = noteInput\.value/);
    expect(uiSource).toMatch(/this\.view\.kind === 'log' && this\.view\.note\?\.trim\(\)/);
  });
});

describe('phone-3 and phone-14: tab strip and control pad', () => {
  const rule = (selector: string): string => {
    const at = styles.indexOf(`\n${selector} {`);
    return at < 0 ? '' : styles.slice(at, styles.indexOf('}', at));
  };

  it('the six tabs stand in two rows of three, none scrolled out of sight', () => {
    expect(rule('.tabs')).toMatch(/display: grid/);
    expect(rule('.tabs')).toMatch(/grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
    expect(rule('.tabs')).not.toMatch(/overflow-x/);
    expect(rule('.tab')).toMatch(/min-height: 48px/);
    expect(rule('.tab')).not.toMatch(/flex: none/);
  });

  it('below 360 px Double-tap gets its own row, so the arrows stay 44 px wide', () => {
    const narrow = styles.slice(styles.indexOf('@media (max-width: 359px)'));
    expect(narrow).toMatch(/\.pad \{ grid-template-columns: 1fr 1fr 1fr; \}/);
    expect(narrow).toMatch(/\.pad-btn\[data-gesture="double"\] \{ grid-column: 1 \/ -1; \}/);
  });
});

describe('phone-4: the run log after a restart on the glasses', () => {
  it('notices that another run became the current one, so the view is built again', () => {
    const before = twoRuns();
    const picked = before.runs.p.startedAt;
    const after = restartFromGlasses(before);
    expect(after.runs.p.startedAt).not.toBe(picked);
    expect(logKey(after, 'p', picked)).not.toBe(logKey(before, 'p', picked));
    // Without a picked run the view follows the newest one: also a different view.
    expect(logKey(after, 'p', undefined)).not.toBe(logKey(before, 'p', undefined));
    // A step checked off in the same run changes the text only.
    expect(logKey(play(before, ['tap'], T0 + 3500), 'p', picked)).toBe(logKey(before, 'p', picked));
  });

  it('the picked run stays the one shown, and is no longer the one a note can go to', () => {
    const before = twoRuns();
    const picked = before.runs.p.startedAt;
    const after = restartFromGlasses(before);
    expect(isCurrentRun(before, 'p', picked)).toBe(true);
    expect(shownRun(after, 'p', picked)?.startedAt).toBe(picked);
    expect(isCurrentRun(after, 'p', picked)).toBe(false);
    expect(runsOf(after, 'p').map((r) => r.startedAt)).toEqual([after.runs.p.startedAt, picked, T0]);
  });

  it('"Discard this run" removes the run that is shown and leaves the run in progress alone', () => {
    const before = twoRuns();
    const picked = before.runs.p.startedAt;
    const after = restartFromGlasses(before);
    // What the button does, decided from the live state.
    const discarded = isCurrentRun(after, 'p', picked) ? discardRun(after, 'p') : discardPastRun(after, 'p', picked);
    expect(discarded.runs.p?.startedAt).toBe(after.runs.p.startedAt);
    expect(Object.keys(discarded.runs.p.done)).toHaveLength(2);
    expect(discarded.history.p.map((r) => r.startedAt)).toEqual([T0]);
  });

  it('a note is refused for a run that is no longer current instead of landing in the new run', () => {
    const before = twoRuns();
    const picked = before.runs.p.startedAt;
    const after = restartFromGlasses(before);
    // addNote would write into the new run: the form asks isCurrentRun first.
    expect(addNote(after, 'p', 'NOTE-FOR-SHOWN-RUN', T0 + 7000).runs.p.events.some((e) => e.kind === 'note' && e.info === 'NOTE-FOR-SHOWN-RUN')).toBe(true);
    expect(isCurrentRun(after, 'p', picked)).toBe(false);
    expect(uiSource).toMatch(/if \(!isCurrentRun\(live, id, run\.startedAt\)\) \{\s+this\.toast\('This run is over: the note was not added\.'\)/);
    expect(uiSource).toMatch(/isCurrentRun\(live, id, run\.startedAt\) \? discardRun\(live, id\) : discardPastRun\(live, id, run\.startedAt\)/);
  });
});

describe('phone-5: numbers typed into the batch fields', () => {
  it('"1,000" is not read as 1: it is refused, naming both readings', () => {
    expect(readBatchNumber('1,000')).toEqual({ ok: false, message: 'Write 1000 or 1.0: "1,000" could mean either.' });
    expect(readBatchNumber(' 2,500 ')).toEqual({ ok: false, message: 'Write 2500 or 2.5: "2,500" could mean either.' });
  });

  it('a single comma is a decimal comma, as in the step timers', () => {
    expect(readBatchNumber('0,1')).toEqual({ ok: true, value: 0.1 });
    expect(readBatchNumber('1,5')).toEqual({ ok: true, value: 1.5 });
    expect(readBatchNumber('1,0005')).toEqual({ ok: true, value: 1.0005 });
    expect(readBatchNumber('250')).toEqual({ ok: true, value: 250 });
    expect(readBatchNumber('.5')).toEqual({ ok: true, value: 0.5 });
  });

  it('refuses what is not a number above 0', () => {
    for (const text of ['', '  ', '0', '-2', 'abc', '1.000,5', '1 000', '1,000,000']) {
      expect(readBatchNumber(text), text).toEqual({ ok: false, message: 'Scale has to be a number above 0.' });
    }
  });

  it('the factor field never shows 0 for a valid scale', () => {
    expect(factorText(0.0002)).toBe('0.0002');
    expect(factorText(0.002)).toBe('0.002');
    expect(factorText(0.05)).toBe('0.05');
    expect(factorText(1)).toBe('1');
    expect(factorText(1 / 3)).toBe('0.333');
    expect(factorText(2.5)).toBe('2.5');
  });
});

describe('phone-6: "Show on glasses" with the app closed on the glasses', () => {
  it('closed is told apart from not connected', () => {
    expect(glassesStateOf('closed', false)).toBe('closed');
    // The link is still up while the app is closed there: closed wins.
    expect(glassesStateOf('closed', true)).toBe('closed');
    expect(glassesStateOf('connected', true)).toBe('connected');
    expect(glassesStateOf('disconnected', false)).toBe('none');
    expect(glassesStateOf('preview', false)).toBe('none');
  });

  it('the toast says where the protocol can really be seen', () => {
    expect(openedText('connected', 'Free-floating IF')).toBe('On the glasses: Free-floating IF');
    expect(openedText('none', 'Free-floating IF')).toBe('Opened in the preview: Free-floating IF');
    expect(openedText('closed', 'Free-floating IF')).toBe('The app is closed on the glasses. Opened in the preview: Free-floating IF');
  });

  it('Tools never says "on the glasses now" while the glasses show nothing of the app', () => {
    expect(noteStatus(true, true, 'connected')).toBe('On the glasses now. Tap on the glasses to close it.');
    expect(noteStatus(true, true, 'closed')).not.toMatch(/On the glasses now/);
    expect(noteStatus(true, true, 'closed')).toMatch(/closed on the glasses/);
    expect(noteStatus(true, true, 'none')).toBe('In the preview now. Tap there to close it.');
    expect(noteStatus(false, true, 'connected')).toBe('The glasses still show an earlier result.');
    expect(noteStatus(false, true, 'none')).toBe('The preview still shows an earlier result.');
    expect(noteStatus(false, false, 'connected')).toBe('');
    expect(sentText('connected')).toBe('Sent to the glasses. Tap there to close it.');
    expect(sentText('none')).toBe('No glasses connected: shown in the preview.');
    expect(sentText('closed')).not.toMatch(/No glasses connected/);
  });

  it('all three views bring the app back before they say where it is', () => {
    for (const source of [calcSource, timersSource, calendarSource]) {
      const call = source.indexOf('ctx.showOnGlasses();');
      expect(call).toBeGreaterThan(0);
      expect(source.indexOf('ctx.glassesState()', call)).toBeGreaterThan(call);
    }
    // The shell supplies both from its own status, and its own "Open on glasses" uses the same way back.
    expect(uiSource).toMatch(/showOnGlasses: \(\) => \{\s+if \(this\.status\.mode === 'closed'\) options\.reopenGlasses\(\);/);
    expect(uiSource).toMatch(/this\.viewContext\.showOnGlasses\(\);/);
  });
});

describe('phone-7: the card after a batch size was entered', () => {
  it('its line and both fields can be brought up to date without drawing the list again', () => {
    const state = library(['ds', DS]);
    const protocol = state.protocols[0];
    expect(cardMeta(protocol, 1)).toBe('2 ingredients · 1 step · makes 500 mL');
    expect(cardMeta(protocol, 0.5)).toBe('2 ingredients · 1 step · makes 250 mL');
    expect(batchAmountText(500, 0.5)).toBe('250');
    expect(batchAmountText(500, 1 / 3)).toBe('166.7');
    expect(factorText(250 / 500)).toBe('0.5');
  });

  it('the list key the shell sets after storing the scale is the key of the stored state, so no redraw follows', () => {
    const state = library(['ds', DS]);
    const next = setScale(state, 'ds', 0.5);
    expect(homeKey(next, 'recipe', dayKey(T0))).toBe(homeKey(setScale(state, 'ds', 0.5), 'recipe', dayKey(T0)));
    expect(uiSource).toMatch(/if \(!this\.homeStale\) this\.lastHomeKey = homeKey\(next, this\.tab as LibraryKind, this\.homeDay\);/);
  });
});

describe('phone-8: the fill-in form when the run is finished on the glasses', () => {
  const VAL = '# Val test\n1. Use lot ____ at ____ U/mL\n2. Done\n';

  it('sees that its fields no longer hold what is stored', () => {
    let state = library(['v', VAL]);
    state = setValue(setValue(state, 'v', 0, 'A123'), 'v', 1, '32.4');
    const shown = ['A123', '32.4'];
    expect(valuesDiffer(shown, state.values.v)).toBe(false);
    state = start(state, 'v', T0);
    state = play(state, ['tap', 'tap', 'tap'], T0 + 1000);
    expect(state.runs.v.finishedAt).toBeDefined();
    // The values belonged to that run and are gone.
    expect(valuesDiffer(shown, state.values.v)).toBe(true);
    expect(valuesDiffer(['', ''], state.values.v)).toBe(false);
  });

  it('its own typing is not a difference', () => {
    const state = setValue(library(['v', VAL]), 'v', 1, '40');
    expect(valuesDiffer(['', '40'], state.values.v)).toBe(false);
    expect(valuesDiffer(['', '4'], state.values.v)).toBe(true);
  });
});

describe('phone-9: deleting a protocol that has runs', () => {
  const DEL = '# Del test\n1. Wait 5 min\n2. b\n';

  it('the second label names the run in progress and the run records that go with it', () => {
    let state = library(['d', DEL]);
    expect(deleteConfirmLabel(state, 'd')).toBe('Tap again to delete');
    state = start(state, 'd', T0);
    expect(deleteConfirmLabel(state, 'd')).toBe('Delete with the run in progress?');
    // Finish it (the timer step: start, let it end, check off; then the last step and the end).
    state = play(state, ['down', 'tap', 'tap'], T0 + 1000);
    expect(state.runs.d.finishedAt).toBeDefined();
    expect(deleteConfirmLabel(state, 'd')).toBe('Delete with 1 run record?');
    state = play(start(state, 'd', T0 + 2000), ['tap'], T0 + 3000);
    expect(deleteConfirmLabel(state, 'd')).toBe('Delete with the run in progress and 1 run record?');
    expect(deletedMessage(state, 'd')).toBe('Deleted Del test, with its run in progress and 1 run record.');
  });

  it('says only that it was deleted when there was nothing else', () => {
    expect(deletedMessage(library(['d', DEL]), 'd')).toBe('Deleted Del test.');
  });
});

describe('phone-10: where a saved text ends up', () => {
  it('a text without an ingredient list saved from Recipes goes to Protocols, and the message says so', () => {
    expect(saveOutcome({ kinds: ['protocol'], skipped: 0, lostValues: 0 }, 'recipe'))
      .toEqual({ tab: 'protocol', message: 'Saved under Protocols: no Ingredients list.' });
    expect(saveOutcome({ kinds: ['recipe'], skipped: 0, lostValues: 0 }, 'protocol'))
      .toEqual({ tab: 'recipe', message: 'Saved under Recipes: it has an Ingredients list.' });
  });

  it('stays where it is when the saved item is in this list', () => {
    expect(saveOutcome({ kinds: ['recipe'], skipped: 0, lostValues: 0 }, 'recipe')).toEqual({ tab: 'recipe', message: 'Saved.' });
    expect(saveOutcome({ kinds: ['protocol', 'protocol'], skipped: 0, lostValues: 0 }, 'protocol')).toEqual({ tab: 'protocol', message: 'Saved 2 protocols.' });
    expect(saveOutcome({ kinds: ['protocol', 'recipe', 'recipe'], skipped: 0, lostValues: 0 }, 'protocol'))
      .toEqual({ tab: 'protocol', message: 'Saved 3, 2 of them under Recipes.' });
    expect(saveOutcome({ kinds: ['recipe', 'recipe'], skipped: 0, lostValues: 0 }, 'protocol')).toEqual({ tab: 'recipe', message: 'Saved 2 under Recipes.' });
  });

  it('keeps saying when filled-in values were cleared', () => {
    expect(saveOutcome({ kinds: ['protocol'], skipped: 0, lostValues: 1 }, 'protocol').message)
      .toBe('Saved. 1 filled-in value no longer matched a blank and was cleared.');
  });

  it('the kind is decided by the saved text', () => {
    const wash = parseProtocol('# Wash buffer\nMakes: 100 mL\n1. Add {10 mL} 10x PBS to {90 mL} water.\n');
    expect(wash.ingredients).toHaveLength(0);
    expect(uiSource).toMatch(/kinds\.push\(isRecipe\(protocol\) \? 'recipe' : 'protocol'\)/);
  });
});

describe('phone-11: the chip of a run finished on another day', () => {
  const protocol = protocolFromSource('# Midnight\n1. a\n2. b\n', T0, { id: 'm' });
  const finishedAt = new Date(2026, 11, 28, 23, 59, 42).getTime();
  const run: Run = { protocolId: 'm', startedAt: finishedAt - 1000, finishedAt, stepIndex: 1, done: { 0: finishedAt, 1: finishedAt }, timers: {}, counts: {}, held: {}, scale: 1, events: [] };

  it('names the day when that is not today', () => {
    expect(finishedChip(run, protocol, finishedAt + 10_000)).toBe('Finished 23:59 · 2/2 checked');
    expect(finishedChip(run, protocol, new Date(2026, 11, 29, 8, 0).getTime())).toBe('Finished yesterday 23:59 · 2/2 checked');
    expect(finishedChip(run, protocol, new Date(2027, 0, 1, 23, 59, 41).getTime())).toBe('Finished 28 Dec 23:59 · 2/2 checked');
  });

  it('the list is drawn again when the day changes, so "yesterday" does not go stale', () => {
    const state = library(['m', '# Midnight\n1. a\n2. b\n']);
    expect(dayKey(finishedAt)).not.toBe(dayKey(finishedAt + 30_000));
    expect(homeKey(state, 'protocol', dayKey(finishedAt))).not.toBe(homeKey(state, 'protocol', dayKey(finishedAt + 30_000)));
    expect(uiSource).toMatch(/dayKey\(now\) !== this\.homeDay/);
  });
});

describe('phone-12: the Setup test and hands-free', () => {
  const on = { handsFree: true, headCalibration: {} as never };

  it('hands-free is suspended while the test reads real head motion', () => {
    expect(mustSuspendHandsFree(undefined, true, on, true)).toBe(true);
    // not with simulated motion, not when it is off anyway, not without a calibration
    expect(mustSuspendHandsFree(undefined, false, on, true)).toBe(false);
    expect(mustSuspendHandsFree(undefined, true, { ...on, handsFree: false }, true)).toBe(false);
    expect(mustSuspendHandsFree(undefined, true, { handsFree: true }, true)).toBe(false);
    // and not when neither the test nor the calibration listens
    expect(mustSuspendHandsFree(undefined, true, on, false)).toBe(false);
    expect(mustSuspendHandsFree(undefined, true, on)).toBe(false);
  });

  it('it is put back when the test stops, by hand, by itself or because the tab was left', () => {
    // Suspended stays suspended exactly while poses are taken.
    expect(posesAreTaken(undefined, true)).toBe(true);
    expect(posesAreTaken({ listening: true }, false)).toBe(true);
    expect(posesAreTaken({ listening: false }, false)).toBe(false);
    expect(posesAreTaken(undefined, false)).toBe(false);
    // Every way the test ends goes through endTest() and then syncStream(), which puts hands-free back.
    const ends = [...setupSource.matchAll(/endTest\([^)]*\);/g)].map((m) => m.index);
    expect(ends.length).toBeGreaterThanOrEqual(7);
    for (const at of ends) expect(setupSource.slice(at, at + 400), setupSource.slice(at, at + 60)).toMatch(/syncStream\(\);/);
    expect(setupSource).toMatch(/\} else if \(!posesAreTaken\(wizard, testing\) \|\| simActive\(\)\) \{/);
  });

  it('the card promises "never changes the protocol" only while that is true', () => {
    expect(testIntroText(false)).toMatch(/it never changes the protocol on the glasses\./);
    expect(testIntroText(true)).not.toMatch(/never changes/);
  });
});

describe('phone-13: "N days" in Plan a protocol', () => {
  it('counts days, not entries: the two Day -1 cards are one day', () => {
    const builtins = builtinProtocols(T0);
    const glass = builtins.find((p) => p.title === 'Neurons · Day -1 glass')!;
    const events = planProtocol(glass, '2027-01-12', () => 'x');
    expect(events).toHaveLength(2);
    expect(new Set(events.map((e) => e.date))).toEqual(new Set(['2027-01-11']));
    expect(planDays(events)).toBe(1);
    const flo = builtins.find((p) => p.title === 'Free-floating IF')!;
    expect(planDays(planProtocol(flo, '2027-01-12', () => 'x'))).toBe(2);
    expect(planDays([])).toBe(0);
    expect(calendarSource).toMatch(/days = planDays\(planProtocol\(p, now, \(\) => ''\)\);/);
  });
});

describe('phone-15: names and copies when pasting', () => {
  it('a pasted note-card file without a title line gets a notice in the preview', () => {
    const cards = '08.1  STOP / T1 L-CYSTEINE\nAdd it.\n\n08.2  NEXT\nGo on.\n';
    const parsed = parseProtocol(cards);
    expect(parsed.title).toBe('Untitled protocol');
    expect(titleNotice(parsed.title, cards)).toBe('No title line: will be saved as Untitled protocol. Add a first line like: # Day 0 isolation');
  });

  it('no notice once the text has a name, also when someone really called it Untitled protocol', () => {
    const named = '# Day 0 isolation\n08.1  STOP / T1 L-CYSTEINE\nAdd it.\n';
    expect(titleNotice(parseProtocol(named).title, named)).toBe('');
    const plain = 'My buffer\n1. Mix\n';
    expect(titleNotice(parseProtocol(plain).title, plain)).toBe('');
    const literal = '# Untitled protocol\n1. Mix\n';
    expect(titleNotice(parseProtocol(literal).title, literal)).toBe('');
  });

  it('pasting an export back skips every block that is still in the library', () => {
    const titled = protocolFromSource('# Titled\n1. one\n', T0, { id: 'a' });
    const cards = protocolFromSource('08.1  CARD ONE\nline\n\n08.2  CARD TWO\nline\n', T0, { id: 'b' });
    const lib = [titled, cards];
    const parts = splitProtocols(exportText(lib));
    expect(parts).toHaveLength(2);
    expect(parts.map((part) => inLibrary(part, lib))).toEqual([true, true]);
    // also with Windows line ends, as a text that went through e-mail has
    expect(inLibrary(parts[0].replace(/\n/g, '\r\n'), lib)).toBe(true);
    // the export gave the untitled one a title line; both forms are the same protocol
    expect(exportBlock(cards).startsWith('# Untitled protocol\n08.1')).toBe(true);
    expect(inLibrary(cards.source, lib)).toBe(true);
  });

  it('a changed block is saved, and the message says how many were skipped', () => {
    const lib = [protocolFromSource('# Titled\n1. one\n', T0, { id: 'a' })];
    expect(inLibrary('# Titled\n1. one, edited\n', lib)).toBe(false);
    expect(inLibrary('# Other\n1. one\n', lib)).toBe(false);
    expect(saveOutcome({ kinds: [], skipped: 27, lostValues: 0 }, 'protocol')).toEqual({ tab: 'protocol', message: 'Nothing saved: all 27 are already in the library.' });
    expect(saveOutcome({ kinds: [], skipped: 1, lostValues: 0 }, 'protocol').message).toBe('Nothing saved: this text is already in the library.');
    expect(saveOutcome({ kinds: ['protocol'], skipped: 26, lostValues: 0 }, 'protocol').message).toBe('Saved. Skipped 26 already in the library.');
  });

  it('the text being edited is always saved, even if it now equals another protocol', () => {
    // Only new blocks are compared with the library.
    expect(uiSource).toMatch(/if \(!existing && inLibrary\(source, state\.protocols\)\)/);
  });
});

describe('hand-offs from the core', () => {
  it('"n/m checked" of a run that is over is counted from its own summary', () => {
    let state = start(library(['p', THREE]), 'p', T0);
    state = play(state, ['tap', 'down', 'tap', 'tap'], T0 + 1000);
    const run = state.runs.p;
    expect(run.finishedAt).toBeDefined();
    expect(run.summary).toMatchObject({ stepCount: 3, unchecked: ['2. Beta'] });
    expect(checkedText(run, state.protocols[0])).toBe('2/3 checked');
    // The text gains a step afterwards: the record still says what was run.
    const edited = saveProtocol(state, protocolFromSource(`${THREE}4. Delta\n`, T0 + 5000, { id: 'p' }));
    expect(checkedText(edited.runs.p, edited.protocols[0])).toBe('2/3 checked');
    // A run saved by an earlier version has no summary and is counted against the text.
    const { summary: _summary, ...old } = run;
    expect(checkedText(old, state.protocols[0])).toBe('2/3 checked');
  });

  it('written steps are told from ingredient steps by what they are: a step above "Ingredients:" comes first', () => {
    const recipe = protocolFromSource('# R\nMakes: 500 mL\n1. Warm the water first\nIngredients:\n- 24 coverslips\n- 25 mL stock A\n2. Mix\n', T0, { id: 'r' });
    expect(recipe.steps.map((s) => !!s.ingredient)).toEqual([false, true, true, false]);
    expect(writtenStepCount(recipe)).toBe(2);
    expect(cardMeta(recipe, 1)).toBe('2 ingredients · 2 steps · makes 500 mL');
    // The preview goes through the steps in this order and numbers each row by its place in it.
    expect(uiSource).toMatch(/protocol\.steps\.forEach\(\(raw, index\) => \{\s+const number = String\(index \+ 1\);\s+if \(raw\.ingredient\) \{/);
  });

  it('an ingredient that is only a count has no name: its amount stands in the name cell too', () => {
    const recipe = parseProtocol('# R\nIngredients:\n- 24 coverslips\n- 25 mL stock A\n');
    expect(recipe.ingredients[0]).toMatchObject({ name: '', amountText: '24 coverslips' });
    expect(uiSource).toMatch(/: \[h\('td', \{ colspan: 2 \}, amount \|\| '—'\)\]\),/);
  });

  it('a calendar entry is opened through openEvent, and the neuron plan is given the steps of each protocol', () => {
    expect(calendarSource).toMatch(/ctx\.store\.set\(openEvent\(state\(\), event\.id, ctx\.now\(\)\)\);/);
    expect(calendarSource).not.toMatch(/openProtocol/);
    expect(calendarSource).toMatch(/const stepsOf = \(id: string\) => appState\.protocols\.find\(\(p\) => p\.id === id\)\?\.steps;/);
    expect(calendarSource).toMatch(/applyTemplate\(NEURON_CULTURE_PLAN, day0, resolve, ids, stepsOf\)/);
  });

  it('the gesture help says that a tap on a long step turns the page first', () => {
    expect(setupSource).toMatch(/On a step longer than one screen: turn the page first\./);
    expect(setupSource).toMatch(/on a long step, turn the page first\./);
  });
});
