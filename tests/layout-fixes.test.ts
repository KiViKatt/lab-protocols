import { describe, expect, it } from 'vitest';
import {
  activeRun, addEvents, addQuickTimer, initialState, localDate, normalize, reduceGesture, SCALE_CHOICES, screenItems, setScale, setSettings,
  setValues, tick,
} from '../src/core/app';
import { makesText, protocolFromSource } from '../src/core/parse';
import type { AppState, Gesture, Screen } from '../src/core/types';
import { builtinProtocols } from '../src/data/builtins';
import { buildPage } from '../src/glasses/layout';
import { BODY_LINES, INNER_W, MATERIAL_LINES, materialPages, stepPages } from '../src/glasses/pages';
import { fitHead, fitMiddle, glassesText, lineCount, paginate, textWidth } from '../src/glasses/text';

const T0 = 1_700_000_000_000;
/** What a list row may take on the glasses. */
const ROW_PX = INNER_W - 24;
const ROW_BYTES = 60;
/** What the firmware takes for one text box when a page is built. */
const BOX_BYTES = 990;

const bytes = (text: string) => new TextEncoder().encode(text).length;
const play = (state: AppState, gestures: (Gesture['type'] | Gesture)[], now = T0): AppState =>
  gestures.reduce<AppState>((s, g) => reduceGesture(s, typeof g === 'string' ? ({ type: g } as Gesture) : g, now), state);
const at = (state: AppState, screen: Screen): AppState => normalize({ ...state, screen });
const textOf = (state: AppState, name: string, now = T0): string => {
  const box = buildPage(state, now).boxes.find((b) => b.name === name);
  if (box?.type !== 'text') throw new Error(`no text box "${name}"`);
  return box.content;
};
const rowsOf = (state: AppState, now = T0): string[] => {
  const box = buildPage(state, now).boxes.find((b) => b.type === 'list');
  if (box?.type !== 'list') throw new Error('no list on this screen');
  return box.items;
};
const library = (...sources: [id: string, source: string][]): AppState =>
  normalize(initialState(sources.map(([id, source]) => protocolFromSource(source, T0, { id }))));
/** Picks "▶ Start" from the protocol's menu. */
const start = (state: AppState, id: string, now = T0): AppState => {
  const menu = at(state, { kind: 'menu', protocolId: id });
  const index = screenItems(menu, now).findIndex((i) => i.label === '▶ Start' || i.label === '▶ Start again');
  if (index < 0) throw new Error(`no Start row for ${id}`);
  return play(menu, [{ type: 'select', index }], now);
};
const handsFreeOn = (state: AppState): AppState =>
  setSettings(state, { handsFree: true, headCalibration: { neutral: [0, 0, 1], right: [1, 0, 1], up: [0, 1, 1], createdAt: T0 } as never });

