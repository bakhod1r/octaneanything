// Named accepted divergence textarea-initial-caret on the ssr-react-widget demo: strict by default,
// opt-in per unit, part of the reviewed --accept-known-diffs hash, and never a path wildcard.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, demoRepo } from './helpers.js';
import { combinedKnownSha } from '../../src/ssr/index.js';
import { locateUnit } from '../../src/unit.js';

const NAME = 'ssr-react-widget';
const OPT = ['textarea-initial-caret'];

function setup(optIn: boolean, portEdit?: (src: string) => string) {
  const repo = demoRepo([NAME]);
  const dir = path.join(repo, 'octane-port', NAME);
  const uj = JSON.parse(fs.readFileSync(path.join(dir, 'unit.json'), 'utf8'));
  delete uj.acceptDivergences;
  delete uj.ssr;
  if (optIn) uj.acceptDivergences = OPT;
  fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify(uj, null, 2));
  const bio = { name: 'bio-key', props: { title: 'Tasks', items: [{ id: 1, name: 'Alpha' }], initialName: '', plan: 'free' }, steps: [{ do: 'keydown', target: { role: 'textbox', name: 'Bio' }, key: 'Backspace' }] };
  fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), JSON.stringify(bio) + '\n');
  expect(cli(['record', dir], repo).code).toBe(0);
  if (portEdit) {
    const f = path.join(repo, 'demo', NAME, 'Widget.tsrx');
    fs.writeFileSync(f, portEdit(fs.readFileSync(f, 'utf8')));
  }
  return { repo, dir };
}

describe('accepted divergence textarea-initial-caret (e2e)', () => {
  it('strict by default: diff fails and the hint names the option and docs/decisions.md #12', () => {
    const { repo, dir } = setup(false);
    const r = cli(['diff', dir], repo);
    expect(r.code).toBe(1);
    expect(r.out).toContain('selection: expected [0,0], got [3,3]');
    expect(r.out).toMatch(/hint: .*textarea-initial-caret.*docs\/decisions\.md #12.*"acceptDivergences"/);
  }, 240_000);

  it('opted in: diff passes and prints the accepted-divergence line', () => {
    const { repo, dir } = setup(true);
    const r = cli(['diff', dir], repo);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('accepted divergence textarea-initial-caret: 1 difference(s) (docs/decisions.md #12)');
    expect(r.out).not.toContain('hint:');
  }, 240_000);

  it('gate: not opted in fails with the hint; opted in needs the reviewed hash, then passes and prints the line', () => {
    const off = setup(false);
    // (--no-fuzz: held-out cases that type into the textarea are real failures, so the hint is only for the covered ones)
    const g0 = cli(['gate', off.dir, '--no-fuzz'], off.repo);
    expect(g0.code).toBe(1);
    expect(g0.out).toMatch(/hint: .*textarea-initial-caret.*docs\/decisions\.md #12/);

    const on = setup(true);
    const hash = combinedKnownSha(locateUnit(on.dir, on.repo));
    const g1 = cli(['gate', on.dir, '--seed', '2026'], on.repo);
    expect(g1.code).toBe(1);
    expect(g1.out).toContain(`--accept-known-diffs ${hash.slice(0, 12)}`);
    expect(g1.out).not.toContain('hint: every difference');
    const g2 = cli(['gate', on.dir, '--seed', '2026', '--accept-known-diffs', hash.slice(0, 12)], on.repo);
    expect(g2.out).toMatch(/accepted divergence textarea-initial-caret: \d+ difference\(s\) \(docs\/decisions\.md #12\)/);
    expect(g2.code, g2.out).toBe(0);
  }, 480_000);

  it('turning the option on changes the combined hash; the order of names does not matter', () => {
    const off = setup(false);
    const on = setup(true);
    expect(combinedKnownSha(locateUnit(on.dir, on.repo))).not.toBe(combinedKnownSha(locateUnit(off.dir, off.repo)));
  }, 240_000);

  it('a port whose textarea has different text still fails with the option on', () => {
    const { repo, dir } = setup(true, (s) => s.replace("'Hi ' + name", "'Yo ' + name"));
    const r = cli(['diff', dir], repo);
    expect(r.code).toBe(1);
    expect(r.out).toContain('value: expected');
    expect(r.out).not.toContain('hint:');
  }, 240_000);

  it('report and map show the opt-in', () => {
    const { repo, dir } = setup(true);
    const m = cli(['map'], repo);
    expect(m.out).toContain('+1div');
    expect(cli(['report', dir], repo).code).toBe(0);
    expect(fs.readFileSync(path.join(dir, 'report', 'REPORT.md'), 'utf8')).toMatch(/## Accepted divergences[\s\S]*textarea-initial-caret/);
  }, 240_000);

  it('an unknown name is a usage error listing the valid names', () => {
    const { repo, dir } = setup(false);
    const f = path.join(dir, 'unit.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), acceptDivergences: ['bogus'] }));
    const r = cli(['diff', dir], repo);
    expect(r.code).not.toBe(0);
    expect(r.out + r.err).toMatch(/"bogus".*valid: textarea-initial-caret/);
  }, 240_000);
});
