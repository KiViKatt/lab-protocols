import { describe, expect, it } from 'vitest';
import { NEW_PROTOCOL_TEMPLATE, parseProtocol, protocolFromSource } from '../src/core/parse';
import { STARTER_PROTOCOLS } from '../src/data/starter';
import { exportText, splitProtocols } from '../src/phone/split';

describe('parseProtocol', () => {
  it('reads title, materials, sections, steps, notes and warnings', () => {
    const p = parseProtocol(`# My IHC
Materials:
- PBS
- Triton X-100

## Day 1
1. Wash 3 × 5 min in PBS.
2. Block for 1 h.
   ! Do not let sections dry
   > 500 µL per well
   an indented line is a note too
## Day 2
3. Mount [-]
`);
    expect(p.title).toBe('My IHC');
    expect(p.materials).toEqual(['PBS', 'Triton X-100']);
    expect(p.steps.map((s) => s.text)).toEqual(['Wash 3 × 5 min in PBS.', 'Block for 1 h.', 'Mount']);
    expect(p.steps[0].timer).toEqual({ seconds: 300, rounds: 3 });
    expect(p.steps[0].section).toBe('Day 1');
    expect(p.steps[1].warnings).toEqual(['Do not let sections dry']);
    expect(p.steps[1].notes).toEqual(['500 µL per well', 'an indented line is a note too']);
    expect(p.steps[2].section).toBe('Day 2');
    expect(p.steps[2].timer).toBeUndefined();
  });

  it('prefers an explicit tag over text, and [-] switches detection off', () => {
    const p = parseProtocol('# T\n1. Incubate 10 min [15m]\n2. Use within 30 min [-]\n3. Spin [45s] hard\n4. Add [optional] dye');
    expect(p.steps[0]).toMatchObject({ text: 'Incubate 10 min', timer: { seconds: 900, rounds: 1 } });
    expect(p.steps[1].text).toBe('Use within 30 min');
    expect(p.steps[1].timer).toBeUndefined();
    expect(p.steps[2]).toMatchObject({ text: 'Spin hard', timer: { seconds: 45, rounds: 1 } });
    expect(p.steps[3].text).toBe('Add [optional] dye');
  });

  it('accepts plain pasted text without markers', () => {
    const p = parseProtocol('Quick stain\nRinse slides\nStain for 5 min\nRinse again');
    expect(p.title).toBe('Quick stain');
    expect(p.steps.map((s) => s.text)).toEqual(['Rinse slides', 'Stain for 5 min', 'Rinse again']);
  });

  it('ends a materials block at the first numbered step', () => {
    const p = parseProtocol('# T\nReagents:\nPBS\nPFA\n1. First step\n2. Second step');
    expect(p.materials).toEqual(['PBS', 'PFA']);
    expect(p.steps).toHaveLength(2);
  });

  it('handles empty input', () => {
    const p = parseProtocol('   \n');
    expect(p).toEqual({ title: 'Untitled protocol', materials: [], ingredients: [], steps: [] });
  });

  it('parses the built-in template and starter protocols sensibly', () => {
    const template = parseProtocol(NEW_PROTOCOL_TEMPLATE);
    expect(template.steps).toHaveLength(8);
    expect(template.steps[3].timer).toEqual({ seconds: 120, rounds: 1, maxSeconds: 180 });
    expect(template.steps[4]).toMatchObject({ text: 'Rinse the wells five times', count: 5 });
    expect(template.steps[5]).toMatchObject({ hold: true, blankCount: 1 });
    expect(template.steps[6].timer).toEqual({ seconds: 5400, rounds: 1 });
    expect(template.steps[7].timer).toBeUndefined();
    for (const { source } of STARTER_PROTOCOLS) {
      const p = parseProtocol(source);
      expect(p.steps.length).toBeGreaterThanOrEqual(10);
      expect(p.materials.length).toBeGreaterThan(3);
      expect(p.steps.every((s) => s.text.length > 0 && !/\[[^\]]*\]/.test(s.text))).toBe(true);
    }
  });
});

describe('splitProtocols', () => {
  it('splits on top-level headings only', () => {
    const parts = splitProtocols('# A\n1. one\n## Sub\n2. two\n\n# B\n1. uno\n');
    expect(parts).toHaveLength(2);
    expect(parseProtocol(parts[0]).steps).toHaveLength(2);
    expect(parseProtocol(parts[1]).title).toBe('B');
  });
  it('returns nothing for blank text', () => {
    expect(splitProtocols('\n  \n')).toEqual([]);
  });
  it('exports text that splits back into the same protocols, even ones saved without a title line', () => {
    const cards = protocolFromSource('15.2  DIGEST\nIncubate for 30 min.\n', 0, { id: 'a' });
    const titled = protocolFromSource('# Second\n1. Step\n', 0, { id: 'b' });
    const parts = splitProtocols(exportText([titled, cards, titled]));
    expect(parts.map((part) => parseProtocol(part).title)).toEqual(['Second', 'Untitled protocol', 'Second']);
    expect(parts.map((part) => parseProtocol(part).steps.length)).toEqual([1, 1, 1]);
  });
});
