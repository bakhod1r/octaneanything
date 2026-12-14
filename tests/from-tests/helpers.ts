// Fixture projects for the end-to-end from-tests tests. Sample projects (React with
// vitest + jest, Vue with vitest) get their own node_modules, installed once into a cache
// folder under os.tmpdir() (env OCTANE_ANYTHING_FIXTURE_CACHE), never into this repo.
// When npm cannot install (offline) the tests skip with the reason printed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../e2e/helpers.js';

export const CACHE = process.env.OCTANE_ANYTHING_FIXTURE_CACHE ?? path.join(os.tmpdir(), 'octane-anything-fixture-cache');
export const FIXTURES = path.join(ROOT, 'tests', 'from-tests', 'fixtures');
/** Where the built tool lives (the e2e tests run the compiled code: the runner child process is compiled JS). */
export const DIST = process.env.OCTANE_FROM_TESTS_DIST ?? path.join(ROOT, 'dist');

export type Kind = 'react-app' | 'vue-app';
const SENTINEL: Record<Kind, string[]> = {
  'react-app': ['react', 'vitest', 'jest', '@testing-library/react', '@testing-library/user-event', 'jest-environment-jsdom'],
  'vue-app': ['vue', 'vitest', '@vue/test-utils', '@vitejs/plugin-vue'],
};

const cached = new Map<Kind, string | null>();

/** null when node_modules for the fixture is ready, else the reason it is not. */
export function ensureFixtureDeps(kind: Kind): string | null {
  if (cached.has(kind)) return cached.get(kind)!;
  const dir = path.join(CACHE, `from-tests-${kind}`);
  const nm = path.join(dir, 'node_modules');
  const ready = () => SENTINEL[kind].every((d) => fs.existsSync(path.join(nm, d, 'package.json')));
  let reason: string | null = null;
  if (!ready()) {
    fs.mkdirSync(dir, { recursive: true });
    for (const f of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(FIXTURES, kind, f), path.join(dir, f));
    let r = spawnSync('npm', ['ci', '--prefer-offline', '--no-audit', '--no-fund'], { cwd: dir, encoding: 'utf8', timeout: 600_000 });
    if (r.status !== 0 || !ready()) r = spawnSync('npm', ['install', '--prefer-offline', '--no-audit', '--no-fund'], { cwd: dir, encoding: 'utf8', timeout: 600_000 });
    if (r.status !== 0 || !ready()) reason = `fixture packages for ${kind} not installed in ${dir} (npm failed: ${(r.stderr || r.error?.message || '').trim().split('\n').slice(-2).join(' ')})`;
  }
  cached.set(kind, reason);
  return reason;
}

/** null when the built tool (with from-tests) is available, else why not. */
export function distReason(): string | null {
  if (!fs.existsSync(path.join(DIST, 'commands', 'from-tests.js'))) return `${path.join(DIST, 'commands', 'from-tests.js')} is missing: run npm run build first`;
  return null;
}

export interface FromTestsModule {
  fromTests: (input: { positional: string[]; flags: Record<string, string | boolean> }) => Promise<{ ok: boolean; text: string; data: Record<string, any> }>;
}

export async function loadFromTests(): Promise<FromTestsModule> {
  return (await import(pathToFileURL(path.join(DIST, 'commands', 'from-tests.js')).href)) as FromTestsModule;
}

/** A copy of the fixture project in a temp dir, with node_modules symlinked from the cache. */
export function makeProject(kind: Kind): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `oa-from-tests-${kind}-`));
  fs.cpSync(path.join(FIXTURES, kind), dir, { recursive: true });
  fs.symlinkSync(path.join(CACHE, `from-tests-${kind}`, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  return dir;
}

/** Run the user's own tests (outside capture) and return pass/fail counts. */
export function runOwnTests(project: string, runner: 'vitest' | 'jest'): { code: number; out: string } {
  const bin = runner === 'vitest' ? path.join(project, 'node_modules', 'vitest', 'vitest.mjs') : path.join(project, 'node_modules', 'jest', 'bin', 'jest.js');
  const r = spawnSync(process.execPath, runner === 'vitest' ? [bin, 'run'] : [bin], { cwd: project, encoding: 'utf8', timeout: 300_000, env: { ...process.env, CI: '1', FORCE_COLOR: '0' } });
  return { code: r.status ?? -1, out: (r.stdout ?? '') + (r.stderr ?? '') };
}

export function listFiles(root: string, skip: (rel: string) => boolean = () => false): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(root, p).split(path.sep).join('/');
      if (skip(rel)) continue;
      if (e.isDirectory()) walk(p);
      else out.push(rel);
    }
  };
  walk(root);
  return out.sort();
}
