// enable/disable end to end: real record + gate, real `vite build` with the
// plugin, the built app driven under jsdom. Skips (with the reason) only when the
// fixture packages cannot be installed.
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { cli } from '../e2e/helpers.js';
import { enable, disable } from '../../src/commands/enable.js';
import { ensureCache, makeApp, treeChanges, treeSums, viteBuild } from './helpers.js';
import { exercise, runApp } from './verify.js';

const skip = ensureCache();
if (skip) console.warn(`SKIPPED tests/enable/vite-e2e: ${skip}`);

const run = (fn: typeof enable, unit: string, flags: Record<string, string | boolean> = {}) => fn({ positional: [unit], flags });
// The tool's own logs are the only files allowed to change across enable/disable.
// (gate, re-run mid-test, also rewrites its own status.json.)
const notOurs = (rel: string) => rel === 'node_modules' || rel === 'dist' || rel === 'octane-port/audit.jsonl' || /^octane-port\/[^/]+\/status\.json$/.test(rel);

describe.skipIf(!!skip)('enable/disable in a real Vite app', () => {
  let app = '';
  let item = '';
  let list = '';
  beforeAll(() => {
    app = makeApp();
    item = path.join(app, 'octane-port', 'todo-item');
    list = path.join(app, 'octane-port', 'todo-list');
    for (const u of [item, list]) {
      const rec = cli(['record', u], app);
      expect(rec.code, rec.out + rec.err).toBe(0);
      const g = cli(['gate', u, '--seed', '2026'], app);
      expect(g.code, g.out + g.err).toBe(0);
      expect(g.out).toContain('Gate passed.');
    }
  }, 600_000);

  async function built(expectItem: 'react' | 'octane', expectList: 'react' | 'octane', both = false, pre?: string) {
    const b = viteBuild(app);
    expect(b.code, b.out).toBe(0);
    const r = await runApp(app, pre);
    if (both) {
      expect(r.bundleHas('TodoItem.tsrx') && r.bundleHas('TodoItem.tsx')).toBe(true);
    } else {
      expect(r.bundleHas('TodoItem.tsrx')).toBe(expectItem === 'octane');
      expect(r.bundleHas('TodoItem.tsx')).toBe(expectItem === 'react');
      expect(r.bundleHas('TodoList.tsrx')).toBe(expectList === 'octane');
      expect(r.bundleHas('TodoList.tsx')).toBe(expectList === 'react');
    }
    // one boundary per item when only the leaf is Octane; one around the list once the parent is
    const hosts = expectList === 'octane' ? 1 : expectItem === 'octane' ? 2 : 0;
    expect(r.compatHosts()).toBe(hosts);
    expect(r.listInCompat()).toBe(expectList === 'octane');
    expect(r.itemInCompat()).toBe(expectItem === 'octane');
    expect(await exercise(r)).toEqual([]);
    return r;
  }

  it('leaf-then-parent, reverse disable, exact inverse by checksum', async () => {
    const s0 = treeSums(app, notOurs);
    expect(fs.existsSync(path.join(app, 'octane-port', 'enabled.json'))).toBe(false);
    await built('react', 'react');

    const parentFirst = await run(enable, list);
    expect(parentFirst.ok).toBe(false);
    expect(parentFirst.text).toContain('enable todo-item');
    expect((parentFirst.data.refusals as { code: string }[]).map((x) => x.code)).toEqual(['child-not-enabled']);
    expect(treeChanges(s0, treeSums(app, notOurs))).toEqual([]);

    const e1 = await run(enable, item);
    expect(e1.ok, e1.text).toBe(true);
    expect(treeChanges(s0, treeSums(app, notOurs))).toEqual(['A octane-port/enabled.json']);
    await built('octane', 'react');

    // the gate is unaffected by enable (no source edits)
    const g = cli(['gate', item, '--seed', '2026'], app);
    expect(g.code, g.out).toBe(0);

    const e2 = await run(enable, list);
    expect(e2.ok, e2.text).toBe(true);
    await built('octane', 'octane');

    const d0 = await run(disable, item);
    expect(d0.ok).toBe(false);
    expect(d0.text).toContain('--cascade');

    expect((await run(disable, list)).ok).toBe(true);
    await built('octane', 'react');
    expect((await run(disable, item)).ok).toBe(true);
    await built('react', 'react');
    expect(treeChanges(s0, treeSums(app, notOurs))).toEqual([]);

    const audit = fs.readFileSync(path.join(app, 'octane-port', 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { kind: string; unit: string });
    expect(audit.filter((a) => a.kind !== 'gate').map((a) => `${a.kind} ${a.unit}`)).toEqual(['enable todo-item', 'enable todo-list', 'disable todo-list', 'disable todo-item']);
    // map still reads the gate lines, not the switch lines
    const m = cli(['map', app, '--json'], app);
    const units = (m.json() as { units: { name: string; gateCurrent: boolean }[] }).units;
    expect(units.every((u) => u.gateCurrent)).toBe(true);
  }, 600_000);

  it('--cascade disables the parent too; tree restored', async () => {
    const s0 = treeSums(app, notOurs);
    expect((await run(enable, item)).ok).toBe(true);
    expect((await run(enable, list)).ok).toBe(true);
    const d = await run(disable, item, { cascade: true });
    expect(d.ok, d.text).toBe(true);
    expect(d.data.disabled).toEqual(['todo-list', 'todo-item']);
    expect(treeChanges(s0, treeSums(app, notOurs))).toEqual([]);
  });

  it('--runtime-flag ships both and a global flag falls back without a rebuild', async () => {
    const s0 = treeSums(app, notOurs);
    const e = await run(enable, item, { 'runtime-flag': true });
    expect(e.ok, e.text).toBe(true);
    expect(e.text).toContain('local state resets');
    await built('octane', 'react', true);
    await built('react', 'react', true, "globalThis.__OCTANE_DISABLED__ = 'todo-item'");
    expect((await run(disable, item)).ok).toBe(true);
    expect(treeChanges(s0, treeSums(app, notOurs))).toEqual([]);
  }, 300_000);

  it('the plugin refuses to build an Octane parent whose React child is not enabled', async () => {
    // Bypass enable's leaf-first check by writing enabled.json directly: the plugin is the last line.
    const f = path.join(app, 'octane-port', 'enabled.json');
    fs.writeFileSync(f, JSON.stringify({ version: 1, units: { 'todo-list': { original: 'src/TodoList.tsx', port: 'src/TodoList.tsrx', exports: [{ original: 'TodoList', port: 'TodoList' }], mode: 'build', portSha256: 'x', gateAt: 'x' } } }));
    try {
      const b = viteBuild(app);
      expect(b.code).not.toBe(0);
      expect(b.out).toContain('octane-anything enable todo-item');
    } finally {
      fs.unlinkSync(f);
    }
  }, 300_000);
});
