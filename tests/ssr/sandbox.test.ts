// The port side of the SSR check runs with the runner's two protections: an import block for the source
// framework's packages, and Node's permission model (when node_modules is a real directory).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ssrCheck } from '../../src/ssr/index.js';
import { makeUnit, MOUNT_PROPS, useRealNodeModules, widgetUnit } from './helpers.js';
import type { Unit } from '../../src/unit.js';

const only = { original: false } as const;

/** Port source: the demo widget plus extra top-level code and a marker rendered into the HTML. */
function widgetWith(top: string, body = ''): (s: string) => string {
  return (s) => top + '\n' + s.replace('<h2>{title}</h2>', `<h2>{title}</h2>${body}`);
}

describe('SSR port sandbox: import block', () => {
  it('a computed import of react during server render is reported as blocked and fails the check', async () => {
    const port = widgetWith("const spec = ['re', 'act'].join('');\nawait import(spec);");
    const r = await ssrCheck(widgetUnit('react', { port }), only);
    expect(r.verdict).toBe('fail');
    expect(r.notes.join('\n')).toMatch(/blocked import: octane-anything: the port tried to import "react"/);
    expect(r.scenarios[0]!.hydration.status).toBe('fail');
    expect(r.scenarios[0]!.hydration.reason).toMatch(/tried to import "react"/);
    expect(r.text).toMatch(/blocked import/);
  }, 90_000);

  it('a computed import of vue made on the client (effect) is reported as blocked by the hydrate child', async () => {
    const port = (s: string) =>
      s
        .replace("import { useState } from 'octane';", "import { useState, useEffect } from 'octane';")
        .replace('  const [count, setCount] = useState(0);\n', "  const [count, setCount] = useState(0);\n  useEffect(() => { const spec = ['v', 'ue'].join(''); import(spec); }, []);\n");
    const u = widgetUnit('react', { port });
    const text = fs.readFileSync(path.join(u.repo, 'demo', 't', 'Widget.tsrx'), 'utf8');
    expect(text).toContain('useEffect(() => {'); // the planted effect is really there
    const r = await ssrCheck(u, only);
    expect(r.notes.join('\n')).toMatch(/blocked import: .*"vue"/);
    expect(r.verdict).toBe('fail');
  }, 90_000);

  it('a port that does not import anything blocked is not affected', async () => {
    const r = await ssrCheck(widgetUnit('react'), only);
    expect(r.verdict).toBe('pass');
    expect(r.notes.join('\n')).not.toMatch(/blocked/);
  }, 90_000);
});

describe('SSR port sandbox: permission model', () => {
  // The port tries to read the recording and the original's source with fs while it renders (server and client).
  const probe = widgetWith(
    "import fs from 'node:fs';\nimport path from 'node:path';\nfunction probe(file: string): string { try { fs.readFileSync(path.join(process.cwd(), file), 'utf8'); return 'READ'; } catch (e) { return String((e as { code?: string }).code); } }",
    '<p id="probe">{probe("octane-port/t/recording.jsonl") + "|" + probe("demo/t/Widget.jsx")}</p>',
  );

  function realUnit(): { u: Unit; active: boolean } {
    const u = widgetUnit('react', { port: probe });
    fs.writeFileSync(path.join(u.dir, 'recording.jsonl'), '{"secret":true}\n');
    const active = useRealNodeModules(u);
    return { u, active };
  }

  it('with a real node_modules the model is active: reading the recording and the original is denied, server and hydration', async () => {
    const { u, active } = realUnit();
    if (!active) console.warn('permission model NOT active in this environment: the denial path was not exercised');
    expect(active, 'a copied, non-symlinked node_modules must activate the permission model').toBe(true);
    const r = await ssrCheck(u, only);
    const html = fs.readFileSync(path.join(r.reportDir!, 'mount.port.html'), 'utf8');
    expect(html).toContain('ERR_ACCESS_DENIED|ERR_ACCESS_DENIED');
    // the client render computed the same text (else hydration would report a mismatch)
    expect(r.scenarios[0]!.hydration, JSON.stringify(r.scenarios[0]!.hydration)).toMatchObject({ status: 'pass' });
    expect(r.verdict).toBe('pass');
  }, 180_000);

  it('with a symlinked node_modules the model is off (documented fallback): the same reads succeed', async () => {
    const u = makeUnit({
      source: 'react',
      files: { 'Widget.jsx': fs.readFileSync(path.join(widgetUnit('react').repo, 'demo', 't', 'Widget.jsx'), 'utf8'), 'Widget.tsrx': probe(fs.readFileSync(path.join(widgetUnit('react').repo, 'demo', 't', 'Widget.tsrx'), 'utf8')) },
      original: { file: 'Widget.jsx', export: 'Widget' },
      port: { file: 'Widget.tsrx', export: 'Widget' },
      scenarios: [{ name: 'mount', props: MOUNT_PROPS }],
      extra: { 'recording.jsonl': '{"secret":true}\n' },
    });
    const r = await ssrCheck(u, only);
    const html = fs.readFileSync(path.join(r.reportDir!, 'mount.port.html'), 'utf8');
    console.warn('node_modules is a symlink here: permission model off, denial path not exercised by this test (see the real-node_modules test)');
    expect(html).toContain('READ|READ');
  }, 90_000);
});
