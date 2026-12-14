// Vite plugin for `octane-anything enable`: reads octane-port/enabled.json and
// redirects imports of an enabled unit's original to its gated Octane port. No
// source file is ever edited; `disable` (or deleting enabled.json) restores the
// original on the next build.
//
//   vite.config.ts:
//     import { octaneEnable } from 'octane-anything/vite';
//     plugins: [octaneEnable(), octane(...), react()]
//
// Rules, for an enabled unit U (original X.tsx, port X.tsrx):
//   - a React-owned importer (.tsx/.ts/.jsx/.js) of X gets a virtual module that
//     exports each component wrapped in OctaneCompat rendering the port's export;
//   - an Octane-owned importer (.tsrx) of X gets the raw port (no boundary);
//   - the virtual module itself imports the real port (and, in runtime mode, the original).
// Extensionless imports where X.tsx and X.tsrx both exist resolve the same way
// every time: React importers get X.tsx (or the virtual module when enabled);
// Octane importers get the port when U is enabled, X.tsrx when X is not a unit,
// and a build error when U is a unit that is not enabled (enable it first: leaf-first).
// Runtime mode ships both versions; globalThis.__OCTANE_DISABLED__ or
// localStorage "octane-disabled" (comma-separated unit names, or "*") picks the
// original at render. Flipping it remounts the unit: its local state resets.
import fs from 'node:fs';
import path from 'node:path';
import { ENABLED_FILE, readEnabled, type EnabledUnit } from './enable/config.js';

const PREFIX = '\0octane-anything-enable:';

export interface OctaneEnableOptions {
  /** Project root holding octane-port/; defaults to Vite's root. */
  root?: string;
}

interface Entry extends EnabledUnit {
  name: string;
  originalAbs: string;
  portAbs: string;
}

// Only the parts of Vite's plugin API this uses, so there is no type dependency on vite.
interface ResolveCtx {
  resolve(source: string, importer?: string, options?: Record<string, unknown>): Promise<{ id: string; external?: boolean | string } | null>;
  error(message: string): never;
}
export interface OctaneEnablePlugin {
  name: string;
  enforce: 'pre';
  configResolved(c: { root: string }): void;
  buildStart(): void;
  configureServer(server: { watcher: { add(f: string): void; on(ev: string, cb: (f: string) => void): void }; moduleGraph: { invalidateAll(): void }; ws: { send(p: { type: string }): void } }): void;
  resolveId(this: ResolveCtx, source: string, importer: string | undefined, options?: Record<string, unknown>): Promise<string | null>;
  load(id: string): string | null;
}

const clean = (id: string) => id.split('?')[0]!;
const stripExt = (f: string) => f.replace(/\.(tsx|ts|jsx|js|mjs|tsrx)$/, '');
const REACT_OWNED = /\.(tsx|ts|jsx|js|mjs|mts|cjs|cts)$/;