describe('glass-1: a value typed on the phone shows in the ingredient table and the Ingredients list', () => {
  const RECIPE = '# T1 test\nMakes: 5 mL\nIngredients:\n- 5 mL DS\n- ____ µL papain suspension | by lot\n- 50 µL APV stock\n1. Mix {5 mL}.\n2. Add ____ µL more.';
  const withValues = (values: string[]) => setValues(library(['b', RECIPE]), 'b', values);

  it('the row to tick off reads the typed value, not "____"', () => {
    let s = start(withValues(['37.5', '12']), 'b');
    expect(textOf(s, 'body')).toBe('▶ DS\n□ 37.5 μL papain suspension\n□ APV stock');
    expect(textOf(s, 'amount')).toBe('5 mL\n—\n50 μL');
    s = play(s, ['tap']);
    expect(textOf(s, 'body')).toBe('■ DS\n▶ 37.5 μL papain suspension\n□ APV stock');
  });

  it('a blank without a value stays "____"', () => {
    const s = start(withValues(['', '12']), 'b');
    expect(textOf(s, 'body')).toBe('▶ DS\n□ ____ μL papain suspension\n□ APV stock');
  });

  it('a row with an amount gets the value in its name and does not repeat the amount', () => {
    const s = start(setValues(library(['b', '# X\nIngredients:\n- 50 µL APV stock, lot ____\n- 5 mL DS\n1. Mix.']), 'b', ['A-17']), 'b');
    expect(textOf(s, 'body')).toBe('▶ APV stock, lot A-17\n□ DS');
    expect(textOf(s, 'amount')).toBe('50 μL\n5 mL');
  });

  it('each ingredient takes its own value, in the order the blanks are numbered', () => {
    const source = '# X\nIngredients:\n- ____ µL papain, lot ____\n- 5 mL DS\n- ____ mg L-cysteine\n1. Use ____ in all.';
    const s = start(setValues(library(['b', source]), 'b', ['37.5', 'P9', '0.9', 'last']), 'b');
    expect(textOf(s, 'body')).toBe('▶ 37.5 μL papain, lot P9\n□ DS\n□ 0.9 mg L-cysteine');
  });

  it('the Ingredients list shows the value too, during the run and before it', () => {
    const filled = '• 5 mL DS\n• 37.5 μL papain suspension\n• 50 μL APV stock';
    const before = withValues(['37.5', '12']);
    expect(textOf(at(before, { kind: 'materials', protocolId: 'b', page: 0 }), 'body')).toBe(filled);
    expect(textOf(at(start(before, 'b'), { kind: 'materials', protocolId: 'b', page: 0 }), 'body')).toBe(filled);
    const open = at(library(['b', RECIPE]), { kind: 'materials', protocolId: 'b', page: 0 });
    expect(textOf(open, 'body')).toBe('• 5 mL DS\n• ____ μL papain suspension\n• 50 μL APV stock');
  });

  it('the Ingredients list after a finished run has open blanks again, not the last batch\'s numbers', () => {
    let s = start(withValues(['37.5', '12']), 'b');
    for (let n = 0; n < 12 && activeRun(s, 'b'); n++) s = play(s, ['tap'], T0 + n * 1000);
    expect(s.runs.b.finishedAt).toBeDefined();
    expect(s.values.b).toBeUndefined();
    expect(textOf(at(s, { kind: 'materials', protocolId: 'b', page: 0 }), 'body')).toContain('• ____ μL papain suspension');
    // Values typed for the next batch show as soon as there are any.
    const next = setValues(s, 'b', ['41', '']);
    expect(textOf(at(next, { kind: 'materials', protocolId: 'b', page: 0 }), 'body')).toContain('• 41 μL papain suspension');
  });

  it('a long value that adds a page to the Ingredients list can be swiped to', () => {
    const long = Array.from({ length: 60 }, (_v, i) => `see lot sheet line ${i + 1}`).join(', ');
    let s = at(withValues([long, '12']), { kind: 'materials', protocolId: 'b', page: 0 });
    const protocol = s.protocols[0];
    const pages = materialPages(protocol, 1, s.values.b);
    expect(pages.length).toBeGreaterThan(materialPages(protocol, 1, []).length);
    const seen = [textOf(s, 'body')];
    for (let n = 1; n < pages.length; n++) {
      s = play(s, ['down']);
      seen.push(textOf(s, 'body'));
    }
    expect(seen).toEqual(pages);
    expect(seen.join(' ')).toContain('see lot sheet line 60');
  });
});

