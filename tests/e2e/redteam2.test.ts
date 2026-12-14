// Regression tests for red-team round 2 (fixtures in tests/fixtures/rt2; the
// fuzz/whitespace/outside/keyboard weaknesses are also planted in selftest's
// "round2" fixture).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, ROOT } from './helpers.js';

function repo(units: { name: string; source: string; original: string; exp: string; port: string; scenarios: object[]; extra?: object }[]): string {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-rt2-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(r, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(r, 'package.json'), '{"type":"module","private":true}');
  fs.cpSync(path.join(ROOT, 'tests', 'fixtures', 'rt2'), path.join(r, 'src'), { recursive: true });
  for (const u of units) {
    const dir = path.join(r, 'octane-port', u.name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name: u.name, source: u.source, original: { file: `src/${u.original}`, export: u.exp }, port: { file: `src/${u.port}`, export: u.exp }, ...(u.extra ?? {}) }));
    fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), u.scenarios.map((s) => JSON.stringify(s)).join('\n') + '\n');
  }
  return r;
}
const unit = (r: string, n: string) => path.join(r, 'octane-port', n);
const CLICK = [{ name: 'm', props: {}, steps: [{ do: 'click', target: { role: 'button' } }] }];

describe('red-team round 2', () => {
  const ng = (name: string, port: string, extra?: object) => ({ name, source: 'angular', original: 'toggle.component.ts', exp: 'Toggle', port, scenarios: CLICK, extra });
  const r = repo([
    ng('host-children', 'ToggleChildren.tsrx'),
    ng('host-keep', 'ToggleKeep.tsrx', { host: 'keep' }),
    ng('host-keep-wrong', 'ToggleKeepWrong.tsrx', { host: 'keep' }),
    { name: 'res-vue', source: 'react', original: 'Plain.tsx', exp: 'Plain', port: 'PlainVue.tsrx', scenarios: [{ name: 'm', props: {} }] },
    { name: 'res-scoped', source: 'react', original: 'Plain.tsx', exp: 'Plain', port: 'PlainScoped.tsrx', scenarios: [{ name: 'm', props: {} }] },
    { name: 'env', source: 'react', original: 'Env.tsx', exp: 'E', port: 'Env.tsrx', scenarios: CLICK },
    { name: 'bad-ignore', source: 'react', original: 'Plain.tsx', exp: 'Plain', port: 'PlainScoped.tsrx', scenarios: [{ name: 'm', props: {} }], extra: { ignore: ['dom', 'errors', 'focus'] } },
  ]);

  it('7a. children mode: attributes an Angular original sets imperatively on its host are compared', () => {
    expect(cli(['record', unit(r, 'host-children')]).code).toBe(0);
    const d = cli(['diff', unit(r, 'host-children')]);
    expect(d.code).toBe(1);
    expect(d.out).toContain('(host element attributes)');
    expect(d.out).toContain('aria-expanded');
  });
  it('7b. keep mode: host and the port root compare with the tag mapped (correct port passes, wrong refused)', () => {
    expect(cli(['record', unit(r, 'host-keep')]).code).toBe(0);
    const ok = cli(['diff', unit(r, 'host-keep')]);
    expect(ok.code, ok.out).toBe(0);
    expect(cli(['record', unit(r, 'host-keep-wrong')]).code).toBe(0);
    const bad = cli(['diff', unit(r, 'host-keep-wrong')]);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain('(root).open: attribute class');
  });
  it('residue: another framework\'s marker emitted by a port is compared; Octane\'s scoped-style class shape (tsrx-<8 hex>) is not', () => {
    expect(cli(['record', unit(r, 'res-vue')]).code).toBe(0);
    const v = cli(['diff', unit(r, 'res-vue')]);
    expect(v.code).toBe(1);
    expect(v.out).toContain('data-v-1a2b3c4d');
    expect(cli(['record', unit(r, 'res-scoped')]).code).toBe(0);
    const s = cli(['diff', unit(r, 'res-scoped')]);
    expect(s.code, s.out).toBe(0);
  });
  it('9. unknown channels in "ignore" are refused with the valid list', () => {
    const x = cli(['diff', unit(r, 'bad-ignore')]);
    expect(x.code).not.toBe(0);
    expect(x.out + x.err).toMatch(/"dom", "errors", which cannot be ignored \(valid: focus, console, title\)/);
  });
  it('9b. "at" given as a string in known-diffs gets a precise message', () => {
    fs.writeFileSync(path.join(unit(r, 'res-vue'), 'known-diffs.jsonl'), JSON.stringify({ scenario: 'm', at: '0', path: 'p', reason: 'x' }) + '\n');
    const g = cli(['gate', unit(r, 'res-vue'), '--no-fuzz']);
    expect(g.out).toContain('write 0 without quotes');
  });
  it('10/12. a port that inspects its environment is flagged by gate (warning, not prevented)', () => {
    expect(cli(['record', unit(r, 'env')]).code).toBe(0);
    const g = cli(['gate', unit(r, 'env'), '--seed', '7', '--json']);
    const env = (g.json().checks as { name: string; status: string; reason: string }[]).find((c) => c.name === 'environment');
    expect(env?.status).toBe('warn');
    expect(env?.reason).toContain('navigator.userAgent');
  });
});
