import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { map } from '../../src/commands/map.js';
import { report } from '../../src/commands/report.js';
import { input, makeUnit, tempProject } from './fixture.js';

describe('map', () => {
  it('zero units is ok and says how to create one', async () => {
    const repo = tempProject();
    const r = await map(input([repo]));
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(/octane-anything bridge/);
    expect((r.data.summary as { units: number }).units).toBe(0);
  });

  it('many units: table, summary, gate from audit, staleness', async () => {
    const repo = tempProject();
    makeUnit(repo, { name: 'fresh', record: true });
    makeUnit(repo, { name: 'gated', record: true, diff: { result: '2/2', ok: true, min: 5 }, gate: { ok: true, min: 6, seed: 42 } });
    makeUnit(repo, { name: 'failing', record: true, diff: { result: '1/2', ok: false, min: 5 }, gate: { ok: false, min: 6, seed: 3 } });
    makeUnit(repo, { name: 'stale', source: 'vue', record: 'stale', knownDiffs: [{ scenario: 'click', at: 0, path: 'focus', reason: 'r' }] });
    makeUnit(repo, { name: 'a-unit-with-a-really-long-name', scenarios: [] });
    const r = await map(input([repo]));
    expect(r.ok).toBe(true);
    const s = r.data.summary as Record<string, number>;
    // gated counts every unit with a gate result; passing only the passing ones.
    expect(s).toMatchObject({ units: 5, gated: 2, passing: 1, gatedCurrent: 1, notVerified: 0, failing: 1, unrecorded: 1 });
    const units = r.data.units as { name: string; lastGate: { seed: number; checks: unknown[] } | null; stale: string[]; knownDiffs: number; scenarios: number }[];
    expect(units.find((u) => u.name === 'gated')!.lastGate).toMatchObject({ ok: true, seed: 42 });
    expect(units.find((u) => u.name === 'gated')!.lastGate!.checks).toHaveLength(4);
    expect(units.find((u) => u.name === 'stale')!.stale.join()).toMatch(/scenarios.jsonl changed/);
    expect(units.find((u) => u.name === 'stale')!.knownDiffs).toBe(1);
    const lines = r.text.split('\n');
    const header = lines[0]!;
    const row = lines.find((l) => l.startsWith('gated '))!;
    expect(row.indexOf('pass seed 42')).toBe(header.indexOf('GATE'));
    expect(r.text).toMatch(/5 unit\(s\): 1 passing \(1 current\), 0 not verified, 1 failing, 3 without a result; 2 gated, 1 unrecorded/);
  });

  it('reports a broken unit.json without crashing', async () => {
    const repo = tempProject();
    makeUnit(repo, { name: 'ok' });
    fs.mkdirSync(path.join(repo, 'octane-port', 'bad'));
    fs.writeFileSync(path.join(repo, 'octane-port', 'bad', 'unit.json'), '{');
    const r = await map(input([repo]));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/broken: .*bad/);
  });
});

describe('report', () => {
  const write = async (spec: Parameters<typeof makeUnit>[1]) => {
    const repo = tempProject({ octane: '0.35.0', react: '19.3.1', 'react-dom': '19.3.1' });
    const dir = makeUnit(repo, spec);
    const r = await report(input([dir]));
    const md = fs.readFileSync(r.data.path as string, 'utf8');
    expect(r.data.path).toBe(path.join(dir, 'report', 'REPORT.md'));
    return { r, md };
  };

  it('passing unit: says passed, lists checks, held-out counts, versions, limits', async () => {
    const { r, md } = await write({ name: 'p', record: true, diff: { result: '2/2', ok: true, min: 5 }, gate: { ok: true, min: 6, seed: 9 }, knownDiffs: [{ scenario: 'click', at: 0, path: 'focus', reason: 'focus ring differs by design' }] });
    expect(r.data.verdict).toBe('passed');
    expect(md.split('\n')[2]).toMatch(/GATE PASSED/);
    expect(md).toMatch(/react: 19\.3\.1/);
    expect(md).toMatch(/Observations recorded: 4/);
    expect(md).toMatch(/\| held-out \| pass \|/);
    expect(md).toMatch(/Seed 9: 50\/50 fresh and 48\/48 perturbed/);
    expect(md).toMatch(/focus ring differs by design/);
    expect(md).toMatch(/ReactCompat .* fallback imports: 0/);
    expect(md).toMatch(/## What this does not show/);
    expect(md).toMatch(/jsdom/);
    expect(md).not.toMatch(/NOT GATED|GATE FAILED|NOT A CURRENT PASS/);
  });

  it('failing unit: banner at top says failed', async () => {
    const { r, md } = await write({ name: 'f', record: true, diff: { result: '1/2', ok: false, min: 5 }, gate: { ok: false, min: 6 } });
    expect(r.data.verdict).toBe('failed');
    expect(md.split('\n')[2]).toMatch(/GATE FAILED/);
    expect(md).not.toMatch(/GATE PASSED/);
    expect(md).toMatch(/\| scenarios \| fail \| 1\/2 match \|/);
  });

  it('ungated unit: banner at top says not gated', async () => {
    const { r, md } = await write({ name: 'u', record: true, diff: { result: '2/2', ok: true, min: 5 } });
    expect(r.data.verdict).toBe('ungated');
    expect(md.split('\n')[2]).toMatch(/NOT GATED/);
    expect(md).not.toMatch(/GATE PASSED/);
  });

  it('passing gate older than inputs is not a current pass', async () => {
    const { r, md } = await write({ name: 'o', record: true, diff: { result: '2/2', ok: true, min: 5 }, gate: { ok: true, min: 6 }, inputsMin: 30 });
    expect(r.data.verdict).toBe('passed-outdated');
    expect(md.split('\n')[2]).toMatch(/NOT A CURRENT PASS/);
    expect(md).toMatch(/## Staleness warnings/);
  });

  it('reads the ReactCompat count from the imports check', async () => {
    const { r } = await write({ name: 'c', record: true, gate: { ok: true, min: 6, checks: [{ name: 'imports', status: 'pass', reason: 'no source-framework imports; 2 ReactCompat fallback import(s) accepted by --allow-compat' }] } });
    expect(r.data.reactCompatFallbacks).toBe(2);
  });
});
