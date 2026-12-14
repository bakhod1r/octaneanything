// analyze: preact, svelte4, solid2 (source kinds, version-based detection, risk codes).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { analyze, rangeMajor, readinessOf, type AnalyzeResult, type Unit } from '../../src/analyze/index.js';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fx = (name: string) => path.join(FIX, name);

function unit(r: AnalyzeResult, id: string): Unit {
  const u = r.units.find((x) => x.id === id);
  if (!u) throw new Error(`no unit ${id}; have ${r.units.map((x) => x.id).join(', ')}`);
  return u;
}
const codes = (u: Unit) => u.risks.map((r) => r.code);
const has = (r: AnalyzeResult, id: string, code: string) => expect(codes(unit(r, id)), `${id} should have ${code}`).toContain(code);
const lacks = (r: AnalyzeResult, id: string, code: string) => expect(codes(unit(r, id)), `${id} should not have ${code}`).not.toContain(code);
const sources = (r: AnalyzeResult) => new Set(r.units.map((u) => u.source));

describe('preact', () => {
  let r: AnalyzeResult;
  beforeAll(async () => {
    r = await analyze(fx('preact'));
  });

  it('detects preact from imports (preact, preact/hooks, preact/compat, @preact/signals)', () => {
    expect([...sources(r)]).toEqual(['preact']);
    expect(r.summary.bySource.preact).toBe(r.units.length);
    expect(r.summary.bySource.react).toBe(0);
  });

  it('preact-controlled-reject: conditional setter, early return, filtered value', () => {
    for (const id of ['src/Lock.tsx#Digits', 'src/Lock.tsx#EarlyReturn', 'src/Lock.tsx#Filtered']) {
      has(r, id, 'preact-controlled-reject');
      expect(unit(r, id).readiness).toBe('hard');
    }
    const msg = unit(r, 'src/Lock.tsx#Digits').risks.find((x) => x.code === 'preact-controlled-reject')!;
    expect(msg.severity).toBe('high');
    expect(msg.message).toMatch(/stays in the field/);
    expect(msg.message).toMatch(/snaps back/);
  });

  it('preact-controlled-reject negatives: plain setter, other state, uncontrolled', () => {
    for (const id of ['src/Lock.tsx#Plain', 'src/Lock.tsx#Flag', 'src/Lock.tsx#Uncontrolled']) lacks(r, id, 'preact-controlled-reject');
  });

  it('preact-compat-onchange: only under preact/compat, only text entry', () => {
    has(r, 'src/Compat.tsx#Name', 'preact-compat-onchange');
    expect(unit(r, 'src/Compat.tsx#Name').risks.find((x) => x.code === 'preact-compat-onchange')?.severity).toBe('high');
    lacks(r, 'src/Compat.tsx#Check', 'preact-compat-onchange');
    lacks(r, 'src/Core.tsx#Core', 'preact-compat-onchange'); // core Preact: onChange is already native
    for (const u of r.units) expect(codes(u)).not.toContain('react-text-onchange');
  });

  it('preact-signal-in-jsx: {sig} and {sig.value} flagged, a plain local is not', () => {
    has(r, 'src/Sig.tsx#Counter', 'preact-signal-in-jsx');
    expect(unit(r, 'src/Sig.tsx#Counter').risks.filter((x) => x.code === 'preact-signal-in-jsx')).toHaveLength(2);
    has(r, 'src/Sig.tsx#Local', 'preact-signal-in-jsx');
    expect(unit(r, 'src/Sig.tsx#Counter').risks.find((x) => x.code === 'preact-signal-in-jsx')?.severity).toBe('medium');
    lacks(r, 'src/Sig.tsx#Snapshot', 'preact-signal-in-jsx');
  });

  it('preact-class-component is a blocker', () => {
    has(r, 'src/Cls.tsx#Legacy', 'preact-class-component');
    expect(unit(r, 'src/Cls.tsx#Legacy').readiness).toBe('blocked');
  });

  it('React detectors run under the preact- prefix; React-only ones do not', () => {
    for (const c of ['preact-forward-ref', 'preact-hook-no-deps', 'preact-hook-in-loop', 'preact-children-inspection', 'preact-and-guard']) has(r, 'src/Shared.tsx#Field', c);
    expect(unit(r, 'src/Shared.tsx#Clean').risks).toEqual([]);
    for (const u of r.units) for (const c of codes(u)) expect(c.startsWith('react-'), `${u.id}: ${c}`).toBe(false);
  });

  it('a react import is preact when package.json has preact and no react (with an info note)', async () => {
    const a = await analyze(fx('preact-alias'));
    expect(unit(a, 'src/Search.tsx#Search').source).toBe('preact');
    has(a, 'src/Search.tsx#Search', 'preact-aliased-react');
    has(a, 'src/Search.tsx#Search', 'preact-compat-onchange');
    expect(unit(a, 'src/Search.tsx#Search').risks.find((x) => x.code === 'preact-aliased-react')?.severity).toBe('info');
  });

  it('a react import is preact when a root bundler config aliases react to preact/compat', async () => {
    const a = await analyze(fx('preact-vite'));
    expect(unit(a, 'src/Box.tsx#Box').source).toBe('preact');
    has(a, 'src/Box.tsx#Box', 'preact-aliased-react');
  });

  it('negative: react and preact both installed with no detectable alias stays react', async () => {
    const a = await analyze(fx('preact-noalias'));
    expect(unit(a, 'src/Box.tsx#Box').source).toBe('react');
    lacks(a, 'src/Box.tsx#Box', 'preact-aliased-react');
    has(a, 'src/Box.tsx#Box', 'react-text-onchange');
  });
});

