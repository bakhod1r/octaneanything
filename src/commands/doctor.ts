// doctor: is this machine and project ready to record and gate ports?
import fs from 'node:fs';
import path from 'node:path';
import type { Command } from './index.js';
import type { SourceKind } from '../types.js';
import { findProjectRoot, packageDir, packageVersion } from '../project.js';
import { scanUnits, readUnitState } from './map.js';

export type CheckStatus = 'pass' | 'fail' | 'warn' | 'skip';
export interface DoctorCheck {
  name: string;
  status: CheckStatus;
  detail: string;
  fix?: string;
}

export const NODE_RANGE = '>=22.22.2';
export const ALL_SOURCES: SourceKind[] = ['react', 'vue', 'svelte', 'solid', 'angular', 'vanilla', 'custom', 'preact', 'svelte4', 'solid2'];

/** Packages each source adapter loads from the target project. */
export const SOURCE_PACKAGES: Record<SourceKind, string[]> = {
  react: ['react', 'react-dom'],
  vue: ['vue', '@vue/compiler-sfc'],
  svelte: ['svelte'],
  solid: ['solid-js', 'babel-preset-solid', '@babel/core', '@babel/preset-typescript'],
  angular: ['@angular/core', '@angular/compiler', '@angular/compiler-cli', '@angular/platform-browser', 'typescript'],
  vanilla: [],
  custom: [],
  preact: ['preact'],
  svelte4: ['svelte'],
  solid2: ['solid-js', '@solidjs/web', 'babel-preset-solid', '@babel/core', '@babel/preset-typescript'],
};

/** Dependency name that marks a source as present when there are no units yet. */
const DETECT: Partial<Record<SourceKind, string>> = { preact: 'preact', react: 'react', vue: 'vue', svelte: 'svelte', solid: 'solid-js', angular: '@angular/core' };

// ---- tiny semver ---------------------------------------------------------

export function parseVersion(v: string): [number, number, number] | null {
  const m = /^\s*v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?/.exec(v);
  if (!m) return null;
  const n = (s: string | undefined) => (s === undefined || s === 'x' || s === '*' ? 0 : Number(s));
  return [n(m[1]), n(m[2]), n(m[3])];
}
export function cmp(a: string, b: string): number {
  const x = parseVersion(a) ?? [0, 0, 0];
  const y = parseVersion(b) ?? [0, 0, 0];
  for (let i = 0; i < 3; i++) if (x[i]! !== y[i]!) return x[i]! - y[i]!;
  return 0;
}
export const major = (v: string) => parseVersion(v)?.[0] ?? -1;

/** Subset of npm ranges: ||, space-joined comparators, ^, ~, x-ranges, hyphen ranges. Prerelease tags ignored. */
export function satisfies(version: string, range: string): boolean {
  return range.split('||').some((part) => {
    const p = part.trim();
    if (!p || p === '*' || p === 'x') return true;
    const hy = /^(\S+)\s+-\s+(\S+)$/.exec(p);
    if (hy) return cmp(version, hy[1]!) >= 0 && cmp(version, hy[2]!) <= 0;
    return p.split(/\s+/).every((c) => one(version, c));
  });
}
function one(v: string, c: string): boolean {
  const m = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(c);
  if (!m) return false;
  const op = m[1] ?? '';
  const t = m[2]!;
  const tv = parseVersion(t);
  if (!tv) return false;
  const parts = t.replace(/^v/, '').split('.').filter((s) => s !== 'x' && s !== '*').length;
  switch (op) {
    case '>=': return cmp(v, t) >= 0;
    case '<=': return cmp(v, t) <= 0;
    case '>': return cmp(v, t) > 0;
    case '<': return cmp(v, t) < 0;
    case '^': {
      const upper = tv[0] > 0 ? `${tv[0] + 1}.0.0` : tv[1] > 0 ? `0.${tv[1] + 1}.0` : `0.0.${tv[2] + 1}`;
      return cmp(v, t) >= 0 && cmp(v, upper) < 0;
    }
    case '~': {
      const upper = parts >= 2 ? `${tv[0]}.${tv[1] + 1}.0` : `${tv[0] + 1}.0.0`;
      return cmp(v, t) >= 0 && cmp(v, upper) < 0;
    }
    default: {
      if (parts >= 3) return cmp(v, t) === 0;
      const upper = parts === 2 ? `${tv[0]}.${tv[1] + 1}.0` : `${tv[0] + 1}.0.0`;
      return cmp(v, t) >= 0 && cmp(v, upper) < 0;
    }
  }
}