describe('glass-3 / content-6: the scale and the batch size in a recipe header are never cut', () => {
  const HIGH = '# High inhibitor wash, tubes T2-T3\nMakes: 3.33 mL\nIngredients:\n- 3 mL DS\n- 300 µL BSA/inhibitor stock\n- 30 µL APV stock\n1. Mix gently.';

  it('High inhibitor wash at ×0.25 keeps the unit of "makes 832.5 μL"', () => {
    const s = start(setScale(library(['high', HIGH]), 'high', 0.25), 'high');
    const head = textOf(s, 'head');
    expect(head).toMatch(/^High inhibitor wash, tubes.*\.\.\. · ×0\.25 · makes 832\.5 μL$/);
    const box = buildPage(s, T0).boxes.find((b) => b.name === 'head')!;
    expect(lineCount(head, box.w - 8)).toBe(1);
  });

  it('with the wider hands-free counter the title is shortened, not the amount', () => {
    const s = start(setScale(handsFreeOn(library(['high', HIGH])), 'high', 0.5), 'high');
    const head = textOf(s, 'head');
    expect(head).toMatch(/^High inhibitor wash.*\.\.\. · ×0\.5 · makes 1\.665 mL$/);
    const box = buildPage(s, T0).boxes.find((b) => b.name === 'head')!;
    expect(lineCount(head, box.w - 8)).toBe(1);
  });

  it('a long recipe title gives way to the scale and the batch size', () => {
    const source = '# Sucrose-based cutting solution for acute slices, 10x stock\nMakes: 500 mL\nIngredients:\n- 400 mL water\n1. Mix.';
    const s = start(setScale(library(['cut', source]), 'cut', 2), 'cut');
    const head = textOf(s, 'head');
    expect(head).toMatch(/^Sucrose-based cutting.*\.\.\. · ×2 · makes 1000 mL$|^Sucrose-based cutting.*\.\.\. · ×2 · makes 1 L$/);
  });

  it('every built-in recipe at every scale choice shows its scale and batch size whole', () => {
    for (const handsFree of [false, true]) {
      const base = normalize(initialState(builtinProtocols(T0)));
      for (const protocol of base.protocols.filter((p) => p.ingredients.length)) {
        for (const factor of SCALE_CHOICES) {
          let s = setScale(handsFree ? handsFreeOn(base) : base, protocol.id, factor);
          s = start(s, protocol.id);
          if (!s.protocols.find((p) => p.id === protocol.id)!.steps[activeRun(s, protocol.id)!.stepIndex].ingredient) continue;
          const makes = makesText(protocol, factor);
          const tail = glassesText(`${factor !== 1 ? ` · ×${factor}` : ''}${makes ? ` · makes ${makes}` : ''}`);
          const head = textOf(s, 'head');
          expect(head.endsWith(tail), `${protocol.id} ×${factor} handsFree=${handsFree}: ${head}`).toBe(true);
          const box = buildPage(s, T0).boxes.find((b) => b.name === 'head')!;
          expect(lineCount(head, box.w - 8), head).toBe(1);
        }
      }
    }
  });

  it('a header that fits is left as it was', () => {
    const s = start(library(['high', HIGH]), 'high');
    expect(textOf(s, 'head')).toBe('High inhibitor wash, tubes T2-T3 · makes 3.33 mL');
  });
});

