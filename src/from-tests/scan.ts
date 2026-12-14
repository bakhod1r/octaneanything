// Static facts about the project the capture needs: which modules export what (to map a
// rendered component back to file#export by identity), what each module imports (to see
// whether a mocked module is in a component's import graph), and which modules each
// test file mocks.
import fs from 'node:fs';
import path from 'node:path';
import { exportedNames } from '../commands/bridge.js';

export interface ExportEntry {
  /** Repo-relative, forward slashes. */
  file: string;
  abs: string;
  export: string;
  /** The binding's own name (for default exports: the function/class name when visible). */
  name: string;
}

const SKIP_DIRS = new Set(['node_modules', 'octane-port', 'octane-from-tests', 'tests', 'test', '__tests__', 'dist', 'build', 'coverage']);
const SOURCE_RE = /\.(jsx?|tsx?|mjs|vue|svelte)$/;

export interface ProjectScan {
  entries: ExportEntry[];
  imports: Map<string, string[]>;
  files: string[];
}

export function scanProject(repo: string): ProjectScan {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (SOURCE_RE.test(e.name) && !/\.(test|spec)\./.test(e.name) && !/(^|\.)config\./.test(e.name) && !e.name.endsWith('.d.ts')) files.push(p);
    }
  };
  walk(repo);
  const entries: ExportEntry[] = [];
  const imports = new Map<string, string[]>();
  for (const abs of files) {
    const text = fs.readFileSync(abs, 'utf8');
    const file = path.relative(repo, abs).split(path.sep).join('/');
    imports.set(abs, [...text.matchAll(/(?:import|from)\s*['"](\.[^'"]+)['"]/g)].map((m) => path.resolve(path.dirname(abs), m[1]!)));
    if (/\.(vue|svelte)$/.test(abs)) {
      entries.push({ file, abs, export: 'default', name: path.basename(abs).replace(/\.\w+$/, '') });
      continue;
    }
    for (const ex of exportedNames(text, abs)) {
      if (ex === 'default') {
        const m = /export\s+default\s+(?:async\s+)?(?:function\*?\s+|class\s+)?([A-Za-z_$][\w$]*)/.exec(text);
        entries.push({ file, abs, export: 'default', name: m?.[1] ?? path.basename(abs).replace(/\.\w+$/, '') });
      } else entries.push({ file, abs, export: ex, name: ex });
    }
  }
  return { entries, imports, files };
}

const stripExt = (p: string) => p.replace(/\.(jsx?|tsx?|mjs|vue|svelte)$/, '');

/** True when `abs` (transitively) imports `target`. */
export function dependsOn(scan: ProjectScan, abs: string, target: string, seen = new Set<string>()): boolean {
  if (seen.has(abs)) return false;
  seen.add(abs);
  for (const d of scan.imports.get(abs) ?? []) {
    if (stripExt(d) === stripExt(target)) return true;
    const real = scan.files.find((f) => stripExt(f) === stripExt(d));
    if (real && dependsOn(scan, real, target, seen)) return true;
  }
  return false;
}

export interface Mock {
  spec: string;
  abs: string;
}

const mockCache = new Map<string, Mock[]>();
/** Modules a test file mocks with vi.mock / jest.mock (static scan; calls are hoisted, so this is what applies to every test in the file). */
export function mocksIn(testFile: string): Mock[] {
  const hit = mockCache.get(testFile);
  if (hit) return hit;
  let text = '';
  try {
    text = fs.readFileSync(testFile, 'utf8');
  } catch {
    // unreadable: no mocks known
  }
  const list = [...text.matchAll(/\b(?:vi|jest)\.(?:mock|doMock)\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!);
  const out = list.map((spec) => ({ spec, abs: spec.startsWith('.') ? path.resolve(path.dirname(testFile), spec) : spec }));
  mockCache.set(testFile, out);
  return out;
}

/** The mocked specs that the component at `compAbs` imports (directly or not), or itself. */
export function mockedInGraph(scan: ProjectScan, compAbs: string, testFile: string): string[] {
  const hits: string[] = [];
  for (const m of mocksIn(testFile)) {
    if (stripExt(m.abs) === stripExt(compAbs) || dependsOn(scan, compAbs, m.abs)) hits.push(m.spec);
    // Bare specifiers (a package): the component imports it when its source says so.
    else if (!m.spec.startsWith('.')) {
      try {
        const src = fs.readFileSync(compAbs, 'utf8');
        if (new RegExp(`from\\s*['"]${m.spec.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(/[^'"]*)?['"]`).test(src)) hits.push(m.spec);
      } catch {
        // unreadable
      }
    }
  }
  return hits;
}