// ---- helpers --------------------------------------------------------------

function installer(root: string): string {
  if (fs.existsSync(path.join(root, 'pnpm-lock.yaml'))) return 'pnpm add -D';
  if (fs.existsSync(path.join(root, 'yarn.lock'))) return 'yarn add -D';
  if (fs.existsSync(path.join(root, 'bun.lockb')) || fs.existsSync(path.join(root, 'bun.lock'))) return 'bun add -d';
  return 'npm i -D';
}

function readJson(f: string): Record<string, any> | null {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

/** Every installed copy of a package under root/node_modules, bounded in depth and directories visited. */
export function findCopies(root: string, name: string, limits = { depth: 8, dirs: 50000 }): { dir: string; version: string | null }[] {
  const out: { dir: string; version: string | null }[] = [];
  let visited = 0;
  const walk = (nm: string, depth: number) => {
    if (depth > limits.depth || visited > limits.dirs || !fs.existsSync(nm)) return;
    visited++;
    const hit = path.join(nm, name, 'package.json');
    if (fs.existsSync(hit)) out.push({ dir: path.dirname(hit), version: readJson(hit)?.version ?? null });
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(nm, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!(e.isDirectory() || e.isSymbolicLink()) || e.name.startsWith('.')) continue;
      const pkgs = e.name.startsWith('@') ? safeList(path.join(nm, e.name)).map((s) => path.join(nm, e.name, s)) : [path.join(nm, e.name)];
      for (const p of pkgs) {
        visited++;
        if (visited > limits.dirs) return;
        const inner = path.join(p, 'node_modules');
        if (fs.existsSync(inner)) walk(inner, depth + 1);
      }
    }
  };
  walk(path.join(root, 'node_modules'), 0);
  // Symlinked workspaces can show the same real dir twice.
  const seen = new Set<string>();
  return out.filter((c) => {
    let real = c.dir;
    try {
      real = fs.realpathSync(c.dir);
    } catch {
      /* keep */
    }
    if (seen.has(real)) return false;
    seen.add(real);
    return true;
  });
}
function safeList(d: string): string[] {
  try {
    return fs.readdirSync(d);
  } catch {
    return [];
  }
}

export interface DoctorContext {
  repo: string;
  root: string;
  nodeVersion: string;
}

