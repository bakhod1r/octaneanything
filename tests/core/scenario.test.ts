import { describe, expect, it } from 'vitest';
import { hasInteraction, parseScenarios, ScenarioError } from '../../src/scenario.js';

describe('parseScenarios', () => {
  it('parses valid lines and skips blanks and // comments', () => {
    const list = parseScenarios(
      [
        '// starter',
        '{"name":"a","props":{"x":1}}',
        '',
        '{"name":"b","steps":[{"do":"click","target":{"role":"button","name":"Go"}},{"do":"type","target":{"label":"Name"},"text":"x"},{"do":"wait","ms":5},{"do":"rerender","props":{}},{"do":"keydown","key":"Enter"},{"do":"unmount"}]}',
      ].join('\n'),
    );
    expect(list.map((s) => s.name)).toEqual(['a', 'b']);
    expect(list[0]!.steps).toEqual([]);
    expect(list[1]!.props).toEqual({});
    expect(hasInteraction(list[0]!)).toBe(false);
    expect(hasInteraction(list[1]!)).toBe(true);
  });
  const bad: [string, RegExp][] = [
    ['{', /invalid JSON/],
    ['{"props":{}}', /non-empty "name"/],
    ['{"name":"a","steps":[{"do":"fly"}]}', /unknown step "fly"/],
    ['{"name":"a","steps":[{"do":"click"}]}', /target must be an object/],
    ['{"name":"a","steps":[{"do":"click","target":{"role":"button","css":"b"}}]}', /exactly one of/],
    ['{"name":"a","steps":[{"do":"click","target":{"text":"x","name":"y"}}]}', /only valid with "role"/],
    ['{"name":"a","steps":[{"do":"type","target":{"text":"x"}}]}', /type needs "text"/],
    ['{"name":"a","steps":[{"do":"wait","ms":20000}]}', /between 0 and 10000/],
    ['{"name":"a","extra":1}', /unknown key "extra"/],
    ['{"name":"a"}\n{"name":"a"}', /duplicate scenario name/],
  ];
  for (const [text, re] of bad) {
    it(`rejects ${text.slice(0, 50)}`, () => {
      expect(() => parseScenarios(text, 's.jsonl')).toThrow(ScenarioError);
      expect(() => parseScenarios(text, 's.jsonl')).toThrow(re);
    });
  }
  it('names the line in errors', () => {
    expect(() => parseScenarios('{"name":"a"}\n{"name":1}', 's.jsonl')).toThrow(/^s\.jsonl:2:/);
  });
});
