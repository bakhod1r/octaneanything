// Round 4 (red team): callback-only props, useId, equality boundaries, dropped rest props.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, ROOT } from './helpers.js';

const FX = path.join(ROOT, 'tests', 'fixtures', 'round4');

export interface R4Unit { name: string; scen: string; exp: string; orig: string; port: string }

/** A scratch repo with the round4 lab sources and the given units (scenarios copied from the fixtures, recorded). */
export function r4Repo(units: R4Unit[]): string {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-r4-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module","private":true}');
  fs.cpSync(path.join(FX, 'lab'), path.join(repo, 'lab'), { recursive: true });
  for (const u of units) {
    const dir = path.join(repo, 'octane-port', u.name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name: u.name, source: 'react', original: { file: u.orig, export: u.exp }, port: { file: u.port, export: u.exp } }, null, 2));
    fs.copyFileSync(path.join(FX, 'scenarios', `${u.scen}.jsonl`), path.join(dir, 'scenarios.jsonl'));
    expect(cli(['record', dir]).code).toBe(0);
  }
  return repo;
}

export function heldOut(repo: string, unit: string, seed: number): { status: string; reason: string } {
  const j = cli(['gate', path.join(repo, 'octane-port', unit), '--seed', String(seed), '--json']).json() as { checks: { name: string; status: string; reason: string }[] };
  const c = j.checks.find((x) => x.name === 'held-out')!;
  return { status: c.status, reason: c.reason };
}

export const SEEDS = [1, 2, 3, 7, 2026];

describe('item 2: callback-only props', () => {
  it('a component whose only props are spies can pass, and says nothing was perturbable; a leaking port still fails', () => {
    const repo = r4Repo([
      { name: 'ticker', scen: 'ticker', exp: 'Ticker', orig: 'lab/ticker/Ticker.tsx', port: 'lab/ticker/Ticker.tsrx' },
      { name: 'ticker-w1', scen: 'ticker', exp: 'Ticker', orig: 'lab/ticker/Ticker.tsx', port: 'lab/ticker/Ticker.w1.tsrx' },
    ]);
    const g = cli(['gate', path.join(repo, 'octane-port', 'ticker'), '--seed', '2026', '--json']).json() as { outcome: string; checks: { name: string; status: string; reason: string }[] };
    expect(g.outcome).toBe('pass');
    const h = g.checks.find((c) => c.name === 'held-out')!;
    expect(h.status).toBe('pass');
    expect(h.reason).toMatch(/nothing to perturb/);
    expect(heldOut(repo, 'ticker-w1', 2026).status).toBe('fail');
  });
});

describe('item 3: useId', () => {
  const unit = (name: string, port: string): R4Unit => ({ name, scen: 'use-id-g', exp: 'UseIdG', orig: 'lab/ff/UseIdG.tsx', port: `lab/ff/${port}.tsrx` });
  it('generated ids compare by reference structure; broken associations and changed author ids still fail', () => {
    const repo = r4Repo([unit('ok', 'UseIdG'), unit('for-broken', 'UseIdG.w1'), unit('author-id', 'UseIdG.w2'), unit('describedby-wrong', 'UseIdG.w3')]);
    const ok = cli(['gate', path.join(repo, 'octane-port', 'ok'), '--seed', '2026', '--json']).json() as { outcome: string };
    expect(ok.outcome).toBe('pass');
    const rec = fs.readFileSync(path.join(repo, 'octane-port', 'ok', 'recording.jsonl'), 'utf8');
    expect(rec).not.toMatch(/_r_|:r\d/);
    expect(rec).toContain('static-lab');
    for (const bad of ['for-broken', 'author-id', 'describedby-wrong']) {
      const d = cli(['diff', path.join(repo, 'octane-port', bad)]);
      expect(d.code, bad).not.toBe(0);
    }
  });
});

describe('item 4: equality boundaries', () => {
  it('count > max vs count >= max, and a special case at max 7, are refused on every seed; the correct ports pass', () => {
    const repo = r4Repo([
      { name: 'badge', scen: 'badge', exp: 'Badge', orig: 'lab/badge/Badge.tsx', port: 'lab/badge/Badge.tsrx' },
      { name: 'badge-w2', scen: 'badge', exp: 'Badge', orig: 'lab/badge/Badge.tsx', port: 'lab/badge/Badge.w2.tsrx' },
      { name: 'stepper', scen: 'stepper', exp: 'Stepper', orig: 'lab/stepper/Stepper.tsx', port: 'lab/stepper/Stepper.tsrx' },
      { name: 'stepper-w3', scen: 'stepper', exp: 'Stepper', orig: 'lab/stepper/Stepper.tsx', port: 'lab/stepper/Stepper.w3.tsrx' },
    ]);
    for (const seed of SEEDS) {
      expect(heldOut(repo, 'badge-w2', seed).status, `badge-w2 seed ${seed}`).toBe('fail');
      expect(heldOut(repo, 'stepper-w3', seed).status, `stepper-w3 seed ${seed}`).toBe('fail');
    }
    for (const u of ['badge', 'stepper']) expect(heldOut(repo, u, 2026).status, u).toBe('pass');
  }, 240_000);
});

describe('item 5: dropped {...rest}', () => {
  it('a port that drops the spread is refused on every seed; the correct port passes; quality warns that no scenario passes a rest prop', () => {
    const repo = r4Repo([
      { name: 'btn', scen: 'btn', exp: 'Btn', orig: 'lab/v/Btn.tsx', port: 'lab/v/Btn.tsrx' },
      { name: 'btn-w1', scen: 'btn', exp: 'Btn', orig: 'lab/v/Btn.tsx', port: 'lab/v/Btn.w1.tsrx' },
    ]);
    for (const seed of SEEDS) expect(heldOut(repo, 'btn-w1', seed).status, `btn-w1 seed ${seed}`).toBe('fail');
    const g = cli(['gate', path.join(repo, 'octane-port', 'btn'), '--seed', '2026', '--json']).json() as { outcome: string; checks: { name: string; status: string; reason: string }[] };
    expect(g.outcome).toBe('pass');
    expect(g.checks.find((c) => c.name === 'held-out')!.status).toBe('pass');
    const q = g.checks.find((c) => c.name === 'quality')!;
    expect(q.status).toBe('warn');
    expect(q.reason).toMatch(/accepts rest props/);
  }, 240_000);
});