describe('svelte4 (by installed or declared major of svelte)', () => {
  it('installed svelte 4.2.20 -> svelte4; installed 5.x -> svelte (Svelte 5 rules)', async () => {
    const four = await analyze(fx('svelte4'));
    expect([...sources(four)]).toEqual(['svelte4']);
    expect(four.summary.bySource.svelte4).toBe(five_count(four));
    const five = await analyze(fx('svelte5'));
    expect([...sources(five)]).toEqual(['svelte']);
    expect(codes(unit(five, 'src/Runes.svelte#default'))).toContain('svelte-rune-derived');
    expect(codes(unit(five, 'src/Legacy.svelte#default'))).toContain('svelte-reactive-statement');
    expect(five.fileRisks.filter((x) => /version-unknown/.test(x.code))).toEqual([]);
    expect(four.fileRisks.filter((x) => /version-unknown/.test(x.code))).toEqual([]);
  });

  it('a declared range (~4.2.1) decides when nothing is installed', async () => {
    const r = await analyze(fx('svelte-range'));
    expect([...sources(r)]).toEqual(['svelte4']);
    expect(rangeMajor('^4.2.0')).toBe(4);
    expect(rangeMajor('~5')).toBe(5);
    expect(rangeMajor('4.x')).toBe(4);
    expect(rangeMajor('>=4')).toBeNull();
    expect(rangeMajor('^4 || ^5')).toBeNull();
    expect(rangeMajor('latest')).toBeNull();
    expect(rangeMajor('workspace:*')).toBeNull();
  });

  it('ambiguous or absent version keeps the svelte kind and adds an info file risk', async () => {
    for (const name of ['svelte-ambiguous', 'svelte']) {
      const r = await analyze(fx(name));
      expect(sources(r)).toEqual(new Set(['svelte']));
      const note = r.fileRisks.find((x) => x.code === 'svelte-version-unknown');
      expect(note?.severity).toBe('info');
      expect(note?.file).toBe('package.json');
      expect(note?.message).toMatch(/major version could not be determined/);
    }
  });

  describe('risks', () => {
    let r: AnalyzeResult;
    beforeAll(async () => {
      r = await analyze(fx('svelte4'));
    });
    it('prop-mutated (medium), prop-default (info), reactive-statement (high)', () => {
      const id = 'src/Rating.svelte#default';
      has(r, id, 'svelte4-prop-mutated');
      expect(unit(r, id).risks.find((x) => x.code === 'svelte4-prop-mutated')?.severity).toBe('medium');
      expect(unit(r, id).risks.find((x) => x.code === 'svelte4-prop-mutated')?.message).toMatch(/resets it|reset/);
      expect(unit(r, id).risks.filter((x) => x.code === 'svelte4-prop-default').map((x) => x.line)).toEqual([4, 5]);
      expect(unit(r, id).risks.find((x) => x.code === 'svelte4-prop-default')?.severity).toBe('info');
      expect(unit(r, id).risks.find((x) => x.code === 'svelte4-prop-default')?.message).toMatch(/undefined/);
      has(r, id, 'svelte4-reactive-statement');
      expect(unit(r, id).risks.find((x) => x.code === 'svelte4-reactive-statement')?.severity).toBe('high');
    });
    it('event-dispatcher, store, context share the Svelte detectors under the svelte4- prefix', () => {
      const id = 'src/Rating.svelte#default';
      for (const c of ['svelte4-event-dispatcher', 'svelte4-store', 'svelte4-context']) has(r, id, c);
      for (const u of r.units) for (const c of codes(u)) expect(c.startsWith('svelte-'), `${u.id}: ${c}`).toBe(false);
    });
    it('bind-prop, action, transition', () => {
      const id = 'src/Bind.svelte#default';
      has(r, id, 'svelte4-bind-prop');
      expect(unit(r, id).risks.filter((x) => x.code === 'svelte4-bind-prop').length).toBe(3); // value, this, component prop
      has(r, id, 'svelte4-action');
      has(r, id, 'svelte4-transition');
      expect(unit(r, id).risks.find((x) => x.code === 'svelte4-action')?.severity).toBe('high');
      expect(unit(r, id).risks.find((x) => x.code === 'svelte4-transition')?.severity).toBe('high');
    });
    it('named-slot: named slots, slot props, let:, slot="x"', () => {
      has(r, 'src/Slots.svelte#default', 'svelte4-named-slot');
      expect(unit(r, 'src/Slots.svelte#default').risks.filter((x) => x.code === 'svelte4-named-slot')).toHaveLength(3);
      has(r, 'src/Consumer.svelte#default', 'svelte4-named-slot');
      expect(unit(r, 'src/Consumer.svelte#default').risks.filter((x) => x.code === 'svelte4-named-slot')).toHaveLength(2);
      expect(unit(r, 'src/Slots.svelte#default').readiness).toBe('hard');
    });
    it('negatives: runes do not exist, a default slot and unmutated props are quiet', () => {
      for (const c of ['svelte4-prop-mutated', 'svelte4-named-slot', 'svelte4-reactive-statement', 'svelte4-bind-prop']) lacks(r, 'src/Clean.svelte#default', c);
      expect(unit(r, 'src/Clean.svelte#default').readiness).toBe('ready');
      lacks(r, 'src/Slots.svelte#default', 'svelte4-prop-mutated');
    });
  });
});
const five_count = (r: AnalyzeResult) => r.units.length;

