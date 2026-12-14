import { describe, expect, it } from 'vitest';
import { parseScenarios, scenariosToJsonl, usesAdvance, hasInteraction, ScenarioError } from '../../src/scenario.js';
import { stepLabel } from '../../src/runner/page-core.js';

describe('advance step', () => {
  const line = (steps: unknown[]) => JSON.stringify({ name: 's', props: {}, steps });
  it('parses { "advance": ms } and round-trips to the file form', () => {
    const [s] = parseScenarios(line([{ advance: 300 }, { do: 'unmount' }]));
    expect(s!.steps[0]).toEqual({ do: 'advance', ms: 300 });
    expect(usesAdvance(s!)).toBe(true);
    expect(JSON.parse(scenariosToJsonl([s!])).steps[0]).toEqual({ advance: 300 });
    expect(stepLabel(s!.steps[0]!)).toBe('advance 300ms');
    expect(hasInteraction({ name: 'x', props: {}, steps: [{ do: 'advance', ms: 5 }] })).toBe(false);
  });
  it('rejects bad values with the location', () => {
    for (const bad of [{ advance: -1 }, { advance: '5' }, { advance: 1e9 }, { advance: 5, ms: 1 }]) {
      expect(() => parseScenarios(line([bad]), 'x.jsonl')).toThrow(ScenarioError);
    }
    expect(() => parseScenarios(line([{ advance: -1 }]), 'x.jsonl')).toThrow(/x\.jsonl:1 step 0: "advance" must be a number/);
    expect(() => parseScenarios(line([{ do: 'advance', ms: 5 }]))).toThrow(/\{ "advance": <ms> \}/);
  });
});
