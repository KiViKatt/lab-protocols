import { getAdvW } from '@evenrealities/pretext';
import { describe, expect, it } from 'vitest';
import { JOVE_562 } from '../src/data/jove562';
import { STARTER_PROTOCOLS } from '../src/data/starter';
import { glassesText } from '../src/glasses/text';

const MIDDLE_DOT = '\u00b7';
const BLACK_SQUARE = '\u25a0';
const WHITE_SQUARE = '\u25a1';
const DEGREE = '\u00b0';

/** Characters that turn up in pasted protocol text and have no glyph in the glasses font. */
const PASTED: [codePoint: number, name: string, shownAs: string][] = [
  [0x2004, 'three-per-em space', ' '],
  [0x2005, 'four-per-em space', ' '],
  [0x2006, 'six-per-em space', ' '],
  [0x2008, 'punctuation space', ' '],
  [0x200a, 'hair space', ' '],
  [0x205f, 'medium mathematical space', ' '],
  [0x2028, 'line separator', ' '],
  [0x2029, 'paragraph separator', ' '],
  [0x22c5, 'dot operator', MIDDLE_DOT],
  [0x2027, 'hyphenation point', MIDDLE_DOT],
  [0x2215, 'division slash', '/'],
  [0x0060, 'backtick', "'"],
  [0x00b4, 'acute accent', "'"],
  [0x02bc, 'modifier apostrophe', "'"],
  [0x25aa, 'small black square', BLACK_SQUARE],
  [0x25ab, 'small white square', WHITE_SQUARE],
  [0x2715, 'multiplication x', 'x'],
  [0x2716, 'heavy multiplication x', 'x'],
  [0x2717, 'ballot x', 'x'],
  [0x2718, 'heavy ballot x', 'x'],
  [0x2612, 'ballot box with x', 'x'],
  [0x2153, 'one third', '1/3'],
  [0x2154, 'two thirds', '2/3'],
  [0x02dc, 'small tilde', '~'],
  [0x02da, 'ring above', DEGREE],
];

describe('glassesText: characters from pasted text', () => {
  for (const [codePoint, name, shownAs] of PASTED) {
    const label = `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')} ${name}`;
    it(`shows ${label} as ${JSON.stringify(shownAs)}, not "?"`, () => {
      expect(glassesText(String.fromCodePoint(codePoint))).toBe(shownAs);
      // What it is shown as has to exist in the glasses font itself.
      for (const ch of shownAs) {
        if (ch !== ' ') expect(getAdvW(ch.codePointAt(0)!)).toBeGreaterThan(0);
      }
    });
  }

  it('keeps a quantity readable when number and unit are joined by a typographic space', () => {
    expect(glassesText('5\u200amL')).toBe('5 mL');
    expect(glassesText('37\u2009\u02daC')).toBe(`37 ${DEGREE}C`);
    expect(glassesText('2 mg\u22c5mL\u207b\u00b9')).not.toContain('?');
    expect(glassesText('\u2153 of the volume')).toBe('1/3 of the volume');
  });
});

describe('glassesText: built-in protocols', () => {
  it('draws every character used in the built-in protocol texts', () => {
    const used = new Set<string>();
    for (const { source } of [...JOVE_562, ...STARTER_PROTOCOLS]) {
      for (const ch of source) used.add(ch);
    }
    expect(used.size).toBeGreaterThan(40);
    const lost = [...used]
      .filter((ch) => ch !== '?' && ch !== '\n' && glassesText(ch) === '?')
      .map((ch) => `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`);
    expect(lost).toEqual([]);
  });
});
