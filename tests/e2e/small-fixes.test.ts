// Small CLI fixes: bridge --force keeps scenarios.jsonl, confidence says to run diff, report --html wording,
// analyze groups export aliases of one declaration.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { VERDICT_TEXT } from '../../src/commands/report-html.js';
import { cli, ROOT } from './helpers.js';

function repo(): string {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-small-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(r, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(r, 'package.json'), '{"type":"module","private":true}');
  fs.cpSync(path.join(ROOT, 'tests/fixtures/styles'), path.join(r, 'demo'), { recursive: true });
  return r;
}

describe('bridge --force and scenarios.jsonl', () => {
  const r = repo();
  const dir = path.join(r, 'octane-port', 'box');
  const scen = path.join(dir, 'scenarios.jsonl');
  it('--force keeps a hand-written scenarios.jsonl and writes scenarios.suggested.jsonl; --reset-scenarios overwrites', () => {
    const b = cli(['bridge', r, 'demo/Box.tsx#Box', '--name', 'box', '--port', 'demo/Box.tsrx']);
    expect(b.code, b.out + b.err).toBe(0);
    const mine = JSON.stringify({ name: 'mine', props: {}, steps: [] }) + '\n';
    fs.writeFileSync(scen, mine);
    const f = cli(['bridge', r, 'demo/Box.tsx#Box', '--name', 'box', '--port', 'demo/Box.tsrx', '--force']);
    expect(f.code, f.out + f.err).toBe(0);
    expect(fs.readFileSync(scen, 'utf8')).toBe(mine);
    expect(fs.existsSync(path.join(dir, 'scenarios.suggested.jsonl'))).toBe(true);
    expect(f.out).toContain('scenarios.suggested.jsonl');
    const x = cli(['bridge', r, 'demo/Box.tsx#Box', '--name', 'box', '--port', 'demo/Box.tsrx', '--force', '--reset-scenarios']);
    expect(x.code, x.out + x.err).toBe(0);
    expect(fs.readFileSync(scen, 'utf8')).not.toBe(mine);
  });
  it('--reset-scenarios without --force is a usage error', () => {
    expect(cli(['bridge', r, 'demo/Box.tsx#Box', '--name', 'box', '--reset-scenarios']).code).toBe(2);
  });
});

describe('a port that differs: confidence and report --html', () => {
  const r = repo();
  const dir = path.join(r, 'octane-port', 'box');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name: 'box', source: 'react', original: { file: 'demo/Box.tsx', export: 'Box' }, port: { file: 'demo/Box.tsrx', export: 'Box' } }));
  fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), JSON.stringify({ name: 'mount', props: {}, steps: [] }) + '\n');
  it('confidence tells you to run diff', () => {
    expect(cli(['record', dir]).code).toBe(0);
    const port = path.join(r, 'demo', 'Box.tsrx');
    fs.writeFileSync(port, fs.readFileSync(port, 'utf8').replace('color:red', 'color:blue'));
    const c = cli(['confidence', dir]);
    expect(c.code).not.toBe(0);
    expect(c.out + c.err).toMatch(/Run `octane-anything diff box`/);
  });
  it('report --html says the gate fails on other checks than the recorded scenarios', () => {
    expect(cli(['gate', dir, '--seed', '1']).code).toBe(1);
    const h = cli(['report', dir, '--html']);
    expect(h.out).toContain('GATE FAILED (last gate on disk)');
    expect(h.out).toContain('only the recorded scenarios are re-run here');
    expect(VERDICT_TEXT.fail.line).toContain('held-out');
  });
});

describe('analyze groups export aliases', () => {
  const r = repo();
  fs.writeFileSync(path.join(r, 'demo', 'Dee.tsx'), 'export function Dee() { return <p>d</p>; }\nexport { Dee as Alias };\nexport default Dee;\n');
  it('one unit, aliases listed, no cycle', () => {
    const a = cli(['analyze', path.join(r, 'demo'), '--json']);
    const d = JSON.parse(a.out) as { units: { id: string; aliases?: string[] }[]; cycles: string[][] };
    const dee = d.units.filter((u) => u.id.startsWith('Dee.tsx#'));
    expect(dee.map((u) => u.id)).toEqual(['Dee.tsx#Dee']);
    expect(dee[0]!.aliases).toEqual(['Alias', 'default']);
    expect(d.cycles).toEqual([]);
  });
});
