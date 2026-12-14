// Fixtures for the SSR tests: scratch repos that borrow this repo's node_modules.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from '../e2e/helpers.js';
import { locateUnit, type Unit } from '../../src/unit.js';
import { permissionActive } from '../../src/ssr/sandbox.js';

export { ROOT };

/** Scenario with props only: the mount state. */
export const MOUNT_PROPS = {
  title: 'Tasks <&> "q"',
  items: [{ id: 1, name: 'Alpha' }, { id: 2, name: 'Beta & co', done: true }, { id: 3, name: 'Gamma' }],
  initialName: 'Ann',
  plan: 'pro',
};

export interface RepoSpec {
  /** source framework of the original */
  source: string;
  /** files under demo/<name>/ : file name -> text */
  files: Record<string, string>;
  original: { file: string; export: string };
  port: { file: string; export: string };
  scenarios: object[];
  unit?: Record<string, unknown>;
  extra?: Record<string, string>;
}

/** A scratch repo with one unit "t". Returns the unit. */
export function makeUnit(spec: RepoSpec): Unit {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-ssr-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module","private":true}');
  fs.mkdirSync(path.join(repo, 'demo', 't'), { recursive: true });
  for (const [f, text] of Object.entries(spec.files)) fs.writeFileSync(path.join(repo, 'demo', 't', f), text);
  const dir = path.join(repo, 'octane-port', 't');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'unit.json'),
    JSON.stringify({ name: 't', source: spec.source, original: { file: `demo/t/${spec.original.file}`, export: spec.original.export }, port: { file: `demo/t/${spec.port.file}`, export: spec.port.export }, ...(spec.unit ?? {}) }),
  );
  fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), spec.scenarios.map((s) => JSON.stringify(s)).join('\n') + '\n');
  for (const [f, text] of Object.entries(spec.extra ?? {})) fs.writeFileSync(path.join(dir, f), text);
  return locateUnit(dir);
}

const DEMO_FILES: Record<string, { original: string; export: string }> = {
  react: { original: 'Widget.jsx', export: 'Widget' },
  vue: { original: 'Widget.vue', export: 'default' },
  svelte: { original: 'Widget.svelte', export: 'default' },
  solid: { original: 'Widget.jsx', export: 'Widget' },
};

/** A scratch copy of demo/ssr-<source>-widget; `port` replaces the port source; scenarios default to the mount scenario only. */
export function widgetUnit(source: 'react' | 'vue' | 'svelte' | 'solid', opts: { port?: (s: string) => string; scenarios?: object[]; withKnown?: boolean } = {}): Unit {
  const d = path.join(ROOT, 'demo', `ssr-${source}-widget`);
  const o = DEMO_FILES[source]!;
  const port = fs.readFileSync(path.join(d, 'Widget.tsrx'), 'utf8');
  const extra: Record<string, string> = {};
  if (opts.withKnown !== false) {
    const k = path.join(ROOT, 'octane-port', `ssr-${source}-widget`, 'ssr-known-diffs.jsonl');
    if (fs.existsSync(k)) extra['ssr-known-diffs.jsonl'] = fs.readFileSync(k, 'utf8');
  }
  return makeUnit({
    source,
    files: { [o.original]: fs.readFileSync(path.join(d, o.original), 'utf8'), 'Widget.tsrx': opts.port ? opts.port(port) : port },
    original: { file: o.original, export: o.export },
    port: { file: 'Widget.tsrx', export: 'Widget' },
    scenarios: opts.scenarios ?? [{ name: 'mount', props: MOUNT_PROPS }],
    extra,
  });
}

/** Replace text in a source; throws when it is absent so a planted variant can never silently be the correct port. */
export function plant(pairs: [string, string][]): (s: string) => string {
  return (s) => {
    let out = s;
    for (const [a, b] of pairs) {
      if (!out.includes(a)) throw new Error(`planted variant: "${a}" not found`);
      out = out.replace(a, b);
    }
    return out;
  };
}

/**
 * Replace the unit repo's node_modules (a symlink to this repo's, which switches the permission model off)
 * with a real directory holding only what a port-only SSR run needs: octane and its dependency closure.
 * Returns true when the port-side permission model is then active.
 */
export function useRealNodeModules(u: Unit): boolean {
  const nm = path.join(u.repo, 'node_modules');
  fs.unlinkSync(nm);
  fs.mkdirSync(nm);
  const src = path.join(ROOT, 'node_modules');
  const done = new Set<string>();
  const add = (name: string) => {
    if (done.has(name)) return;
    done.add(name);
    const from = path.join(src, name);
    if (!fs.existsSync(from)) return; // optional or peer package not installed
    fs.mkdirSync(path.dirname(path.join(nm, name)), { recursive: true });
    fs.cpSync(from, path.join(nm, name), { recursive: true, dereference: true });
    const pkg = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    for (const d of [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {})]) add(d);
  };
  add('octane');
  add('@tsrx/oxc');
  add('@tsrx/oxc-darwin-arm64');
  add('@tsrx/oxc-darwin-x64');
  add('@tsrx/oxc-linux-x64-gnu');
  add('@tsrx/oxc-linux-arm64-gnu');
  return permissionActive(u.repo);
}