export function octaneEnable(opts: OctaneEnableOptions = {}): OctaneEnablePlugin {
  let root = path.resolve(opts.root ?? process.cwd());
  let byOriginal = new Map<string, Entry>();
  let byName = new Map<string, Entry>();
  /** Every unit's original (enabled or not), without extension -> unit name. */
  let unitOriginals = new Map<string, string>();

  const load = () => {
    byOriginal = new Map();
    byName = new Map();
    unitOriginals = new Map();
    const portDir = path.join(root, 'octane-port');
    if (fs.existsSync(portDir)) {
      for (const n of fs.readdirSync(portDir)) {
        const f = path.join(portDir, n, 'unit.json');
        if (!fs.existsSync(f)) continue;
        try {
          const c = JSON.parse(fs.readFileSync(f, 'utf8')) as { name?: string; original?: { file?: string } };
          if (c.original?.file) unitOriginals.set(stripExt(path.resolve(root, c.original.file)), c.name ?? n);
        } catch {
          /* map reports broken units */
        }
      }
    }
    const cfg = readEnabled(root);
    for (const [name, u] of Object.entries(cfg.units)) {
      const e: Entry = { ...u, name, originalAbs: path.resolve(root, u.original), portAbs: path.resolve(root, u.port) };
      byOriginal.set(e.originalAbs, e);
      byName.set(name, e);
    }
  };
  const rel = (f: string) => path.relative(root, f).split(path.sep).join('/');

  return {
    name: 'octane-anything:enable',
    enforce: 'pre',
    configResolved(c) {
      if (!opts.root) root = path.resolve(c.root);
      load();
    },
    buildStart() {
      load();
    },
    configureServer(server) {
      const file = path.join(root, ENABLED_FILE);
      server.watcher.add(file);
      const onFile = (f: string) => {
        if (path.resolve(f) !== file) return;
        load();
        server.moduleGraph.invalidateAll();
        server.ws.send({ type: 'full-reload' });
      };
      server.watcher.on('change', onFile);
      server.watcher.on('add', onFile);
      server.watcher.on('unlink', onFile);
    },
    async resolveId(source, importer, options) {
      if (!importer || source.startsWith('\0')) return null;
      const imp = clean(importer);
      if (importer.startsWith(PREFIX)) return null;
      const octaneImporter = imp.endsWith('.tsrx') && !imp.includes(`${path.sep}node_modules${path.sep}`);
      if (!byOriginal.size && !octaneImporter) return null;
      const r = await this.resolve(source, importer, { ...(options ?? {}), skipSelf: true });
      if (!r || r.external) return null;
      const id = clean(r.id);
      const e = byOriginal.get(id);
      if (e) {
        if (imp === e.portAbs) return null;
        if (octaneImporter) return e.portAbs;
        if (REACT_OWNED.test(imp)) return PREFIX + e.name;
        return null;
      }
      if (octaneImporter && /\.(tsx|jsx)$/.test(id) && !id.includes(`${path.sep}node_modules${path.sep}`)) {
        const sibling = stripExt(id) + '.tsrx';
        const unit = unitOriginals.get(stripExt(id));
        if (unit) {
          this.error(
            `octane-anything: ${rel(imp)} (Octane) imports "${source}", which resolves to the React original ${rel(id)} of unit "${unit}". ` +
              `That unit is not enabled, and React components cannot render inside Octane without ReactCompat (React error #321). ` +
              `Run: octane-anything enable ${unit} (leaf-first), or disable the parent.`,
          );
        }
        if (fs.existsSync(sibling)) return sibling;
      }
      return null;
    },
    load(id) {
      if (!id.startsWith(PREFIX)) return null;
      const e = byName.get(id.slice(PREFIX.length));
      if (!e) return null;
      const runtime = e.mode === 'runtime';
      const lines = [
        `import { createElement } from 'react';`,
        `import { OctaneCompat } from 'octane/react';`,
        `import * as port from ${JSON.stringify(e.portAbs)};`,
        `export * from ${JSON.stringify(e.portAbs)};`,
      ];
      if (runtime) {
        lines.push(
          `import * as original from ${JSON.stringify(e.originalAbs)};`,
          `const off = () => { let g = globalThis.__OCTANE_DISABLED__; if (g == null) { try { g = typeof localStorage !== 'undefined' ? localStorage.getItem('octane-disabled') : null; } catch { g = null; } } if (g === true || g === '*') return true; const list = Array.isArray(g) ? g : String(g ?? '').split(','); return list.map((s) => String(s).trim()).includes(${JSON.stringify(e.name)}); };`,
        );
      }
      e.exports.forEach((x, i) => {
        const local = `__octane_${i}`;
        const p = `port[${JSON.stringify(x.port)}]`;
        const body = runtime
          ? `off() ? createElement(original[${JSON.stringify(x.original)}], props) : createElement(OctaneCompat, { component: ${p}, props })`
          : `createElement(OctaneCompat, { component: ${p}, props })`;
        lines.push(`function ${local}(props) { return ${body}; }`);
        lines.push(`${local}.displayName = ${JSON.stringify(`${x.original === 'default' ? e.name : x.original} (Octane port, ${e.name})`)};`);
        lines.push(x.original === 'default' ? `export default ${local};` : `export { ${local} as ${x.original} };`);
      });
      return lines.join('\n') + '\n';
    },
  };
}

export default octaneEnable;