describe('solid2 (by installed or declared major of solid-js, or @solidjs/web)', () => {
  it('installed solid-js 2.x -> solid2; 1.x installed -> solid', async () => {
    const two = await analyze(fx('solid2'));
    expect([...sources(two)]).toEqual(['solid2']);
    const one = await analyze(fx('solid1-installed'));
    expect([...sources(one)]).toEqual(['solid']);
    expect(one.fileRisks.filter((x) => /version-unknown/.test(x.code))).toEqual([]);
    expect(two.fileRisks.filter((x) => /version-unknown/.test(x.code))).toEqual([]);
  });

  it('declared range ^1.9.0 (existing solid fixture) -> solid, without a note', async () => {
    const r = await analyze(fx('solid'));
    expect(sources(r)).toEqual(new Set(['solid']));
    expect(r.fileRisks.filter((x) => x.code === 'solid-version-unknown')).toEqual([]);
  });

  it('an @solidjs/web import is solid2 regardless of package.json', async () => {
    const r = await analyze(fx('solid2-web'));
    expect([...sources(r)]).toEqual(['solid2']);
  });

  it('ambiguous version ("latest") keeps solid and adds the info note', async () => {
    const r = await analyze(fx('solid-unknown'));
    expect(sources(r)).toEqual(new Set(['solid']));
    const note = r.fileRisks.find((x) => x.code === 'solid-version-unknown');
    expect(note?.severity).toBe('info');
    expect(note?.message).toMatch(/could not be determined/);
  });

  describe('risks', () => {
    let r: AnalyzeResult;
    beforeAll(async () => {
      r = await analyze(fx('solid2'));
    });
    it('solid2-experimental (info) on every unit', () => {
      for (const u of r.units) {
        expect(codes(u), u.id).toContain('solid2-experimental');
        expect(u.risks.find((x) => x.code === 'solid2-experimental')?.severity).toBe('info');
      }
      expect(r.units.length).toBeGreaterThanOrEqual(4);
    });
    it('solid2-batched-writes: write then read of the same signal', () => {
      has(r, 'src/Counter.tsx#Twice', 'solid2-batched-writes');
      has(r, 'src/Counter.tsx#ReadAfter', 'solid2-batched-writes');
      const x = unit(r, 'src/Counter.tsx#Twice').risks.find((k) => k.code === 'solid2-batched-writes')!;
      expect(x.severity).toBe('high');
      expect(x.line).toBe(8);
      expect(x.message).toMatch(/batches writes until flush/);
      expect(unit(r, 'src/Counter.tsx#Twice').readiness).toBe('hard');
    });
    it('solid2-batched-writes negatives: functional update, flush() between, branches, one write', () => {
      lacks(r, 'src/Counter.tsx#Fine', 'solid2-batched-writes');
      expect(unit(r, 'src/Counter.tsx#Fine').readiness).toBe('ready'); // only the info note
    });
    it('Solid 1 rules that still apply run under the solid2- prefix', () => {
      for (const c of ['solid2-props-destructure', 'solid2-store', 'solid2-on-cleanup', 'solid2-control-flow', 'solid2-directive']) has(r, 'src/Props.tsx#List', c);
      for (const u of r.units) for (const c of codes(u)) expect(c.startsWith('solid-'), `${u.id}: ${c}`).toBe(false);
    });
    it('negative: Solid 1 code does not get the batched-writes rule', async () => {
      const one = await analyze(fx('solid1-installed'));
      lacks(one, 'src/Counter.tsx#Twice', 'solid2-batched-writes');
      expect(codes(unit(one, 'src/Counter.tsx#Twice'))).not.toContain('solid2-experimental');
    });
  });
});

