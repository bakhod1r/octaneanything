// End to end: the built CLI on copies of the demo units.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, demoRepo } from './helpers.js';

const UNITS = ['counter', 'signup-form', 'filter-list', 'vue-tag-editor', 'vanilla-rating', 'svelte-temperature', 'solid-tabs', 'angular-cart-line', 'custom-stepper'];

describe('demos', () => {
  const repo = demoRepo(UNITS);

  for (const u of UNITS) {
    it(`diff ${u}: every recorded scenario matches`, () => {
      const r = cli(['diff', path.join(repo, 'octane-port', u), '--json']);
      const j = r.json();
      expect(j.stale).toEqual([]);
      expect(j.differences).toEqual([]);
      expect(j.matched).toBe(j.total);
      expect(r.code).toBe(0);
    });
  }

  it('gate passes on the counter with a fixed seed', () => {
    const r = cli(['gate', path.join(repo, 'octane-port', 'counter'), '--seed', '9']);
    expect(r.out).toContain('Gate passed.');
    expect(r.code).toBe(0);
    const audit = fs.readFileSync(path.join(repo, 'octane-port', 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(audit.at(-1)).toMatchObject({ unit: 'counter', ok: true, seed: 9 });
  });

  it('diff catches a planted wrong port and names the first difference', () => {
    const port = path.join(repo, 'demo', 'counter', 'Counter.tsrx');
    const good = fs.readFileSync(port, 'utf8');
    try {
      fs.writeFileSync(port, good.replace('setCount(count + step)', 'setCount(count + 1)'));
      const r = cli(['diff', path.join(repo, 'octane-port', 'counter')]);
      expect(r.code).toBe(1);
      expect(r.out).toContain('2/3 scenarios match');
      expect(r.out).toContain('div.counter > button:nth(0): text: expected "Total: 5", got "Total: 1"');
    } finally {
      fs.writeFileSync(port, good);
    }
  });

  it('gate refuses a stale recording and accept-known-diffs must match the list', () => {
    const dir = path.join(repo, 'octane-port', 'signup-form');
    const sc = path.join(dir, 'scenarios.jsonl');
    const orig = fs.readFileSync(sc, 'utf8');
    try {
      fs.writeFileSync(sc, orig + '{"name":"extra","props":{"onSubmit":{"$spy":"onSubmit"}}}\n');
      const r = cli(['gate', dir, '--no-fuzz', '--json']);
      const checks = r.json().checks as { name: string; status: string; reason: string }[];
      expect(checks.find((c) => c.name === 'recording')).toMatchObject({ status: 'fail', reason: expect.stringContaining('scenarios.jsonl changed') });
    } finally {
      fs.writeFileSync(sc, orig);
    }
    const kd = '{"scenario":"mount","at":"mount","path":"focus","reason":"test"}\n';
    fs.writeFileSync(path.join(dir, 'known-diffs.jsonl'), kd);
    const r2 = cli(['gate', dir, '--no-fuzz', '--json']);
    const c2 = (r2.json().checks as { name: string; status: string; reason: string }[]).find((c) => c.name === 'known-diffs');
    expect(c2?.status).toBe('fail');
    const hash = /--accept-known-diffs ([0-9a-f]{12})/.exec(c2!.reason)![1]!;
    const r3 = cli(['gate', dir, '--no-fuzz', '--accept-known-diffs', hash, '--json']);
    expect((r3.json().checks as { name: string; status: string }[]).find((c) => c.name === 'known-diffs')?.status).toBe('pass');
    // --no-fuzz is never a pass.
    expect(r3.json().outcome).toBe('not-verified');
    expect(r3.code).toBe(1);
    // A count instead of the hash is refused.
    expect(cli(['gate', dir, '--no-fuzz', '--accept-known-diffs', '1']).code).toBe(2);
    fs.unlinkSync(path.join(dir, 'known-diffs.jsonl'));
  });

  it('record refuses a non-deterministic scenario', () => {
    const src = path.join(repo, 'demo', 'random');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'Dice.tsx'), "export function Dice() { return <p>{String(Math.random())}</p>; }\n");
    fs.writeFileSync(path.join(src, 'Dice.tsrx'), "export function Dice() @{ <p>{String(Math.random())}</p> }\n");
    const dir = path.join(repo, 'octane-port', 'dice');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name: 'dice', source: 'react', original: { file: 'demo/random/Dice.tsx', export: 'Dice' }, port: { file: 'demo/random/Dice.tsrx', export: 'Dice' } }));
    fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), '{"name":"mount"}\n');
    const r = cli(['record', dir]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('Refusing to record');
  });

  it('bridge creates a unit with a marked stub, starter scenarios and TASK.md', () => {
    fs.copyFileSync(path.join(repo, 'demo', 'counter', 'Counter.tsx'), path.join(repo, 'demo', 'counter', 'Clicker.tsx'));
    const r = cli(['bridge', repo, 'demo/counter/Clicker.tsx#Counter', '--name', 'clicker', '--json']);
    expect(r.code).toBe(0);
    const j = r.json();
    expect(j).toMatchObject({ unit: 'clicker', source: 'react', port: 'demo/counter/Clicker.tsrx', wrotePort: true });
    const stub = fs.readFileSync(path.join(repo, 'demo', 'counter', 'Clicker.tsrx'), 'utf8');
    expect(stub).toContain('octane-anything:stub');
    expect(stub).toContain("from 'octane'");
    const sc = fs.readFileSync(path.join(repo, 'octane-port', 'clicker', 'scenarios.jsonl'), 'utf8').trim().split('\n');
    expect(sc.length).toBe(3);
    expect(fs.readFileSync(path.join(repo, 'octane-port', 'clicker', 'TASK.md'), 'utf8')).toContain('octane-anything gate');
    expect(cli(['next', path.join(repo, 'octane-port', 'clicker')]).out).toMatch(/record|stub/);
  });

  it('analyze runs on the demo directory', () => {
    const r = cli(['analyze', path.join(repo, 'demo'), '--json']);
    expect(r.code).toBe(0);
    expect((r.json().units as unknown[]).length).toBeGreaterThanOrEqual(8);
  });
});