describe('glass-4: the bottom line never cuts the time left, the timer state or the step code', () => {
  const TITLE_48 = 'Immunofluorescence staining of free-floating bra';
  const TITLE_58 = 'Immunostaining of free-floating sections, antibody panel A';
  const stepTwoTimer = (title: string) => {
    let s = start(library(['p', `# ${title}\n1. Wash\n2. Incubate for 30 min\n3. Next`]), 'p');
    s = play(s, ['tap', 'tap']);
    expect(activeRun(s, 'p')!.timers[1]?.status).toBe('running');
    return s;
  };
  const home = (s: AppState) => at(s, { kind: 'home' });

  it('a running step timer of a long-titled protocol shows its whole countdown on Home', () => {
    const s = stepTwoTimer(TITLE_48);
    const banner = textOf(home(s), 'banner', T0 + 1000);
    expect(banner).toMatch(/^▶ Immunofluorescence staining.*\.\.\. step 2 · 29:59$/);
    expect(lineCount(banner, INNER_W)).toBe(1);
  });

  it('a finished one still says "timer done"', () => {
    const s = stepTwoTimer(TITLE_48);
    const end = activeRun(s, 'p')!.timers[1].endsAt! + 1000;
    const banner = textOf(tick(home(s), end).state, 'banner', end);
    expect(banner).toMatch(/^■ Immunofluorescence staining.*\.\.\. step 2: timer done$/);
    expect(lineCount(banner, INNER_W)).toBe(1);
  });

  it('a range timer keeps "minimum reached" and "past time limit"', () => {
    let s = start(library(['p', `# ${TITLE_58}\n1. Let settle for 2-3 min\n2. Next`]), 'p');
    s = home(play(s, ['tap']));
    const timer = activeRun(s, 'p')!.timers[0];
    const min = timer.endsAt! + 1000;
    s = tick(s, min).state;
    expect(textOf(s, 'banner', min)).toMatch(/^■ Immunostaining of.*\.\.\. step 1: minimum reached$/);
    const late = timer.startedAt! + 181_000;
    s = tick(s, late).state;
    expect(textOf(s, 'banner', late)).toMatch(/^▲ Immunostaining of.*\.\.\. step 1: past time limit$/);
  });

  it('with several timers the "(2/3)" position stays next to the time', () => {
    let s = stepTwoTimer(TITLE_58);
    s = addQuickTimer(addQuickTimer(s, '', 300, T0), '', 600, T0);
    const lines = [0, 4000, 8000].map((offset) => textOf(home(s), 'banner', T0 + 1000 + offset));
    const own = lines.find((l) => l.includes('step 2'))!;
    expect(own).toMatch(/^▶ Immunostaining of.*\.\.\. step 2 · 29:5\d \(\d\/3\)$/);
    for (const l of lines) expect(lineCount(l, INNER_W)).toBe(1);
  });

  it('a card step keeps its code', () => {
    let s = start(library(['p', `# ${TITLE_58}\n\n15.2  DIGEST / 30 MIN\nIncubate at 37 C for 30 min.\n\n16.1  AFTER\nNext.\n`]), 'p');
    s = play(s, ['tap']);
    expect(activeRun(s, 'p')!.timers[0]?.status).toBe('running');
    expect(textOf(home(s), 'banner', T0 + 1000)).toMatch(/^▶ Immunostaining of.*\.\.\. 15\.2 · 29:59$/);
  });

  it('a quick timer with a wide name keeps its time', () => {
    const s = addQuickTimer(library(['p', '# P\n1. Wash']), 'M'.repeat(40), 300, T0);
    expect(textOf(home(s), 'banner', T0 + 1000)).toMatch(/^▶ M+\.\.\. · 4:59$/);
  });

  it('the Timers screen cuts the title, not the step code', () => {
    let s = start(library(['p', `# ${TITLE_58}\n1. Incubate for 2 h\n2. Incubate for 3 h\n3. Next`]), 'p');
    s = play(s, ['tap', 'down', 'tap']);
    const rows = textOf(at(s, { kind: 'timers', page: 0 }), 'body', T0 + 1000).split('\n');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatch(/^▶ 1:59:59 {2}Immunostaining of.*\.\.\. step 1$/);
    expect(rows[1]).toMatch(/^▶ 2:59:59 {2}Immunostaining of.*\.\.\. step 2$/);
    for (const row of rows) expect(lineCount(row, INNER_W)).toBe(1);
  });

  it('lines that fit read as before', () => {
    let s = stepTwoTimer('Immunostaining');
    expect(textOf(home(s), 'banner', T0 + 1000)).toBe('▶ Immunostaining step 2 · 29:59');
    expect(textOf(at(s, { kind: 'timers', page: 0 }), 'body', T0 + 1000)).toBe('▶ 29:59  Immunostaining step 2');
    s = addQuickTimer(s, 'Papain digest tube 2 of 3', 300, T0);
    expect(textOf(at(s, { kind: 'timers', page: 0 }), 'body', T0 + 1000)).toBe('▶ 4:59  Papain digest tube 2 of 3\n▶ 29:59  Immunostaining step 2');
  });
});