describe('shared', () => {
  it('readiness still follows the worst risk; source filter accepts the new kinds', async () => {
    expect(readinessOf([{ code: 'preact-class-component', severity: 'blocker', message: '', file: '', line: 1 }])).toBe('blocked');
    const r = await analyze(fx('preact'), { source: 'preact' });
    expect(r.units.length).toBeGreaterThan(0);
    const none = await analyze(fx('preact'), { source: 'react' });
    expect(none.units).toEqual([]);
  });
});

describe('real-code regressions (found by running analyze on real React code)', () => {
  it('a risk inside a non-exported helper goes to the units that use it, not to every unit of the file', async () => {
    const r = await analyze(fx('react-scoped'));
    const fwd = (id: string) => unit(r, id).risks.filter((x) => x.code === 'react-forward-ref').map((x) => x.line);
    expect(fwd('src/Scoped.tsx#UsesInner')).toEqual(expect.arrayContaining([4, 7])); // Deep (through Inner) and Inner
    expect(fwd('src/Scoped.tsx#UsesInner')).toContain(20); // the unreferenced helper still applies to all units (conservative)
    expect(fwd('src/Scoped.tsx#Plain')).toEqual([20]); // not Deep, not Inner
    expect(fwd('src/Scoped.tsx#Plain')).not.toContain(4);
    expect(fwd('src/Scoped.tsx#Plain')).not.toContain(7);
  });

  it('and-guard: a chain ending in a boolean test is quiet unless an operand looks numeric', async () => {
    const r = await analyze(fx('react-scoped'));
    const lines = unit(r, 'src/Guards.tsx#Guards').risks.filter((x) => x.code === 'react-and-guard').map((x) => x.line);
    expect(lines).not.toContain(6); // items && items.length > 0 && <ul/>
    expect(lines).toContain(7); // count && <b/>
    expect(lines).toContain(8); // a && b && <i/>: nothing proves a boolean
    expect(lines).toContain(9); // total && total > 0: total can be 0
    expect(unit(r, 'src/Guards.tsx#Guards').risks.find((x) => x.line === 7)?.severity).toBe('medium');
  });

  it('vanilla: a function that only reads the DOM is not a mount unit; one that writes it is', async () => {
    const r = await analyze(fx('vanilla-mount'));
    expect(r.units.map((u) => u.id)).toEqual(['src/dom.ts#mountBadge']);
  });
});

describe('vanilla rules in framework repos', () => {
  it('a plain helper module in a React repo gets no vanilla-* risks (it is not a vanilla component)', async () => {
    const r = await analyze(fx('react-util'));
    expect(r.units.map((u) => u.id)).toEqual(['src/View.tsx#View']);
    expect(r.fileRisks.filter((x) => x.code.startsWith('vanilla-'))).toEqual([]);
  });
  it('the same module in a repo without a UI framework keeps them (existing behavior)', async () => {
    const r = await analyze(fx('vanilla'));
    expect(r.units.length).toBeGreaterThan(0);
    for (const c of ['vanilla-global-dom', 'vanilla-global-listener', 'vanilla-module-state']) expect(r.units.some((u) => u.risks.some((x) => x.code === c)), c).toBe(true);
  });
});
