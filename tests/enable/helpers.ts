// Real-package fixtures for enable and codemod tests. Packages (vite, octane 0.36,
// @octanejs/codemod, ...) are installed once into a cache folder, never into this
// repo; every fixture project symlinks its node_modules there. When the cache is
// missing and npm cannot install, tests skip with the reason (never a false pass).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../e2e/helpers.js';

export const CACHE = process.env.OCTANE_ANYTHING_FIXTURE_CACHE ?? path.join(os.tmpdir(), 'octane-anything-fixture-cache');

export const CACHE_DEPS: Record<string, string> = {
  '@headlessui/react': '^2.2.10',
  '@octanejs/codemod': '0.2.29',
  '@octanejs/textarea-autosize': '^0.0.54',
  '@tsrx/oxc': '^0.24.0',
  '@types/react': '^19.3.3',
  '@types/react-dom': '^19.3.0',
  '@vitejs/plugin-react': '^6.3.1',
  jsdom: '^31.3.0',
  octane: '0.36.0',
  react: '^19.3.1',
  'react-dom': '^19.3.1',
  'react-textarea-autosize': '^8.5.9',
  typescript: '5.9',
  vite: '^8.4.2',
};

let cached: string | null | undefined;

/** null when the cache is ready, else the reason it is not. */
export function ensureCache(): string | null {
  if (cached !== undefined) return cached;
  const nm = path.join(CACHE, 'node_modules');
  const ready = () => Object.keys(CACHE_DEPS).every((d) => fs.existsSync(path.join(nm, d, 'package.json')));
  if (!ready()) {
    fs.mkdirSync(CACHE, { recursive: true });
    fs.writeFileSync(path.join(CACHE, 'package.json'), JSON.stringify({ name: 'oa-fixture-cache', private: true, type: 'module', dependencies: CACHE_DEPS }, null, 2));
    const r = spawnSync('npm', ['install', '--prefer-offline', '--no-audit', '--no-fund'], { cwd: CACHE, encoding: 'utf8', timeout: 300_000 });
    if (r.status !== 0 || !ready()) return (cached = `fixture packages not installed in ${CACHE} (npm install failed: ${(r.stderr || r.error?.message || '').trim().split('\n').slice(-2).join(' ')})`);
  }
  // `octane-anything/vite` as a user's app would import it, pointing at this build.
  const shim = path.join(nm, 'octane-anything');
  fs.mkdirSync(shim, { recursive: true });
  fs.writeFileSync(path.join(shim, 'package.json'), JSON.stringify({ name: 'octane-anything', type: 'module', exports: { './vite': './vite.js' } }));
  fs.writeFileSync(path.join(shim, 'vite.js'), `export * from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'dist', 'vite.js')).href)};\n`);
  if (!fs.existsSync(path.join(ROOT, 'dist', 'vite.js'))) return (cached = 'dist/vite.js is missing: run npm run build first');
  return (cached = null);
}

export function linkCache(project: string): void {
  fs.symlinkSync(path.join(CACHE, 'node_modules'), path.join(project, 'node_modules'), 'dir');
}

/** sha256 per file (symlinks by target), skipping the given top-level-relative prefixes. */
export function treeSums(root: string, skip: (rel: string) => boolean = () => false): Map<string, string> {
  const m = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(root, p).split(path.sep).join('/');
      if (skip(rel)) continue;
      if (e.isSymbolicLink()) m.set(rel, 'link:' + fs.readlinkSync(p));
      else if (e.isDirectory()) walk(p);
      else m.set(rel, crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'));
    }
  };
  walk(root);
  return m;
}

export function treeDigest(m: Map<string, string>): string {
  const h = crypto.createHash('sha256');
  for (const k of [...m.keys()].sort()) h.update(k + '\0' + m.get(k) + '\n');
  return h.digest('hex');
}

export function treeChanges(a: Map<string, string>, b: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [k, v] of b) if (a.get(k) !== v) out.push((a.has(k) ? 'M ' : 'A ') + k);
  for (const k of a.keys()) if (!b.has(k)) out.push('D ' + k);
  return out.sort();
}

export const VITE_CONFIG = `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { octane } from 'octane/compiler/vite';
import { octaneEnable } from 'octane-anything/vite';
export default defineConfig({
  plugins: [octaneEnable(), octane({ requireDirective: true }), react()],
  build: { minify: false },
  logLevel: 'error',
});
`;

/** A copy of tests/enable/fixtures/app (two-level todo list + a sibling React counter) in a temp dir. */
export function makeApp(): string {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-enable-app-'));
  fs.cpSync(path.join(ROOT, 'tests', 'enable', 'fixtures', 'app'), app, { recursive: true });
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'app', private: true, type: 'module' }));
  fs.writeFileSync(path.join(app, 'vite.config.ts'), VITE_CONFIG);
  linkCache(app);
  return app;
}

export function viteBuild(app: string): { code: number; out: string } {
  const r = spawnSync(process.execPath, [path.join(CACHE, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: app, encoding: 'utf8', timeout: 240_000 });
  return { code: r.status ?? -1, out: (r.stdout ?? '') + (r.stderr ?? '') };
}