describe('glass-5: long list rows that differ only at the end stay apart', () => {
  const PANEL = (letter: string) => `# Immunostaining of free-floating sections, antibody panel ${letter}\n1. A\n2. B\n3. C\n4. D\n5. E`;
  const bothRunning = () => start(start(library(['a', PANEL('A')], ['b', PANEL('B')]), 'a'), 'b');
  const fitsRow = (row: string) => {
    expect(textWidth(row), row).toBeLessThanOrEqual(ROW_PX);
    expect(bytes(row), row).toBeLessThanOrEqual(ROW_BYTES);
  };

  it('two running protocols with long titles keep their last words and the step position on Home', () => {
    const rows = rowsOf(at(bothRunning(), { kind: 'home' })).slice(0, 2);
    expect(rows[0]).toMatch(/^▶ Immunostaining.*\.\.\. .*panel B · 1\/5$/);
    expect(rows[1]).toMatch(/^▶ Immunostaining.*\.\.\. .*panel A · 1\/5$/);
    rows.forEach(fitsRow);
  });

  it('and in the Protocols list', () => {
    const rows = rowsOf(at(bothRunning(), { kind: 'library', page: 0, list: 'protocol' }));
    expect(rows[0]).toMatch(/panel A · 1\/5$/);
    expect(rows[1]).toMatch(/panel B · 1\/5$/);
    expect(new Set(rows).size).toBe(rows.length);
    rows.forEach(fitsRow);
  });

  it('two calendar entries for today that share their first fifty characters differ on Today', () => {
    const date = localDate(T0);
    const title = 'Long calendar entry title Long calendar entry title';
    const s = addEvents(library(['a', PANEL('A')]), [
      { id: 'e1', date, time: '09:08', title: `${title} one` },
      { id: 'e2', date, time: '09:08', title: `${title} two` },
    ]);
    const rows = rowsOf(at(s, { kind: 'today', page: 0 }));
    expect(rows[0]).toMatch(/^□ 09:08 Long calendar entry.*\.\.\. .*one$/);
    expect(rows[1]).toMatch(/^□ 09:08 Long calendar entry.*\.\.\. .*two$/);
    rows.forEach(fitsRow);
  });

  it('rows that fit are unchanged, byte for byte', () => {
    const s = start(library(['a', '# Perfusion and fixation\n1. A\n2. B'], ['b', PANEL('B')]), 'a');
    const home = at(s, { kind: 'home' });
    expect(rowsOf(home)).toEqual(screenItems(home, T0).map((i) => glassesText(i.label)));
    const shelf = at(library(['a', PANEL('A')], ['b', PANEL('B')]), { kind: 'library', page: 0, list: 'protocol' });
    expect(rowsOf(shelf)).toEqual(['Immunostaining of free-floating sections, antibody panel A', 'Immunostaining of free-floating sections, antibody panel B']);
  });

  it('fitMiddle starts the kept end at a word, so no half number is shown', () => {
    const row = fitMiddle('▶ Dilution series for the standard curve, plate 2 of 125 wells · 12/45', ROW_PX, ROW_BYTES);
    expect(row).toMatch(/^▶ Dilution series.*\.\.\. .*of 125 wells · 12\/45$/);
    fitsRow(row);
    expect(fitMiddle('Short row', ROW_PX, ROW_BYTES)).toBe('Short row');
    // Many-byte characters: the byte budget holds as well as the width.
    fitsRow(fitMiddle(`▶ ${'μ'.repeat(40)} · 3/45`, ROW_PX, ROW_BYTES));
    expect(fitMiddle(`▶ ${'μ'.repeat(40)} · 3/45`, ROW_PX, ROW_BYTES)).toMatch(/^▶ μ+\.\.\. · 3\/45$/);
  });

  it('step lists keep their cut at the end: a cut in the middle could put two amounts side by side', () => {
    const source = '# P\n1. Add 5 mL penicillin streptomycin stock, 10 mL of 1 M glucose stock and 50 mL serum.\n2. Next';
    const rows = rowsOf(at(library(['p', source]), { kind: 'steps', protocolId: 'p', from: 0 }));
    expect(rows[0]).toMatch(/^□ 1\. Add 5 mL penicillin streptomycin stock, 10 mL.*\.\.\.$/);
    expect(rows[0].indexOf('...')).toBe(rows[0].length - 3);
  });
});

