import { describe, expect, it } from 'vitest';
import { freshScenario, harvestWords, perturb, perturbedScenario, rng } from '../../src/fuzz.js';
import { hydrateProps, serializeValue } from '../../src/runner/serialize.js';

describe('fuzz helpers', () => {
  it('rng is deterministic per seed', () => {
    const a = rng(42);
    const b = rng(42);
    const xs = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(xs);
    expect(rng(43)()).not.toBe(xs[0]);
  });
  it('perturb keeps types, spies and ids', () => {
    const r = rng(1);
    for (let i = 0; i < 200; i++) {
      const v = perturb({ n: 3, s: 'ab', b: true, spy: { $spy: 'onX' }, items: [{ id: 1, name: 'x' }, { id: 2, name: 'y' }] }, r) as Record<string, unknown>;
      expect(typeof v.n).toBe('number');
      expect(typeof v.s).toBe('string');
      expect(typeof v.b).toBe('boolean');
      expect(v.spy).toEqual({ $spy: 'onX' });
      for (const it of v.items as { id: number }[]) expect([1, 2]).toContain(it.id);
    }
  });
  it('builds fresh and perturbed scenarios from a probe', () => {
    const probe = { elements: [{ target: { role: 'button', name: 'Go' }, kind: 'button' as const }, { target: { label: 'Name' }, kind: 'text' as const }] };
    const s = freshScenario(rng(7), [{ name: 'a', props: { x: 1 }, steps: [] }], probe, ['word'], 'f0');
    expect(s.steps.length).toBeGreaterThan(0);
    // Fresh cases start from the base props or (about a third) from perturbed ones.
    expect(Object.keys(s.props)).toEqual(['x']);
    const p = perturbedScenario(rng(7), { name: 'a', props: { x: 1 }, steps: [{ do: 'rerender', props: { x: 2 } }] }, 'p0');
    expect(p.name).toBe('p0');
    expect(p.steps[0]!.do).toBe('rerender');
    // Perturbed cases get fresh interaction steps appended.
    const q = perturbedScenario(rng(7), { name: 'a', props: { x: 1 }, steps: [] }, 'p1', () => [{ do: 'click', target: { text: 'Go' } }]);
    expect(q.steps).toEqual([{ do: 'click', target: { text: 'Go' } }]);
  });
  it('perturbs a top-level id and spy return values, not list item ids', () => {
    let changedId = false;
    let changedReturn = false;
    for (let s = 1; s < 40; s++) {
      const p = perturb({ id: 'a', items: [{ id: 1 }], ok: { $spy: 'ok', returns: true } }, rng(s)) as Record<string, unknown>;
      if (p.id !== 'a') changedId = true;
      if ((p.ok as { returns: unknown }).returns !== true) changedReturn = true;
      expect(JSON.stringify(p.items)).not.toContain('"id":2');
    }
    expect(changedId && changedReturn).toBe(true);
  });
  it('harvests words from recorded text', () => {
    expect(harvestWords([{ name: 's', observations: [{ at: 'mount', dom: [{ tag: 'p', attrs: {}, children: ['Hello brave world'] }], controls: [], focus: null, spies: [], console: [], errors: [] }] }])).toEqual(['Hello', 'brave', 'world']);
  });
});

describe('spy props', () => {
  it('turns $spy markers into recording functions', () => {
    const calls: [string, unknown[]][] = [];
    const p = hydrateProps({ onSave: { $spy: 'save', returns: 5 }, nested: [{ $spy: 'n' }], keep: 1, u: { $undefined: true } }, (n, a) => calls.push([n, a]));
    expect((p.onSave as (x: number) => number)(1)).toBe(5);
    ((p.nested as unknown[])[0] as () => void)();
    expect(calls).toEqual([['save', [1]], ['n', []]]);
    expect(p.keep).toBe(1);
    expect('u' in p && p.u === undefined).toBe(true);
  });
  it('serializes values without framework detail', () => {
    expect(serializeValue({ b: 1, a: [undefined, () => 1, new Date(0)] })).toEqual({ a: [{ $undefined: true }, { $fn: true }, { $date: '1970-01-01T00:00:00.000Z' }], b: 1 });
    const cyc: Record<string, unknown> = {};
    cyc.self = cyc;
    expect(serializeValue(cyc)).toEqual({ self: { $cycle: true } });
    expect(serializeValue({ type: 'click', preventDefault() {}, nativeEvent: {} })).toEqual({ $event: 'click' });
  });
});
