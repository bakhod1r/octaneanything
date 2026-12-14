// Regression tests for the core8 fixes: bounded hangs, children, ids in url(#..), typed-text and list fuzz.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, demoRepo, rtRepo, ROOT } from './helpers.js';

const unit = (repo: string, n: string) => path.join(repo, 'octane-port', `rt-${n}`);
const click = (name?: string) => ({ do: 'click', target: name ? { role: 'button', name } : { role: 'button' } });

describe('a synchronous infinite loop is bounded', () => {
  const repo = rtRepo([{ name: 'hang', exp: 'Pg', scenarios: [{ name: 'm', props: { total: 30, pageSize: 10 }, steps: [click('2')] }] }]);
  const uj = path.join(unit(repo, 'hang'), 'unit.json');
  fs.writeFileSync(uj, JSON.stringify({ ...JSON.parse(fs.readFileSync(uj, 'utf8')), timeoutMs: 400 }));
  it('gate ends in bounded time and names the case and props', () => {
    expect(cli(['record', unit(repo, 'hang')]).code).toBe(0);
    const t0 = Date.now();
    const r = cli(['gate', unit(repo, 'hang'), '--seed', '3', '--json']);
    const secs = (Date.now() - t0) / 1000;
    const j = r.json() as { outcome: string; checks: { name: string; status: string; reason: string }[] };
    expect(r.code).toBe(1);
    expect(j.outcome).toBe('fail');
    const h = j.checks.find((c) => c.name === 'held-out')!;
    expect(h.status).toBe('fail');
    expect(h.reason).toMatch(/timed out \(possible infinite loop\) in case fuzz-3-\w+-\d+ with props \{.*"pageSize":0/);
    expect(secs).toBeLessThan(60);
  }, 120_000);
});

/** Adds a unit whose port file is not demo/rt/<name>.tsrx. */
function addUnit(repo: string, name: string, orig: string, port: string, exp: string, scenarios: object[]): string {
  const dir = path.join(repo, 'octane-port', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name, source: 'react', original: { file: `demo/rt/${orig}`, export: exp }, port: { file: `demo/rt/${port}`, export: exp } }));
  fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), scenarios.map((x) => JSON.stringify(x)).join('\n') + '\n');
  return dir;
}
const gateOf = (dir: string, seed: number) => {
  const r = cli(['gate', dir, '--seed', String(seed), '--json']);
  const j = r.json() as { outcome: string; checks: { name: string; status: string; reason: string }[] };
  return { code: r.code, outcome: j.outcome, check: (n: string) => j.checks.find((c) => c.name === n)! };
};
const SEEDS = [1, 2, 3, 7, 2026];

describe('children', () => {
  const repo = rtRepo([]);
  const sc = [{ name: 'mount', props: {} }, { name: 'click', props: { tone: 'b', className: 'x' }, steps: [click()] }];
  const bad = addUnit(repo, 'rchild-bad', 'rchild.tsx', 'rchild.tsrx', 'R', sc);
  const ok = addUnit(repo, 'rchild-ok', 'rchild.tsx', 'rchild_ok.tsrx', 'R', sc);
  it('a port that ignores children is refused on every seed; the correct port passes and the quality check warns', () => {
    expect(cli(['record', bad]).code).toBe(0);
    expect(cli(['record', ok]).code).toBe(0);
    for (const seed of SEEDS) {
      const g = gateOf(bad, seed);
      expect(g.outcome, `seed ${seed}`).toBe('fail');
      expect(g.check('held-out').status, `seed ${seed}`).toBe('fail');
    }
    for (const seed of SEEDS) expect(gateOf(ok, seed).check('held-out').status, `seed ${seed}`).toBe('pass');
    expect(gateOf(ok, 1).check('quality').reason).toMatch(/reads `children` but no recorded scenario sets it/);
  }, 600_000);
});

describe('ids inside url(#id)', () => {
  const repo = rtRepo([]);
  const sc = [{ name: 'mount', props: { name: 'n' }, steps: [click()] }];
  const ok = addUnit(repo, 'idurl-ok', 'idurl.tsx', 'idurl.tsrx', 'I', sc);
  const bad = addUnit(repo, 'idurl-bad', 'idurl.tsx', 'idurl_wrong.tsrx', 'I', sc);
  it('a port with the same references passes; a wrong reference is a difference', () => {
    expect(cli(['record', ok]).code).toBe(0);
    expect(cli(['record', bad]).code).toBe(0);
    expect(cli(['diff', ok]).code).toBe(0);
    const d = cli(['diff', bad]);
    expect(d.code).toBe(1);
    expect(d.out).toMatch(/clip-path/);
  }, 120_000);
});