describe('glass-7: a word longer than a page is continued on the next page, and no page is over the byte limit', () => {
  const letters = (pages: string[]) => pages.join('').replace(/\s+/g, '');
  const checkPages = (pages: string[], lines = BODY_LINES) => {
    for (const page of pages) {
      expect(lineCount(page, INNER_W)).toBeLessThanOrEqual(lines);
      expect(bytes(page)).toBeLessThanOrEqual(BOX_BYTES);
    }
  };

  it('a step of 1500 accented letters without a space is shown whole, over several pages', () => {
    const word = 'í'.repeat(1500);
    const s = start(library(['p', `# P\n1. ${word}\n2. Next`]), 'p');
    const pages = stepPages(s.protocols[0].steps[0]);
    expect(pages.length).toBeGreaterThan(1);
    checkPages(pages);
    expect(letters(pages)).toBe(word);
    // What the glasses get: every page whole, and the status line says there is more.
    expect(textOf(s, 'body')).toBe(pages[0]);
    expect(textOf(s, 'body').endsWith('...')).toBe(false);
    expect(textOf(s, 'status')).toMatch(new RegExp(`^▼ 1/${pages.length} · `));
    let shown = '';
    let step = s;
    for (let n = 0; n < pages.length; n++) {
      shown += textOf(step, 'body');
      step = play(step, ['down']);
    }
    expect(shown).toBe(word);
  });

  it('a step of 1600 dots never needs more lines than the body has', () => {
    const word = '.'.repeat(1600);
    const pages = paginate([word], INNER_W, BODY_LINES);
    checkPages(pages);
    expect(letters(pages)).toBe(word);
  });

  it('a 900-character fill-in value keeps every page of its card inside the body', () => {
    const source = '# P\n\n11.1  STOP / VERIFY CYSTEINE\nSOP stock ____ mg/mL\nUse ____ uL for ____ mg.\nHold T1 if unconfirmed.\n\n11.2  NEXT\nGo on.\n';
    const value = 'x'.repeat(900);
    const s = start(setValues(library(['p', source]), 'p', [value, value, value]), 'p');
    const run = activeRun(s, 'p')!;
    // Swipe through the card's pages; the stop point holds the last swipe on the card.
    const seen: string[] = [];
    let step = s;
    for (let n = 0; n < 40 && activeRun(step, 'p')!.stepIndex === run.stepIndex; n++) {
      seen.push(textOf(step, 'body'));
      const next = play(step, ['down']);
      if (next.screen.kind !== 'step' || next.screen.page === (step.screen as { page: number }).page) break;
      step = next;
    }
    expect(seen.length).toBeGreaterThan(3);
    checkPages(seen);
    expect(letters(seen)).toBe(`11.1STOP/VERIFYCYSTEINESOPstock${value}mg/mLUse${value}uLfor${value}mg.HoldT1ifunconfirmed.`);
  });

  it('a long word after ordinary words: nothing is lost and the order is kept', () => {
    const word = 'ACGT'.repeat(300);
    const para = `Order the primer ${word} from the core facility.`;
    const pages = paginate(['First line.', para, '▲ Keep on ice'], INNER_W, BODY_LINES);
    checkPages(pages);
    expect(letters(pages)).toBe(`First line.${para}▲ Keep on ice`.replace(/\s+/g, ''));
  });

  it('paragraphs of narrow many-byte letters are split before a page passes 990 bytes', () => {
    const para = Array.from({ length: 40 }, () => 'í'.repeat(30)).join(' ');
    const pages = paginate([para, para], INNER_W, BODY_LINES);
    checkPages(pages);
    expect(letters(pages)).toBe(`${para}${para}`.replace(/\s+/g, ''));
  });

  it('the Ingredients list holds to the same limits', () => {
    const source = `# X\nIngredients:\n- 5 mL DS\n- ____ µL papain\n1. Mix.`;
    const s = setValues(library(['b', source]), 'b', ['í'.repeat(1500)]);
    const pages = materialPages(s.protocols[0], 1, s.values.b);
    checkPages(pages, MATERIAL_LINES);
    expect(letters(pages)).toBe(`•5mLDS•${'í'.repeat(1500)}μLpapain`);
  });

  it('text that fitted a page before is paged exactly as before', () => {
    const long = 'Carefully transfer each section with a fine brush into the well, keeping the order of sections. '.repeat(6).trim();
    const pages = paginate([long, '▲ warning line'], INNER_W, BODY_LINES);
    expect(pages.join(' ').replace(/\s+/g, ' ')).toBe(`${long} ▲ warning line`);
    expect(paginate(['One.', 'Two.'], INNER_W, BODY_LINES)).toEqual(['One.\nTwo.']);
  });
});

describe('fitHead: only the head gives way', () => {
  it('leaves a line that fits alone', () => {
    expect(fitHead('▶ Wash', ' step 2 · 4:59', INNER_W)).toBe('▶ Wash step 2 · 4:59');
  });

  it('shortens the head and keeps the whole tail on one line', () => {
    const line = fitHead(`▶ ${'Long title '.repeat(12)}`, ' step 12 · 1:59:59 (2/3)', INNER_W);
    expect(line).toMatch(/^▶ Long title.*\.\.\. step 12 · 1:59:59 \(2\/3\)$/);
    expect(textWidth(line)).toBeLessThanOrEqual(INNER_W);
  });

  it('never returns a line wider than the room, whatever the tail', () => {
    for (let n = 1; n < 120; n += 7) {
      const line = fitHead('WWWWWWWWWW WWWWWWWWWW', ` · ${'8'.repeat(n)}`, 300);
      expect(textWidth(line)).toBeLessThanOrEqual(300);
    }
  });
});
