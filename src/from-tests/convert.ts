// Captured tests -> candidate scenarios (before verification), with every refusal explained.
import path from 'node:path';
import type { Step } from '../types.js';
import { mapAction } from './map.js';
import { Compositions, type Composition } from './compose.js';
import { mockedInGraph, type ProjectScan } from './scan.js';
import type { Candidate, CapturedRender, CapturedTest, Check, RenderOutcome, UnitRef } from './types.js';

export const NAME_PREFIX = 't: ';

/** `t: <file> > <test name>` (+ ` #n` when a test renders several times). */
export function scenarioName(relFile: string, testName: string, renderIndex: number, renderCount: number): string {
  const clean = `${relFile} > ${testName}`.replace(/\s+/g, ' ').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 160);
  return `${NAME_PREFIX}${clean}${renderCount > 1 ? ` #${renderIndex + 1}` : ''}`;
}

export interface ConvertOptions {
  repo: string;
  scan: ProjectScan;
  /** "refuse": any approximation refuses the test. */
  approx: 'allow' | 'refuse';
  compositions: boolean;
  /** `file|test` of tests that failed under capture. */
  failed: Set<string>;
  /** Keep only these unit keys (file#export), when set. Compositions are kept by their generated key. */
  unitFilter?: Set<string>;
}

export interface UnitCandidates {
  key: string;
  unit: UnitRef;
  source: 'react' | 'vue';
  candidates: Candidate[];
  byKey: Map<string, Candidate>;
}

export interface Converted {
  outcomes: RenderOutcome[];
  units: Map<string, UnitCandidates>;
  compositions: Composition[];
  testsSeen: number;
}

const RAW = /^(fireEvent|trigger|setValue)/;

export function convert(captures: CapturedTest[], o: ConvertOptions): Converted {
  const comps = new Compositions();
  const units = new Map<string, UnitCandidates>();
  const outcomes: RenderOutcome[] = [];
  for (const c of captures) {
    const relFile = path.relative(o.repo, c.file).split(path.sep).join('/');
    const testLabel = `${relFile} > ${c.test}`;
    c.renders.forEach((r, ri) => {
      const out: RenderOutcome = { test: testLabel, render: ri, root: r.root.name, status: 'refused', reasons: [], approx: [] };
      outcomes.push(out);
      let unit: UnitRef | null = r.unit;
      let props: Record<string, unknown> = r.props ?? {};
      if (o.failed.has(`${c.file}|${c.test}`)) out.reasons.push('the test fails under capture (nothing trustworthy to convert)');
      if (r.wrapper || r.root.kind !== 'component') {
        if (!o.compositions) out.reasons.push(`composition (${r.wrapper ? 'wrapper option' : `${r.root.kind} root ${r.root.name}`}); --no-compositions`);
        else {
          const cr = comps.compose(r, testLabel);
          if (!cr.ok) out.reasons.push(`composition: ${cr.problems.join('; ')}`);
          else {
            unit = cr.composition.unit;
            out.composition = cr.composition.unit.file;
            props = r.wrapper ? { inner: props } : {};
            for (const s of cr.composition.spyProps) props[s.prop] = { $spy: s.spy };
            if (r.wrapper) out.approx.push('wrapper: scenario props nest under "inner" for the generated composition');
          }
        }
      }
      if (!unit && !out.reasons.some((x) => x.startsWith('composition'))) out.reasons.push(`no unit: ${r.issues.find((i) => i.startsWith('component')) ?? `${r.root.kind} root ${r.root.name}`}`);
      for (const i of r.issues) {
        if (i.startsWith('approx')) out.approx.push(i);
        else if (!i.startsWith('component')) out.reasons.push(i);
      }
      for (const e of r.env) {
        if (e === 'fake-timers') out.approx.push('fake timers were active: clock advances replayed as real waits');
        else out.reasons.push(`environment: ${e.replace('stubbed-global:', '')} replaced by the test (the runner uses the real one)`);
      }
      if (unit) {
        const used = out.composition ? [r.unit, r.wrapper?.unit, ...collectUnits(r.wrapperTree), ...collectUnits(r.tree)] : [unit];
        for (const u of used) {
          if (!u) continue;
          for (const m of mockedInGraph(o.scan, path.join(o.repo, u.file), c.file)) out.reasons.push(`environment: module "${m}" is mocked by the test and ${out.composition ? 'a composed' : 'the'} component imports it`);
        }
      }
      for (const u of c.unrouted) out.reasons.push(`unrouted action: ${u}`);
      const steps: Step[] = [];
      const checks: Check[] = [{ at: 'mount', dom: r.mount.dom, state: r.mount.state, spy: r.mount.spy, rawEvents: false }];
      let raw = false;
      for (const a of r.actions) {
        const m = mapAction(a);
        if (!m.ok) {
          out.reasons.push(`unconvertible: ${m.reason}`);
          continue;
        }
        steps.push(...m.steps);
        out.approx.push(...m.approx);
        if (RAW.test(a.api)) raw = true;
        if (a.target?.how === 'css-fragile') out.approx.push(`fragile css target for ${a.target.from}`);
        checks.push({ at: steps.length - 1, dom: a.dom, state: a.state, spy: a.spy, rawEvents: raw });
      }
      if (o.approx === 'refuse' && out.approx.length) out.reasons.push(`approximation not allowed (--approx refuse): ${[...new Set(out.approx)][0]}`);
      out.reasons = [...new Set(out.reasons)];
      if (out.reasons.length || !unit) return;
      const key = `${unit.file}#${unit.export}`;
      if (o.unitFilter && !o.unitFilter.has(key)) {
        out.status = 'refused';
        out.reasons.push('other unit (not selected)');
        out.unit = key;
        return;
      }
      const u = units.get(key) ?? { key, unit, source: r.vue ? 'vue' : 'react', candidates: [], byKey: new Map() } as UnitCandidates;
      units.set(key, u);
      out.unit = key;
      const sig = JSON.stringify({ props, steps });
      const prev = u.byKey.get(sig);
      if (prev) {
        prev.also.push(testLabel);
        out.status = 'duplicate';
        out.duplicateOf = prev.scenario.name;
        return;
      }
      let name = scenarioName(relFile, c.test, ri, c.renders.length);
      for (let n = 2; u.candidates.some((x) => x.scenario.name === name); n++) name = `${scenarioName(relFile, c.test, ri, c.renders.length)} (${n})`;
      const note = `from ${testLabel}${out.approx.length ? `; approx: ${[...new Set(out.approx)].join(' | ')}` : ''}`;
      const cand: Candidate = { scenario: { name, props, steps, note }, checks, also: [], source: u.source, testLabel };
      u.candidates.push(cand);
      u.byKey.set(sig, cand);
      out.status = 'emitted';
      out.scenario = name;
    });
  }
  // Names of duplicates are final only now: note which other tests produced the same scenario.
  for (const u of units.values()) for (const c of u.candidates) if (c.also.length) c.scenario.note += `; same as ${c.also.join(', ')}`;
  return { outcomes, units, compositions: comps.list, testsSeen: captures.length };
}

function collectUnits(t: CapturedRender['tree']): (UnitRef | null | undefined)[] {
  if (!t) return [];
  return [t.unit, ...collectUnits(t.children), ...(t.list ?? []).flatMap((x) => collectUnits(x))];
}