const WIZ = [{"name": "flow", "props": {"onFinish": {"$spy": "f"}}, "steps": [{"do": "click", "target": {"role": "button", "name": "Next"}}, {"do": "type", "target": {"label": "Name"}, "text": " Zed "}, {"do": "click", "target": {"role": "button", "name": "Next"}}, {"do": "select", "target": {"label": "Plan freepro"}, "option": "pro"}, {"do": "click", "target": {"role": "button", "name": "Next"}}, {"do": "click", "target": {"role": "button", "name": "Back"}}, {"do": "click", "target": {"role": "button", "name": "Next"}}, {"do": "click", "target": {"role": "button", "name": "Finish"}}]}];
const FORM = [{"name": "mount", "props": {}}, {"name": "bad", "props": {"minName": 3, "onSubmit": {"$spy": "sub"}}, "steps": [{"do": "type", "target": {"label": "Name"}, "text": "Al"}, {"do": "click", "target": {"role": "button", "name": "Save"}}]}, {"name": "good", "props": {"minName": 3, "onSubmit": {"$spy": "sub"}}, "steps": [{"do": "type", "target": {"label": "Name"}, "text": " Ada "}, {"do": "type", "target": {"label": "Email"}, "text": "a@b.c"}, {"do": "type", "target": {"label": "Age"}, "text": "30"}, {"do": "click", "target": {"role": "button", "name": "Save"}}]}];

describe('typed edge values', () => {
  const repo = rtRepo([]);
  const wizBad = addUnit(repo, 'twiz-bad', 'twiz.tsx', 'twiz.tsrx', 'Wiz', WIZ);
  const wizOk = addUnit(repo, 'twiz-ok', 'twiz.tsx', 'twiz_ok.tsrx', 'Wiz', WIZ);
  const formBad = addUnit(repo, 'tform-bad', 'tform.tsx', 'tform.tsrx', 'Form', FORM);
  const formOk = addUnit(repo, 'tform-ok', 'tform.tsx', 'tform_ok.tsrx', 'Form', FORM);
  it.each([['wizard: name.trim() ported as name === ""', wizBad, wizOk], ['form: a > 120 ported as a >= 120', formBad, formOk]])('%s is refused on every seed, the correct port passes', (_n, bad, ok) => {
    for (const d of [bad, ok]) expect(cli(['record', d]).code).toBe(0);
    for (const seed of SEEDS) {
      expect(gateOf(bad, seed).check('held-out').status, `bad, seed ${seed}`).toBe('fail');
      expect(gateOf(ok, seed).check('held-out').status, `ok, seed ${seed}`).toBe('pass');
    }
  }, 900_000);
});

describe('list id reuse (Preact todo)', () => {
  const repo = demoRepo(['preact-todo']);
  const mk = (name: string, portFixture: string) => {
    fs.copyFileSync(path.join(ROOT, 'tests', 'fixtures', 'rt', portFixture), path.join(repo, 'demo', 'preact-todo', `${name}.tsrx`));
    const dir = path.join(repo, 'octane-port', name);
    fs.mkdirSync(dir, { recursive: true });
    const cfg = JSON.parse(fs.readFileSync(path.join(repo, 'octane-port', 'preact-todo', 'unit.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ ...cfg, name, port: { file: `demo/preact-todo/${name}.tsrx`, export: cfg.port.export } }));
    fs.copyFileSync(path.join(repo, 'octane-port', 'preact-todo', 'scenarios.jsonl'), path.join(dir, 'scenarios.jsonl'));
    return dir;
  };
  const bad = mk('todo-idreuse', 'ptodo_idreuse.tsrx');
  const ok = mk('todo-ok', 'ptodo_ok.tsrx');
  it('a port that reuses an item id is refused on every seed; the correct port passes', () => {
    for (const d of [bad, ok]) expect(cli(['record', d]).code).toBe(0);
    for (const seed of SEEDS) {
      expect(gateOf(bad, seed).check('held-out').status, `bad, seed ${seed}`).toBe('fail');
      expect(gateOf(ok, seed).check('held-out').status, `ok, seed ${seed}`).toBe('pass');
    }
  }, 900_000);
});
