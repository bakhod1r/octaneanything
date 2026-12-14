// Typed-text corpus (case variants, text typed twice with another case, punctuation) and hover-then-leave sequences.
import { describe, expect, it } from 'vitest';
import { PUNCTUATION, caseVariants, duplicateItemProps, foldedConstants, hoverSweep, stringSweep, stringVariants, typedSweep } from '../../src/fuzz.js';
import type { Probe, Scenario } from '../../src/types.js';

const field = { label: 'New tag' };
const add = { role: 'button', name: 'Add' };
const base: Scenario[] = [
  { name: 'add', props: { max: 3 }, steps: [{ do: 'type', target: field, text: 'Red' }, { do: 'click', target: add }] },
];
const probe: Probe = { elements: [{ target: field, kind: 'text' }, { target: add, kind: 'button' }] };
const typedTexts = (list: { sc: Scenario }[]) => list.flatMap(({ sc }) => sc.steps.filter((s) => s.do === 'type').map((s) => (s as { text: string }).text));

describe('caseVariants', () => {
  it('gives upper, lower and Title variants that differ, none for text without letters', () => {
    expect(caseVariants('Red').sort()).toEqual(['RED', 'red']);
    expect(caseVariants('red').sort()).toEqual(['RED', 'Red']);
    expect(caseVariants('hello world').sort()).toEqual(['HELLO WORLD', 'Hello World']);
    expect(caseVariants('123')).toEqual([]);
  });
});

describe('typedSweep corpus', () => {
  const sweep = typedSweep(base, probe, []);
  it('retypes each recorded text in other cases', () => {
    const t = typedTexts(sweep);
    expect(t).toContain('red');
    expect(t).toContain('RED');
  });
  it('types the text twice with a different case in one sequence, with the commit repeated', () => {
    const twice = sweep.map((x) => x.sc.steps).find((s) => s.filter((x) => x.do === 'type').length === 2 && (s[0] as { text: string }).text === 'Red');
    expect(twice).toBeTruthy();
    expect(twice!.map((s) => s.do)).toEqual(['type', 'click', 'type', 'click']);
    expect((twice![2] as { text: string }).text).not.toBe('Red');
    expect((twice![2] as { text: string }).text.toLowerCase()).toBe('red');
  });
  it('appends and prepends punctuation, sign, letter, non-ASCII and emoji characters', () => {
    const t = typedTexts(sweep);
    for (const c of PUNCTUATION) {
      expect(t, c).toContain('Red' + c);
      expect(t, c).toContain(c + 'Red');
    }
    expect(PUNCTUATION).toEqual(expect.arrayContaining(['+', '-', '.', ',', 'e', 'E', ' ', 'a', 'é', '😀']));
  });
  it('is deterministic', () => {
    expect(JSON.stringify(typedSweep(base, probe, []))).toBe(JSON.stringify(sweep));
  });
});

describe('hoverSweep', () => {
  const star = { role: 'radio', name: '3 stars' };
  const other = { role: 'radio', name: '1 star' };
  const hov: Scenario[] = [{ name: 'hover', props: {}, steps: [{ do: 'hover', target: star }] }, { name: 'plain', props: {}, steps: [{ do: 'click', target: star }] }];
  const p: Probe = { elements: [{ target: star, kind: 'other' }, { target: other, kind: 'other' }] };
  it('follows every recorded hover with a leave and with a move to another element', () => {
    const out = hoverSweep(hov, p);
    expect(out.map((s) => s.steps.map((x) => x.do))).toEqual([['hover', 'unhover'], ['hover', 'hover']]);
    expect(out[0]!.steps[1]).toEqual({ do: 'unhover', target: star });
    expect(out[1]!.steps[1]).toMatchObject({ do: 'hover', target: other });
  });
  it('adds nothing when the recording never hovered', () => {
    expect(hoverSweep([hov[1]!], p)).toEqual([]);
  });
});