function sourceChecks(source: SourceKind, root: string): DoctorCheck[] {
  const add = installer(root);
  const v = (n: string) => packageVersion(root, n);
  const out: DoctorCheck[] = [];
  const need = (pkg: string, spec: string, why: string): string | null => {
    const ver = v(pkg);
    if (!ver) out.push({ name: `${source}: ${pkg}`, status: 'fail', detail: `not installed; ${why}`, fix: `${add} ${pkg}@${spec}` });
    return ver;
  };
  const same = (pkg: string, ver: string | null, base: string, baseVer: string) => {
    if (!ver) return;
    if (ver === baseVer) out.push({ name: `${source}: ${pkg}`, status: 'pass', detail: `${ver} (same as ${base})` });
    else out.push({ name: `${source}: ${pkg}`, status: 'fail', detail: `${ver}, but ${base} is ${baseVer}; they must be the same version`, fix: `${add} ${pkg}@${baseVer}` });
  };
  switch (source) {
    case 'react': {
      const r = need('react', '^19', 'the react adapter renders the original with it');
      const d = need('react-dom', r ?? '^19', 'the react adapter mounts with react-dom/client');
      if (r) {
        if (major(r) >= 19) out.push({ name: 'react: react', status: 'pass', detail: r });
        else out.push({ name: 'react: react', status: 'fail', detail: `${r}; version 19 or newer is required`, fix: `${add} react@^19 react-dom@^19` });
        same('react-dom', d, 'react', r);
      }
      break;
    }
    case 'vue': {
      const x = need('vue', '^3', 'the vue adapter mounts the original with it');
      const c = need('@vue/compiler-sfc', x ?? '^3', 'needed to compile .vue files');
      if (x) {
        if (major(x) === 3) out.push({ name: 'vue: vue', status: 'pass', detail: x });
        else out.push({ name: 'vue: vue', status: 'fail', detail: `${x}; only Vue 3 is supported`, fix: `${add} vue@^3 @vue/compiler-sfc@^3` });
        same('@vue/compiler-sfc', c, 'vue', x);
      }
      break;
    }
    case 'svelte': {
      const x = need('svelte', '^5', 'the svelte adapter compiles the original with it');
      if (x) {
        const m = major(x);
        if (m === 5) out.push({ name: 'svelte: svelte', status: 'pass', detail: x });
        else if (m === 4) out.push({ name: 'svelte: svelte', status: 'warn', detail: `${x}; Svelte 4 belongs to the svelte4 source (set "source": "svelte4"); the svelte source is Svelte 5`, fix: `${add} svelte@^5` });
        else out.push({ name: 'svelte: svelte', status: 'fail', detail: `${x}; unsupported, Svelte 5 is required`, fix: `${add} svelte@^5` });
      }
      break;
    }
    case 'solid': {
      const x = need('solid-js', '^1', 'the solid adapter renders the original with it');
      if (x) {
        const m = major(x);
        if (m === 1) out.push({ name: 'solid: solid-js', status: 'pass', detail: x });
        else out.push({ name: 'solid: solid-js', status: 'fail', detail: `${x}; the solid source is solid-js 1.x${m === 2 ? ' (solid-js 2 is the experimental solid2 source)' : ''}`, fix: `${add} solid-js@^1 babel-preset-solid@^1` });
      }
      const p = need('babel-preset-solid', '^1', 'compiles Solid JSX');
      if (p) out.push({ name: 'solid: babel-preset-solid', status: major(p) === 1 ? 'pass' : 'fail', detail: major(p) === 1 ? p : `${p}; 1.x is required to match solid-js 1.x`, ...(major(p) === 1 ? {} : { fix: `${add} babel-preset-solid@^1` }) });
      const b = need('@babel/core', '^7', 'runs babel-preset-solid');
      if (b) out.push({ name: 'solid: @babel/core', status: major(b) === 7 ? 'pass' : 'fail', detail: major(b) === 7 ? b : `${b}; Babel 7 is required (babel-preset-solid peers on ^7)`, ...(major(b) === 7 ? {} : { fix: `${add} @babel/core@^7` }) });
      const t = need('@babel/preset-typescript', '^7', 'strips TypeScript from .tsx originals');
      if (t) out.push({ name: 'solid: @babel/preset-typescript', status: 'pass', detail: t });
      break;
    }
    case 'preact': {
      const x = need('preact', '^10', 'the preact adapter renders the original with it');
      if (x) {
        const m = major(x);
        if (m === 10) out.push({ name: 'preact: preact', status: 'pass', detail: x });
        else if (m > 10) out.push({ name: 'preact: preact', status: 'warn', detail: `${x}; only Preact 10 was run` });
        else out.push({ name: 'preact: preact', status: 'fail', detail: `${x}; Preact 10 is required`, fix: `${add} preact@^10` });
      }
      break;
    }
    case 'svelte4': {
      const x = v('svelte4') ?? need('svelte', '^4.2', 'the svelte4 adapter compiles the original with it');
      if (x) {
        if (satisfies(x, '^4.2')) out.push({ name: 'svelte4: svelte', status: 'pass', detail: x });
        else out.push({ name: 'svelte4: svelte', status: 'fail', detail: `${x}; svelte ^4.2 is required for the svelte4 source`, fix: `${add} svelte@^4.2` });
      }
      break;
    }
    case 'solid2': {
      const x = need('solid-js', '^2', 'the solid2 adapter renders the original with it');
      if (x) out.push({ name: 'solid2: solid-js', status: major(x) === 2 ? 'pass' : 'fail', detail: major(x) === 2 ? `${x} (experimental source)` : `${x}; solid-js 2 is required for solid2`, ...(major(x) === 2 ? {} : { fix: `${add} solid-js@^2 @solidjs/web@^2` }) });
      const w = need('@solidjs/web', '^2', 'mounts Solid 2 components');
      if (w) out.push({ name: 'solid2: @solidjs/web', status: major(w) === 2 ? 'pass' : 'fail', detail: w });
      const p = need('babel-preset-solid', '^2.0.0-rc.2', 'compiles Solid 2 JSX');
      if (p) out.push({ name: 'solid2: babel-preset-solid', status: 'warn', detail: `${p}; babel-preset-solid 2.x is release-candidate only, and the event-key rewrite applies` });
      for (const b of ['@babel/core', '@babel/preset-typescript']) {
        const bv = need(b, '^7', 'runs babel-preset-solid');
        if (bv) out.push({ name: `solid2: ${b}`, status: 'pass', detail: bv });
      }
      break;
    }
    case 'angular': {
      const core = need('@angular/core', 'latest', 'the angular adapter bootstraps the original with it');
      for (const pkg of ['@angular/compiler', '@angular/compiler-cli', '@angular/platform-browser']) {
        const pv = need(pkg, core ?? 'latest', 'needed to compile and mount Angular components');
        if (core) same(pkg, pv, '@angular/core', core);
      }
      if (core) out.push({ name: 'angular: @angular/core', status: 'pass', detail: core });
      const cliDir = packageDir(root, '@angular/compiler-cli');
      const tsRange: string | undefined = cliDir ? readJson(path.join(cliDir, 'package.json'))?.peerDependencies?.typescript : undefined;
      const ts = v('typescript');
      if (!ts) out.push({ name: 'angular: typescript', status: 'fail', detail: 'not installed; @angular/compiler-cli needs it', fix: `${add} typescript${tsRange ? `@"${tsRange}"` : ''}` });
      else if (!tsRange) out.push({ name: 'angular: typescript', status: cliDir ? 'pass' : 'skip', detail: cliDir ? `${ts} (compiler-cli declares no typescript range)` : `${ts}; range unknown until @angular/compiler-cli is installed` });
      else if (satisfies(ts, tsRange)) out.push({ name: 'angular: typescript', status: 'pass', detail: `${ts} satisfies compiler-cli's ${tsRange}` });
      else out.push({ name: 'angular: typescript', status: 'fail', detail: `${ts} is outside compiler-cli's required range ${tsRange}`, fix: `${add} typescript@"${tsRange}"` });
      const z = v('zone.js');
      out.push({ name: 'angular: zone.js', status: 'skip', detail: z ? `${z} installed (optional; only needed by zone-based components)` : 'not installed (optional; only needed by zone-based components)' });
      break;
    }
    case 'vanilla':
    case 'custom':
      out.push({ name: `${source}`, status: 'pass', detail: source === 'custom' ? 'nothing extra to install; the unit names its own adapter module' : 'nothing extra to install' });
      break;
  }
  return out;
}

