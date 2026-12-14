import { describe, expect, it } from 'vitest';
import { scenarioName } from '../../src/from-tests/convert.js';
import { mergeAccepted, type GeneratedLine } from '../../src/from-tests/merge.js';

const gen = (name: string, steps: unknown[] = [{ do: 'click', target: { role: 'button', name: 'Go' } }], props: Record<string, unknown> = {}): GeneratedLine => ({ name, props, steps, note: 'from x' });
const lines = (s: string) => s.split('\n').filter(Boolean);

describe('scenario names', () => {
  it('start with "t: <file> > <test name>", numbered only when a test renders several times', () => {
    expect(scenarioName('tests/a.test.jsx', 'Counter > adds', 0, 1)).toBe('t: tests/a.test.jsx > Counter > adds');
    expect(scenarioName('tests/a.test.jsx', 'adds', 1, 2)).toBe('t: tests/a.test.jsx > adds #2');
  });
  it('collapses whitespace and bounds the length', () => {
    expect(scenarioName('f', 'a   b\n c', 0, 1)).toBe('t: f > a b c');
    expect(scenarioName('f', 'x'.repeat(500), 0, 1).length).toBeLessThanOrEqual(3 + 160);
  });
});

describe('mergeAccepted', () => {
  it('appends generated lines after hand-written ones, leaving the hand-written text byte for byte', () => {
    const hand = '// my scenarios\n{"name":"mount","props":{},"steps":[]}\n\n{"name":"mine",  "props":{"a":1},"steps":[]}\n';
    const m = mergeAccepted(hand, [gen('t: a > one')]);
    expect(m.text.startsWith(hand)).toBe(true);
    expect(lines(m.text).at(-1)).toContain('"t: a > one"');
    expect(m.added).toEqual(['t: a > one']);
  });
  it('regeneration replaces only the lines whose name starts with "t: "', () => {
    const old = [
      '{"name":"mount","props":{},"steps":[]}',
      JSON.stringify(gen('t: a > one', [{ do: 'click', target: { text: 'old' } }])),
      '{"name":"tab-order","props":{},"steps":[{"do":"tab"}]}',
      JSON.stringify(gen('t: a > gone')),
    ].join('\n') + '\n';
    const m = mergeAccepted(old, [gen('t: a > one'), gen('t: a > two', [{ do: 'tab' }, { do: 'tab' }])]);
    const names = lines(m.text).map((l) => JSON.parse(l).name);
    expect(names).toEqual(['mount', 'tab-order', 't: a > one', 't: a > two']);
    expect(m.replaced).toBe(1);
    expect(m.removed).toBe(1);
    expect(m.text).not.toContain('"old"');
    expect(m.text).toContain('{"name":"mount","props":{},"steps":[]}');
  });
  it('drops a generated scenario whose props+steps equal a hand-written one', () => {
    const hand = JSON.stringify({ name: 'click-go', props: {}, steps: [{ do: 'click', target: { role: 'button', name: 'Go' } }] }) + '\n';
    const m = mergeAccepted(hand, [gen('t: a > same'), gen('t: a > other', [{ do: 'tab' }])]);
    expect(m.droppedDuplicates).toEqual([{ name: 't: a > same', of: 'click-go' }]);
    expect(lines(m.text).map((l) => JSON.parse(l).name)).toEqual(['click-go', 't: a > other']);
  });
  it('is idempotent', () => {
    const g = [gen('t: a > one'), gen('t: a > two', [{ do: 'tab' }])];
    const once = mergeAccepted('{"name":"mount","props":{},"steps":[]}\n', g).text;
    expect(mergeAccepted(once, g).text).toBe(once);
  });
  it('works on an empty or missing file, and keeps a hand-written file without a trailing newline', () => {
    expect(mergeAccepted('', [gen('t: a > one')]).added).toHaveLength(1);
    expect(mergeAccepted('{"name":"m","props":{},"steps":[]}', [gen('t: a > one')]).text.startsWith('{"name":"m","props":{},"steps":[]}\n')).toBe(true);
  });
  it('leaves a hand-written line that is not valid JSON alone', () => {
    const m = mergeAccepted('not json\n', [gen('t: a > one')]);
    expect(lines(m.text)[0]).toBe('not json');
  });
});
