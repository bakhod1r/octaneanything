// Every way enable refuses, each with its message, and proof that a refusal
// writes nothing. Uses the real fixture app with real record + gate runs.
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { cli } from '../e2e/helpers.js';
import { enable, disable } from '../../src/commands/enable.js';
import { codemodMarker } from '../../src/codemod.js';
import { STUB_MARKER } from '../../src/commands/map.js';
import { ensureCache, linkCache, makeApp, treeChanges, treeSums } from './helpers.js';

const skip = ensureCache();
if (skip) console.warn(`SKIPPED tests/enable/refusals: ${skip}`);

const ours = (rel: string) => rel === 'node_modules' || rel === 'octane-port/audit.jsonl' || /^octane-port\/[^/]+\/status\.json$/.test(rel);

describe.skipIf(!!skip)('enable refusals', () => {
  let app = '';
  let item = '';
  let s0: Map<string, string>;
  const codes = async (unit: string) => {
    const r = await enable({ positional: [unit], flags: {} });
    return { ok: r.ok, text: r.text, codes: ((r.data.refusals ?? []) as { code: string }[]).map((x) => x.code) };
  };
  /** Change a file, run fn, put the exact bytes back. */
  const withFile = async (rel: string, change: (s: string) => string, fn: () => Promise<void>) => {
    const f = path.join(app, rel);
    const before = fs.readFileSync(f);
    fs.writeFileSync(f, change(before.toString('utf8')));
    try {
      await fn();
    } finally {
      fs.writeFileSync(f, before);
    }
  };
  const unit = (name: string, cfg: object, files: Record<string, string>) => {
    for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(app, f), t);
    fs.mkdirSync(path.join(app, 'octane-port', name), { recursive: true });
    fs.writeFileSync(path.join(app, 'octane-port', name, 'unit.json'), JSON.stringify({ name, ...cfg }));
    return path.join(app, 'octane-port', name);
  };

  beforeAll(() => {
    app = makeApp();
    item = path.join(app, 'octane-port', 'todo-item');
    expect(cli(['record', item], app).code).toBe(0);
    const g = cli(['gate', item, '--seed', '2026'], app);
    expect(g.code, g.out).toBe(0);
    // Extra units for the static refusals (never gated).
    unit('card', { source: 'react', original: { file: 'src/Card.tsx', export: 'Card' }, port: { file: 'src/Card.tsrx', export: 'Card' } }, {
      'src/Badge.tsx': `export function Badge() { return <b>new</b>; }\n`,
      'src/Card.tsx': `import { Badge } from './Badge';\nexport function Card() { return <div><Badge /></div>; }\n`,
      'src/Card.tsrx': `import { Badge } from './Badge';\nexport function Card() @{\n  <div><Badge /></div>\n}\n`,
    });
    unit('panel', { source: 'react', original: { file: 'src/Panel.tsx', export: 'Panel' }, port: { file: 'src/Panel.tsrx', export: 'Panel' } }, {
      'src/Panel.tsx': `export function Panel(p: { title?: string; children?: unknown }) { return <section>{p.title}</section>; }\n`,
      'src/Panel.tsrx': `export function Panel(p: { title?: string }) @{\n  <section>{p.title as string}</section>\n}\n`,
      'src/Uses.tsx': [
        `import { Panel as P } from './Panel';`,
        `import * as All from './Panel';`,
        `export function A() { return <P title="t">plain text</P>; }`,
        `export function B() { return <P title="t"><b>bold</b></P>; }`,
        `export function C() { return <All.Panel title="t" footer={() => <i>f</i>} />; }`,
        `export function D(x: { node: unknown }) { return <P>{x.node}</P>; }`,
        `export function E(x: object) { return <P {...x} />; }`,
        `export const F = P;`,
        ``,
      ].join('\n'),
    });
    unit('vue-thing', { source: 'vue', original: { file: 'src/Thing.vue', export: 'default' }, port: { file: 'src/Thing.tsrx', export: 'Component' }, interface: { props: {}, events: {}, confirmed: true } }, {
      'src/Thing.vue': `<template><p>x</p></template>\n`,
      'src/Thing.tsrx': `export function Component() @{\n  <p>x</p>\n}\n`,
    });
    s0 = treeSums(app, ours);
  }, 300_000);

  const unchanged = () => expect(treeChanges(s0, treeSums(app, ours))).toEqual([]);

  it('baseline: the gated leaf enables and disables', async () => {
    const r = await codes(item);
    expect(r.ok, r.text).toBe(true);
    expect((await disable({ positional: [item], flags: {} })).ok).toBe(true);
    unchanged();
  });

  it('unconfirmed interface map', async () => {
    await withFile('octane-port/todo-item/unit.json', (s) => JSON.stringify({ ...JSON.parse(s), interface: { props: {}, events: {}, confirmed: false } }), async () => {
      const r = await codes(item);
      expect(r.ok).toBe(false);
      expect(r.codes).toContain('interface');
      expect(r.text).toContain('"interface" is not confirmed');
    });
    unchanged();
  });

  it('stub marker and unreviewed codemod marker', async () => {
    await withFile('src/TodoItem.tsrx', (s) => `// ${STUB_MARKER}\n${s}`, async () => {
      const r = await codes(item);
      expect(r.codes).toContain('stub');
      expect(r.codes).toContain('gate-stale');
    });
    await withFile('src/TodoItem.tsrx', (s) => `// ${codemodMarker('0.2.29')}: x\n${s}`, async () => {
      const r = await codes(item);
      expect(r.codes).toContain('codemod-unreviewed');
      expect(r.text).toContain('review the notes in TASK.md');
    });
    unchanged();
  });

  it('plugin missing from vite.config, or no vite.config at all: prints the two lines', async () => {
    await withFile('vite.config.ts', (s) => s.replace(/octaneEnable\(\), /, '').replace(/^import \{ octaneEnable \}.*\n/m, ''), async () => {
      const r = await codes(item);
      expect(r.codes).toEqual(['plugin']);
      expect(r.text).toContain(`import { octaneEnable } from 'octane-anything/vite';`);
      expect(r.text).toContain('plugins: [octaneEnable()');
      expect(r.text).toContain('Rspack/webpack are not supported');
    });
    const cfg = path.join(app, 'vite.config.ts');
    fs.renameSync(cfg, cfg + '.off');
    try {
      const r = await codes(item);
      expect(r.codes).toEqual(['plugin']);
      expect(r.text).toContain('no vite.config.* found');
    } finally {
      fs.renameSync(cfg + '.off', cfg);
    }
    unchanged();
  });

  it('gate: stale by content hash, and current again when the exact bytes come back', async () => {
    await withFile('src/TodoItem.tsrx', (s) => s + '// edit\n', async () => {
      const r = await codes(item);
      expect(r.codes).toEqual(['gate-stale']);
      expect(r.text).toContain('src/TodoItem.tsrx changed');
    });
    const r = await codes(item);
    expect(r.ok, r.text).toBe(true);
    await disable({ positional: [item], flags: {} });
    unchanged();
  });

  it('gate: never gated, not verified, failed', async () => {
    const c = await codes(path.join(app, 'octane-port', 'card'));
    expect(c.codes).toContain('gate-none');
    // not verified and failed on a copy, so this app's gate stays current
    const copy = fs.mkdtempSync(path.join(path.dirname(app), 'oa-enable-copy-'));
    fs.cpSync(app, copy, { recursive: true, filter: (s) => path.basename(s) !== 'node_modules' });
    linkCache(copy);
    const cu = path.join(copy, 'octane-port', 'todo-item');
    const nv = cli(['gate', cu, '--no-fuzz'], copy);
    expect(nv.out).toContain('Not verified');
    const r1 = await enable({ positional: [cu], flags: {} });
    expect((r1.data.refusals as { code: string }[]).map((x) => x.code)).toEqual(['gate-not-verified']);
    expect(r1.text).toContain('"not verified"');
    const port = path.join(copy, 'src', 'TodoItem.tsrx');
    fs.writeFileSync(port, fs.readFileSync(port, 'utf8').replace("'star'", "'STAR'"));
    const gf = cli(['gate', cu, '--seed', '2026'], copy);
    expect(gf.code).not.toBe(0);
    const r2 = await enable({ positional: [cu], flags: {} });
    expect((r2.data.refusals as { code: string }[]).map((x) => x.code)).toEqual(['gate-fail']);
    expect(fs.existsSync(path.join(copy, 'octane-port', 'enabled.json'))).toBe(false);
  }, 300_000);

  it('parent before child (leaf-first)', async () => {
    const r = await codes(path.join(app, 'octane-port', 'todo-list'));
    expect(r.codes).toContain('child-not-enabled');
    expect(r.text).toContain('octane-anything enable todo-item');
    unchanged();
  });

  it('a port importing a React module that is not a unit', async () => {
    const r = await codes(path.join(app, 'octane-port', 'card'));
    expect(r.codes).toContain('react-child');
    expect(r.text).toContain('src/Badge.tsx');
    unchanged();
  });

  it('callers passing React element children or render props; unsure sites reported', async () => {
    const r = await enable({ positional: [path.join(app, 'octane-port', 'panel')], flags: {} });
    const refusals = r.data.refusals as { code: string; message: string }[];
    const el = refusals.filter((x) => x.code === 'element-children').map((x) => x.message);
    expect(el.some((m) => m.startsWith('src/Uses.tsx:4: children include React elements'))).toBe(true);
    expect(el.some((m) => m.startsWith('src/Uses.tsx:5: prop "footer" is a render function'))).toBe(true);
    expect(el.some((m) => m.includes(':3:'))).toBe(false); // plain text children are fine
    const unsure = (r.data.uncertainCallSites as { line: number; why: string }[]).map((x) => `${x.line} ${x.why}`);
    expect(unsure.some((u) => u.startsWith('6 child expression'))).toBe(true);
    expect(unsure.some((u) => u.startsWith('7 spread props'))).toBe(true);
    expect(unsure.some((u) => u.startsWith('8 P is used as a value'))).toBe(true);
    expect(r.text).toContain('Octane error #3');
    unchanged();
  });

  it('non-React source: says what is possible', async () => {
    const r = await codes(path.join(app, 'octane-port', 'vue-thing'));
    expect(r.codes).toContain('source');
    expect(r.text).toContain('custom element');
    expect(r.text).toContain('does not build that wrapper');
    unchanged();
  });

  it('disable of a unit that is not enabled changes nothing', async () => {
    const r = await disable({ positional: [item], flags: {} });
    expect(r.ok).toBe(true);
    expect(r.data.changed).toBe(false);
    unchanged();
  });
});