export function runDoctor(ctx: DoctorContext): { checks: DoctorCheck[]; sources: { source: SourceKind; from: 'units' | 'dependencies' | null }[] } {
  const checks: DoctorCheck[] = [];
  const { repo, root } = ctx;
  const add = installer(root);

  const nodeOk = satisfies(ctx.nodeVersion, NODE_RANGE);
  checks.push({ name: 'node', status: nodeOk ? 'pass' : 'fail', detail: `${ctx.nodeVersion} (needs ${NODE_RANGE})`, ...(nodeOk ? {} : { fix: 'nvm install 22 && nvm use 22' }) });

  const hasRoot = fs.existsSync(path.join(root, 'package.json')) || fs.existsSync(path.join(root, 'node_modules'));
  checks.push({ name: 'project', status: hasRoot ? 'pass' : 'fail', detail: hasRoot ? root : `no package.json or node_modules at or above ${repo}`, ...(hasRoot ? {} : { fix: `cd ${repo} && npm init -y` }) });

  const oct = packageVersion(root, 'octane');
  checks.push(oct ? { name: 'octane', status: 'pass', detail: oct } : { name: 'octane', status: 'fail', detail: 'not installed; ports compile and run against it', fix: `${add} octane` });
  const tsrx = packageVersion(root, '@tsrx/oxc');
  checks.push(tsrx ? { name: '@tsrx/oxc', status: 'pass', detail: tsrx } : { name: '@tsrx/oxc', status: 'fail', detail: 'not installed; the Octane compiler check needs it', fix: `${add} @tsrx/oxc` });

  const copies = findCopies(root, 'octane');
  if (copies.length > 1) {
    checks.push({
      name: 'octane copies',
      status: 'fail',
      detail: `${copies.length} copies: ${copies.map((c) => `${path.relative(root, c.dir) || '.'}@${c.version ?? '?'}`).join(', ')}; hooks and context are per runtime instance, so a port can break quietly`,
      fix: 'npm dedupe',
    });
  } else checks.push({ name: 'octane copies', status: copies.length ? 'pass' : 'skip', detail: copies.length ? 'one copy' : 'octane not found under node_modules' });

  // Which sources are present: from units, or (no units yet) from package.json dependencies.
  const { units, broken } = scanUnits(repo);
  const fromUnits = new Set(units.map((u) => u.config.source));
  const fromDeps = new Set<SourceKind>();
  if (!units.length) {
    const pj = readJson(path.join(root, 'package.json')) ?? {};
    const deps = { ...(pj.dependencies ?? {}), ...(pj.devDependencies ?? {}), ...(pj.peerDependencies ?? {}) };
    for (const [s, dep] of Object.entries(DETECT)) if (dep in deps) fromDeps.add(s as SourceKind);
  }
  const sources = ALL_SOURCES.map((s) => ({ source: s, from: fromUnits.has(s) ? ('units' as const) : fromDeps.has(s) ? ('dependencies' as const) : null }));
  for (const s of sources) {
    if (!s.from) checks.push({ name: s.source, status: 'skip', detail: 'no unit uses this source and it is not a dependency' });
    else {
      // A unit's toolchain lives in the project that holds its original (a nested
      // package.json, as for demo/solid2-counter), which is not always the root.
      const roots = new Set(units.filter((u) => u.config.source === s.source).map((u) => findProjectRoot(path.resolve(u.repo, u.config.original.file))));
      if (!roots.size) roots.add(root);
      for (const r of roots) {
        const found = sourceChecks(s.source, r);
        if (r !== root) for (const c of found) c.detail += ` (in ${path.relative(root, r) || '.'})`;
        checks.push(...found);
      }
    }
  }

  // Unit health.
  for (const b of broken) checks.push({ name: `unit ${path.basename(b.dir)}`, status: 'fail', detail: `unit.json is unusable: ${b.error}`, fix: `$EDITOR ${path.join(b.dir, 'unit.json')}` });
  for (const u of units) {
    const s = readUnitState(u);
    const name = `unit ${s.name}`;
    if (!s.originalExists) checks.push({ name, status: 'fail', detail: `original ${s.original} is missing`, fix: `$EDITOR ${path.join(u.dir, 'unit.json')}` });
    else if (!s.portExists) checks.push({ name, status: 'fail', detail: `port ${s.port} is missing`, fix: `$EDITOR ${s.port}` });
    else if (s.scenariosError) checks.push({ name, status: 'fail', detail: `scenarios.jsonl: ${s.scenariosError}`, fix: `$EDITOR ${path.join(u.dir, 'scenarios.jsonl')}` });
    else if (s.recorded === 0) checks.push({ name, status: 'warn', detail: 'no recording yet', fix: `octane-anything record ${s.name}` });
    else if (s.stale.length) checks.push({ name, status: 'warn', detail: `recording is stale: ${s.stale.join('; ')}`, fix: `octane-anything record ${s.name}` });
    else checks.push({ name, status: 'pass', detail: `${s.recorded} recorded scenario(s), current` });
  }
  return { checks, sources };
}

export const doctor: Command = async (input) => {
  const repo = path.resolve(input.positional[0] ?? process.cwd());
  const root = findProjectRoot(repo);
  const { checks, sources } = runDoctor({ repo, root, nodeVersion: process.versions.node });
  const w = Math.max(...checks.map((c) => c.name.length));
  const lines = checks.map((c) => `${c.status.padEnd(4)}  ${c.name.padEnd(w)}  ${c.detail}`);
  const fixes = [...new Set(checks.filter((c) => c.fix && (c.status === 'fail' || c.status === 'warn')).map((c) => c.fix!))];
  if (fixes.length) lines.push('', 'To fix:', ...fixes.map((f) => `  ${f}`));
  const counts = { pass: 0, fail: 0, warn: 0, skip: 0 } as Record<CheckStatus, number>;
  for (const c of checks) counts[c.status]++;
  lines.push('', `${counts.pass} pass, ${counts.fail} fail, ${counts.warn} warn, ${counts.skip} skip`);
  return { ok: counts.fail === 0, text: lines.join('\n'), data: { repo, root, checks, sources, counts, fixes } };
};
