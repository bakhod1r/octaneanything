// Wrong ports the held-out corpus must refuse (case-insensitive duplicates, a widened input pattern, a missing
// mouseleave reset), the correct ports still passing, REPORT.md after `report --html`, and the gate's failing-case list.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, demoRepo } from './helpers.js';

const SEEDS = ['1', '2', '3', '7', '2026'];
function port(repo: string, unit: string, rel: string, edit?: (s: string) => string) {
  const f = path.join(repo, 'demo', unit, rel);
  const s = fs.readFileSync(f, 'utf8');
  if (edit) {
    const t = edit(s);
    expect(t).not.toBe(s);
    fs.writeFileSync(f, t);
  }
}
const fuzz = (repo: string, unit: string, seed: string) => cli(['fuzz', unit, '--seed', seed, '--fresh', '30', '--perturbed', '30'], repo);

describe.each([
  ['vue-tag-editor', 'TagEditor.tsrx', (s: string) => s.replace('tags.includes(t)', 'tags.some((x) => x.toLowerCase() === t.toLowerCase())')],
  ['preact-lock', 'Digits.tsrx', (s: string) => s.replace('/^[0-9]*$/', '/^[0-9+]*$/')],
  ['svelte4-rating', 'Rating.tsrx', (s: string) => s.replace('onMouseLeave={() => setHover(0)}', '')],
] as const)('wrong port of %s', (unit, rel, edit) => {
  it('the correct port passes and the wrong port is refused on every seed', () => {
    const good = demoRepo([unit]);
    const bad = demoRepo([unit]);
    port(bad, unit, rel, edit);
    for (const seed of SEEDS) {
      expect(fuzz(good, unit, seed).code, `correct, seed ${seed}`).toBe(0);
      expect(fuzz(bad, unit, seed).code, `wrong, seed ${seed}`).toBe(1);
    }
  }, 900_000);
});

describe('report --html also refreshes REPORT.md', () => {
  it('REPORT.md no longer says GATE PASSED after the port changed', () => {
    const repo = demoRepo(['counter']);
    const dir = path.join(repo, 'octane-port', 'counter');
    expect(cli(['gate', dir, '--seed', '1'], repo).code).toBe(0);
    cli(['report', dir], repo);
    const md = path.join(dir, 'report', 'REPORT.md');
    expect(fs.readFileSync(md, 'utf8')).toContain('GATE PASSED');
    port(repo, 'counter', fs.readdirSync(path.join(repo, 'demo', 'counter')).find((f) => f.endsWith('.tsrx'))!, (s) => s + '\n// changed after the gate\n');
    const r = cli(['report', dir, '--html'], repo);
    expect(r.code, r.out + r.err).toBe(0);
    const text = fs.readFileSync(md, 'utf8');
    expect(text).toContain('NOT A CURRENT PASS');
    expect(text).not.toContain('GATE PASSED');
    expect(fs.readFileSync(path.join(dir, 'report', 'report.html'), 'utf8')).toMatch(/STALE/);
  }, 240_000);
});

describe('gate held-out lists distinct failing cases', () => {
  it('prints at most 3 failing cases with distinct first-difference paths and the totals', () => {
    const repo = demoRepo(['ssr-react-widget']);
    const dir = path.join(repo, 'octane-port', 'ssr-react-widget');
    const uj = JSON.parse(fs.readFileSync(path.join(dir, 'unit.json'), 'utf8'));
    delete uj.acceptDivergences;
    delete uj.ssr;
    fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify(uj));
    const r = cli(['gate', dir, '--seed', '2026'], repo);
    expect(r.code).toBe(1);
    const held = r.out.slice(r.out.indexOf('held-out'));
    expect(held).toMatch(/\d+ failing case\(s\), \d+ distinct first-difference path\(s\)/);
    expect((held.match(/^\s+- fuzz-/gm) ?? []).length).toBeLessThanOrEqual(3);
  }, 240_000);
});

describe('a zero-delay re-arming timer in the port (fake clock)', () => {
  it('gate ends quickly, stops the held-out phase and says why', () => {
    const repo = demoRepo(['counter']);
    const dir = path.join(repo, 'octane-port', 'counter');
    const uj = JSON.parse(fs.readFileSync(path.join(dir, 'unit.json'), 'utf8'));
    uj.clock = 'fake';
    fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify(uj));
    expect(cli(['record', dir], repo).code).toBe(0);
    port(repo, 'counter', 'Counter.tsrx', (s) => s.replace("import { useState } from 'octane';", "import { useState, useEffect } from 'octane';").replace('  const [count, setCount] = useState(start);', "  const [count, setCount] = useState(start);\n  useEffect(() => { const loop = () => { setTimeout(loop, 0); }; loop(); }, []);"));
    const t0 = Date.now();
    const r = cli(['gate', dir, '--seed', '1'], repo);
    const secs = (Date.now() - t0) / 1000;
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/stalled \(octane-anything: settle stopped after 10000 zero-delay timer firings/);
    expect(r.out).toContain('the fuzz phase stopped there');
    expect(secs).toBeLessThan(30);
  }, 240_000);
});