describe('stringVariants', () => {
  it('has long, Unicode and mixed-case variants built from the value', () => {
    const v = stringVariants('Ada');
    for (const n of [11, 41, 81, 201]) expect(v.some((x) => x.length === n && x.startsWith('Ada'))).toBe(true);
    expect(v).toEqual(expect.arrayContaining(['\u00e9', 'e\u0301', 'Ada' + 'e\u0301', '\u00df', '\u0130', '\u0131', '\u{1F469}\u200D\u{1F469}\u200D\u{1F467}']));
    expect(v.some((x) => /[\u0590-\u05ff]/.test(x))).toBe(true);
    expect(v.some((x) => /[\u0600-\u06ff]/.test(x))).toBe(true);
    expect(v).toEqual(expect.arrayContaining(['ADA', 'ada', 'AdA']));
    expect(v).not.toContain('Ada');
  });
  it('builds long text even from an empty or blank value', () => {
    expect(stringVariants('').some((x) => x.length === 201)).toBe(true);
  });
  it('typedSweep retypes recorded text with them', () => {
    const base: Scenario[] = [{ name: 'a', props: {}, steps: [{ do: 'type', target: { label: 'Name' }, text: 'Ada' }] }];
    const t = typedSweep(base, { elements: [{ target: { label: 'Name' }, kind: 'text' }] }, []).flatMap(({ sc }) => sc.steps.map((s) => (s as { text?: string }).text));
    expect(t.some((x) => x?.length === 41)).toBe(true);
    expect(t).toContain('\u0130');
  });
});

describe('stringSweep', () => {
  const base: Scenario[] = [{ name: 'card', props: { title: 'Title', n: 3 }, steps: [{ do: 'click', target: { role: 'button' } }] }];
  it('replaces one string prop at a time, keeps the steps and leaves other props alone', () => {
    const out = stringSweep(base, false);
    expect(out.length).toBeGreaterThan(10);
    for (const sc of out) {
      expect(sc.props.n).toBe(3);
      expect(sc.steps).toEqual(base[0]!.steps);
      expect(typeof sc.props.title).toBe('string');
      expect(sc.props.title).not.toBe('Title');
    }
    expect(out.some((sc) => (sc.props.title as string).length === 41)).toBe(true);
  });
  it('also sets long and Unicode children when the original reads children', () => {
    const out = stringSweep(base, true);
    const kids = out.map((sc) => sc.props.children).filter((x): x is string => typeof x === 'string');
    expect(kids.some((x) => x.length === 41)).toBe(true);
    expect(kids.some((x) => x.length === 81)).toBe(true);
    expect(stringSweep(base, false).some((sc) => 'children' in sc.props)).toBe(false);
  });
  it('is deterministic and capped', () => {
    expect(stringSweep(base, true)).toEqual(stringSweep(base, true));
    expect(stringSweep(base, true, 5)).toHaveLength(5);
  });
});

describe('foldedConstants', () => {
  it('folds literal arithmetic, constants referring to constants, and inline arithmetic', () => {
    const f = foldedConstants(`const MAX = 60 * 2;\nconst NEXT = MAX + 1;\nconst W = 'ad' + 'min';\nconst P = 2 ** 3;\nfunction f(n){ return n <= 10 * 5 }`);
    expect(f.numbers).toEqual(expect.arrayContaining([120, 121, 8, 50]));
    expect(f.strings).toContain('admin');
  });
  it('does not evaluate code and ignores what it cannot fold', () => {
    const f = foldedConstants(`const A = Math.floor(7.5);\nconst B = process.exit(1) + 1;\nconst C = x * 2;\nconst D = 4 / 0;`);
    expect(f.numbers).toEqual([]);
  });
  it('reads script blocks of single-file components', () => {
    expect(foldedConstants(`<script>const LIMIT = 6 * 7;</script><div/>`).numbers).toContain(42);
  });
});

describe('duplicateItemProps', () => {
  it('copies the first item under a new numeric id with the same text', () => {
    const d = duplicateItemProps({ initial: [{ id: 1, name: 'Alpha' }, { id: 2, name: 'Beta' }], x: 1 })!;
    expect(d.text).toBe('Alpha');
    expect(d.props.initial).toEqual([{ id: 1, name: 'Alpha' }, { id: 3, name: 'Alpha' }, { id: 2, name: 'Beta' }]);
    expect(d.props.x).toBe(1);
  });
  it('gives nothing when there is no list of objects with text', () => {
    expect(duplicateItemProps({ a: 1, b: ['x'] })).toBeNull();
    expect(duplicateItemProps({ items: [{ id: 1 }] })).toBeNull();
  });
});
