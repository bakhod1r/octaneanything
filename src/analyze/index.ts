/**
 * `analyze`: static survey of a repo before porting it to Octane.
 *
 * Reads source text only. Executes none of the target's code, needs no network
 * or model, and writes nothing. Parsing uses the TypeScript compiler's parser;
 * .vue/.svelte files are split into script blocks (parsed) and markup (scanned).
 *
 * Readiness rule (per unit, from its worst risk):
 *   any `blocker` -> blocked, else any `high` -> hard,
 *   else any `medium` -> needs-review, else (only `info` or none) -> ready.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import { detectSource } from '../adapters/index.js';
import {
  type FileScan,
  type ImportRec,
  LineMap,
  type RawUnit,
  RiskSink,
  attribute,
  bindingFor,
  isBareThirdParty,
  packageName,
} from './common.js';
import { BINDINGS_OCTANE_VERSION, BINDINGS_TAKEN } from './bindings-data.js';
import {
  type AngularMeta,
  DOCS,
  type ScriptKindName,
  angularClassRisks,
  collectImports,
  fileHasJsx,
  looseOwners,
  findScriptUnits,
  parseScript,
  preactRisks,
  reactRisks,
  solid2BatchedWrites,
  solid2Experimental,
  solid2Remap,
  solidRisks,
  svelte4PropRisks,
  vanillaRisks,
} from './scan-script.js';
import {
  angularTemplateRisks,
  codeOnly,
  splitSfc,
  svelte4MarkupRisks,
  svelte4Remap,
  svelteMarkupRisks,
  svelteScriptRisks,
  vueScriptRisks,
  vueTemplateRisks,
} from './scan-markup.js';
import {
  type AnalyzeOptions,
  type AnalyzeResult,
  type LibraryUse,
  READINESS_LEVELS,
  type Readiness,
  type Recommendation,
  type Risk,
  SOURCE_KINDS,
  type Severity,
  type SourceKind,
  type Unit,
} from './types.js';

export type {
  AnalyzeOptions,
  AnalyzeResult,
  AnalyzeSummary,
  Confidence,
  LibraryUse,
  Readiness,
  Recommendation,
  Risk,
  Severity,
  Skipped,
  SourceKind,
  Unit,
} from './types.js';
export { SOURCE_KINDS, READINESS_LEVELS } from './types.js';

/**
 * A plain .js/.mjs/.cjs file bundles with the JSX loader only when `bridge` will treat it as React,
 * Preact or Solid. A syntax probe with that same loader says whether it can be bundled at all; a unit
 * whose file cannot be is not "ready".
 */
function bundleSyntaxProblem(file: string, text: string): string | undefined {
  if (!/\.[cm]?js$/.test(file)) return undefined;
  const kind = detectSource(file, text);
  const jsx = kind === 'react' || kind === 'preact' || kind === 'solid' || kind === 'solid2';
  try {
    esbuild.transformSync(text, { loader: jsx ? 'jsx' : 'js', sourcefile: file, logLevel: 'silent' });
    return undefined;
  } catch (e) {
    const first = (e as { errors?: { text: string; location?: { line: number } | null }[] }).errors?.[0];
    const why = first ? `${first.text}${first.location ? ` (line ${first.location.line})` : ''}` : (e as Error).message.split('\n')[0];
    return `This file cannot be bundled: ${why}.${jsx ? '' : ` bridge detects it as ${kind ?? 'unknown'}, which does not parse JSX in .js; pass --source react (or preact/solid) or rename it to .jsx.`}`;
  }
}

/** Files larger than this are skipped (generated bundles, fixtures). */
export const MAX_FILE_BYTES = 512 * 1024;
/** Hard cap on files read in one run. */
export const MAX_FILES = 50_000;
/** How many units the summary recommends starting with. */
export const RECOMMEND_COUNT = 5;

const SKIP_DIRS = new Set(['node_modules', 'bower_components', 'dist', 'build', 'out', 'coverage', 'target', 'tmp', 'temp', 'storybook-static']);
const SCRIPT_EXT = /\.(tsx?|jsx?|mjs|cjs|mts|cts)$/;
const SOURCE_EXT = /\.(tsx?|jsx?|mjs|cjs|mts|cts|vue|svelte)$/;
export const DEFAULT_EXCLUDE = ['**/*.test.*', '**/*.spec.*', '**/*.stories.*', '**/__tests__/**', '**/__mocks__/**', '**/*.config.*', '**/*.d.ts', '**/*.d.mts', '**/*.d.cts'];
const RESOLVE_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.mts', '.vue', '.svelte'];

/* --------------------------------------------------------------- globbing */

function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

interface IgnoreRule {
  re: RegExp;
  negate: boolean;
  dirOnly: boolean;
}

/** A reasonable subset of .gitignore: globs, anchored and unanchored, dir-only, negation. */
function parseGitignore(text: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (let raw of text.split(/\r?\n/)) {
    raw = raw.trim();
    if (!raw || raw.startsWith('#')) continue;
    let negate = false;
    if (raw.startsWith('!')) {
      negate = true;
      raw = raw.slice(1);
    }
    let dirOnly = false;
    if (raw.endsWith('/')) {
      dirOnly = true;
      raw = raw.slice(0, -1);
    }
    const anchored = raw.includes('/');
    if (raw.startsWith('/')) raw = raw.slice(1);
    const body = anchored ? raw : `**/${raw}`;
    rules.push({ re: globToRegExp(body), negate, dirOnly });
  }
  return rules;
}

function ignored(rules: IgnoreRule[], rel: string, isDir: boolean): boolean {
  let out = false;
  for (const r of rules) {
    if (r.dirOnly && !isDir) continue;
    if (r.re.test(rel)) out = !r.negate;
  }
  return out;
}

/* ------------------------------------------------------------------ walk */

interface WalkResult {
  files: string[];
  skipped: { file: string; reason: string }[];
}

async function walk(root: string, include: RegExp[] | null, exclude: RegExp[]): Promise<WalkResult> {
  const files: string[] = [];
  const skipped: { file: string; reason: string }[] = [];
  let rules: IgnoreRule[] = [];
  try {
    rules = parseGitignore(await fs.readFile(path.join(root, '.gitignore'), 'utf8'));
  } catch {
    /* no .gitignore */
  }
  const stack: string[] = [''];
  let limitHit = false;
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(path.join(root, dir), { withFileTypes: true });
    } catch (err) {
      skipped.push({ file: dir || '.', reason: `unreadable directory: ${(err as Error).message}` });
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (e.name.startsWith('.') || SKIP_DIRS.has(e.name) || ignored(rules, rel, true)) continue;
        stack.push(rel);
      } else if (e.isFile()) {
        if (!SOURCE_EXT.test(e.name) || e.name.startsWith('.') || ignored(rules, rel, false)) continue;
        if (exclude.some((r) => r.test(rel))) continue;
        if (include && !include.some((r) => r.test(rel))) continue;
        if (files.length >= MAX_FILES) {
          if (!limitHit) skipped.push({ file: rel, reason: `file limit (${MAX_FILES}) reached; this and later files not scanned` });
          limitHit = true;
          continue;
        }
        files.push(rel);
      }
    }
  }
  files.sort();
  return { files, skipped };
}

/* ------------------------------------------------------------ per file */

/** Major version of a dependency range like "^4.2.0", "~5", "4.x", "5.0.0-next.1"; null when absent or ambiguous (">=4", "^4 || ^5", "latest", "workspace:*"). */
export function rangeMajor(range: string): number | null {
  const r = range.trim().replace(/^npm:[^@]+@/, '');
  const m = /^[\^~=v\s]*(\d+)(?:\.(?:\d+|[xX*]))?(?:\.(?:\d+|[xX*]))?(?:[-+][\w.+-]*)?$/.exec(r);
  return m ? Number(m[1]) : null;
}

export interface VersionInfo {
  major: number | null;
  how: 'installed' | 'range' | 'none';
}

/** Major of `pkg` in the scanned repo: node_modules/<pkg>/package.json if present, else the dependency range in package.json. */
async function packageMajor(root: string, pkg: string, deps: Record<string, string>): Promise<VersionInfo> {
  try {
    const v = (JSON.parse(await fs.readFile(path.join(root, 'node_modules', ...pkg.split('/'), 'package.json'), 'utf8')) as { version?: string }).version;
    const m = v ? /^(\d+)\./.exec(v) : null;
    if (m) return { major: Number(m[1]), how: 'installed' };
  } catch {
    /* not installed */
  }
  const range = deps[pkg];
  if (range === undefined) return { major: null, how: 'none' };
  return { major: rangeMajor(range), how: 'range' };
}

interface RepoHints {
  jsx: 'react' | 'solid';
  svelte: VersionInfo;
  solid: VersionInfo;
  /** react imports are really preact (alias config, or preact present and react absent). */
  reactIsPreact: boolean;
  /** package.json lists a UI framework: plain modules are then helpers, not vanilla components. */
  hasFramework: boolean;
}

/**
 * Reliable alias signals only: a package.json dependency/alias/override mapping `react` to preact (or preact/compat),
 * or a bundler/tsconfig mapping `react` to preact/compat in a root config file; or preact present and react absent
 * from the dependencies. Anything subtler (aliases built in code, workspace-level configs) is not detected: the code stays `react`.
 */
async function detectPreactAlias(root: string, pkg: Record<string, unknown>, deps: Record<string, string>): Promise<boolean> {
  const mapsToPreact = (v: unknown) => typeof v === 'string' && /preact/.test(v);
  for (const field of ['alias', 'overrides', 'resolutions'])
    for (const k of ['react', 'react-dom']) if (mapsToPreact((pkg[field] as Record<string, unknown> | undefined)?.[k])) return true;
  for (const k of ['react', 'react-dom']) if (mapsToPreact(deps[k])) return true;
  if ('preact' in deps && !('react' in deps)) return true;
  for (const f of ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'webpack.config.js', 'webpack.config.cjs', 'rollup.config.js', 'rollup.config.mjs', 'esbuild.config.js', 'tsconfig.json', 'jsconfig.json', 'next.config.js', 'next.config.mjs', '.babelrc'])
    try {
      const t = await fs.readFile(path.join(root, f), 'utf8');
      if (/['"]react(-dom)?['"]\s*:\s*\[?\s*['"][^'"]*preact\/compat/.test(t) || /['"]react(-dom)?['"]\s*,\s*['"][^'"]*preact\/compat/.test(t)) return true;
    } catch {
      /* no such file */
    }
  return false;
}

async function repoHints(root: string): Promise<RepoHints> {
  let jsx: 'react' | 'solid' = 'react';
  let pkg: Record<string, unknown> = {};
  let deps: Record<string, string> = {};
  try {
    pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
    // peer ranges only count for a package that is neither a dependency nor a devDependency
    deps = { ...(pkg.peerDependencies as object | undefined), ...(pkg.devDependencies as object | undefined), ...(pkg.dependencies as object | undefined) } as Record<string, string>;
    if ('solid-js' in deps && !('react' in deps)) jsx = 'solid';
  } catch {
    /* none */
  }
  try {
    const tsconfig = await fs.readFile(path.join(root, 'tsconfig.json'), 'utf8');
    if (/"jsxImportSource"\s*:\s*"solid-js"/.test(tsconfig)) jsx = 'solid';
  } catch {
    /* none */
  }
  return { jsx, svelte: await packageMajor(root, 'svelte', deps), solid: await packageMajor(root, 'solid-js', deps), reactIsPreact: await detectPreactAlias(root, pkg, deps), hasFramework: ['react', 'preact', 'vue', 'svelte', 'solid-js', '@angular/core', 'lit', '@builder.io/qwik'].some((k) => k in deps) };
}

function scriptKind(file: string): ScriptKindName {
  if (/\.(tsx)$/.test(file)) return 'tsx';
  if (/\.(ts|mts|cts)$/.test(file)) return 'ts';
  return 'jsx';
}

function detectScriptSource(file: string, text: string, imports: ImportRec[], jsx: () => boolean, hints: RepoHints): SourceKind {
  const mods = imports.map((i) => i.module);
  const solidKind = (): SourceKind => (hints.solid.major === 2 ? 'solid2' : 'solid');
  if (/\.svelte\.(js|ts)$/.test(file)) return 'svelte';
  if (mods.some((m) => m === '@angular/core')) return 'angular';
  const pragma = /@jsxImportSource\s+([\w@/.-]+)/.exec(text.slice(0, 4000))?.[1];
  if (mods.some((m) => m === '@solidjs/web' || m.startsWith('@solidjs/web/'))) return 'solid2';
  if (pragma?.startsWith('solid-js')) return solidKind();
  if (mods.some((m) => m === 'solid-js' || m.startsWith('solid-js/'))) return solidKind();
  if (pragma?.startsWith('preact') || mods.some((m) => m === 'preact' || m.startsWith('preact/') || m.startsWith('@preact/'))) return 'preact';
  if (pragma && /^react/.test(pragma)) return 'react';
  if (/@jsx\s+(React\.createElement|h)\b/.test(text.slice(0, 4000))) return 'react';
  if (mods.some((m) => m === 'react' || m === 'react-dom' || m.startsWith('react/') || m.startsWith('react-dom/'))) return hints.reactIsPreact ? 'preact' : 'react';
  if (mods.includes('vue') && /\bdefineComponent\s*\(/.test(text)) return 'vue';
  if (jsx()) return hints.jsx === 'solid' ? solidKind() : hints.reactIsPreact ? 'preact' : 'react';
  return 'vanilla';
}

interface FileOut extends FileScan {
  source: SourceKind;
  angular: AngularMeta[];
}

async function scanFile(root: string, file: string, text: string, hints: RepoHints, extraSkipped: { file: string; reason: string }[]): Promise<FileOut | { error: string }> {
  const lines = new LineMap(text);
  const sink = new RiskSink(file, lines);

  if (file.endsWith('.vue') || file.endsWith('.svelte')) {
    const isVue = file.endsWith('.vue');
    const svelte4 = !isVue && hints.svelte.major === 4;
    if (svelte4) sink.remap = svelte4Remap;
    const split = splitSfc(text);
    if ('error' in split) return { error: split.error };
    const imports: ImportRec[] = [];
    let setup = false;
    for (const s of split.scripts) {
      const lang = /\blang\s*=\s*["'](ts|tsx|typescript)["']/.test(s.attrs) ? (/tsx/.test(s.attrs) ? 'tsx' : 'ts') : 'jsx';
      const parsed = parseScript(file, s.body, lang);
      const lineOffset = lines.line(s.start) - 1;
      if ('error' in parsed) return { error: `<script>: ${parsed.error.replace(/line (\d+)/, (_m, n: string) => `line ${Number(n) + lineOffset}`)}` };
      imports.push(...collectImports(parsed.sf, lineOffset));
      const code = codeOnly(s.body);
      if (isVue) {
        const isSetup = /\bsetup\b/.test(s.attrs);
        setup ||= isSetup;
        vueScriptRisks(s.body, isSetup || /\bsetup\s*\(/.test(code), s.start, sink);
      } else {
        svelteScriptRisks(code, s.start, sink);
        if (svelte4) svelte4PropRisks(parsed.sf, s.start, sink);
      }
    }
    if (isVue) vueTemplateRisks(split.markup, sink);
    else {
      svelteMarkupRisks(split.markup, sink);
      if (svelte4) svelte4MarkupRisks(split.markup, sink);
    }
    const firstTag = /<(template|script)\b/.exec(text);
    const unit: RawUnit = {
      export: 'default',
      local: '',
      source: isVue ? 'vue' : svelte4 ? 'svelte4' : 'svelte',
      line: firstTag ? lines.line(firstTag.index) : 1,
      confidence: 'high',
      kind: isVue ? (setup ? 'sfc (script setup)' : 'sfc') : 'sfc',
      start: 0,
      end: text.length + 1,
      risks: [],
    };
    const loose = attribute([unit], sink.items);
    return { file, source: unit.source, units: [unit], looseRisks: loose, imports, ngDeclared: [], angular: [] };
  }

  const parsed = parseScript(file, text, scriptKind(file));
  if ('error' in parsed) return { error: parsed.error };
  const { sf } = parsed;
  const imports = collectImports(sf);
  const source = detectScriptSource(file, text, imports, () => fileHasJsx(sf), hints);
  const found = findScriptUnits({ sf, source, lineOffset: 0, offsetBase: 0 });
  const units = found.units;
  switch (source) {
    case 'react':
      reactRisks(sf, imports, units, sink);
      break;
    case 'solid':
      solidRisks(sf, imports, units, sink);
      break;
    case 'solid2':
      sink.remap = solid2Remap;
      solidRisks(sf, imports, units, sink);
      sink.remap = null;
      solid2BatchedWrites(sf, imports, sink);
      solid2Experimental(units, sink);
      break;
    case 'preact': {
      const mods = imports.map((i) => i.module);
      const compat = mods.some((m) => m === 'preact/compat' || m === 'react' || m === 'react-dom' || m.startsWith('react/') || m.startsWith('react-dom/'));
      preactRisks(sf, imports, units, sink, compat);
      if (!mods.some((m) => m === 'preact' || m.startsWith('preact/') || m.startsWith('@preact/')))
        for (const u of units)
          sink.add('preact-aliased-react', 'info', 'This file imports react, which this repository aliases to preact/compat: it is reported as preact (onChange fires per keystroke like React; a controlled input that rejects an edit keeps the typed text). Detection covers package.json aliases/overrides, root bundler/tsconfig alias entries, and "preact installed, react absent".', u.start - sink.offsetBase);
      break;
    }
    case 'angular': {
      angularClassRisks(sf, imports, sink);
      for (const meta of found.angular) {
        if (meta.template) angularTemplateRisks(meta.template.text, meta.template.offset, sink, '');
        if (meta.onPush)
          sink.add('angular-onpush', 'medium', 'ChangeDetectionStrategy.OnPush: the original skips re-render on mutated inputs; a hooks port re-renders on every parent render. Record mutation cases.', meta.start);
      }
      break;
    }
    case 'vue':
      vueScriptRisks(text, /\bsetup\s*\(/.test(text), 0, sink);
      break;
    case 'svelte':
      svelteScriptRisks(codeOnly(text), 0, sink);
      break;
    case 'vanilla':
      vanillaRisks(sf, sink);
      break;
  }
  const bundleProblem = bundleSyntaxProblem(file, text);
  if (bundleProblem) for (const u of units) sink.add('cannot-bundle', 'blocker', bundleProblem, u.start - sink.offsetBase);
  const loose = attribute(units, sink.items, looseOwners(sf, units, 0));

  // Angular external templates and styles: read (bounded), scan, attribute to the component.
  if (source === 'angular') {
    for (const meta of found.angular) {
      const unit = units.find((u) => u.start === meta.start);
      if (!unit) continue;
      const add = (r: Risk) => unit.risks.push(r);
      if (meta.templateUrl || meta.styleUrls.length) {
        add({
          code: 'angular-external-template',
          severity: 'info',
          message: `External ${[meta.templateUrl ? `templateUrl ${meta.templateUrl}` : '', meta.styleUrls.length ? `styles ${meta.styleUrls.join(', ')}` : ''].filter(Boolean).join(' and ')}: inline them into the .tsrx component (scoped <style>).`,
          file,
          line: meta.line,
        });
      }
      if (meta.templateUrl) {
        const tplRel = path.posix.normalize(path.posix.join(path.posix.dirname(file), meta.templateUrl));
        try {
          const st = await fs.stat(path.join(root, tplRel));
          if (st.size > MAX_FILE_BYTES) extraSkipped.push({ file: tplRel, reason: `template larger than ${MAX_FILE_BYTES} bytes` });
          else {
            const tpl = await fs.readFile(path.join(root, tplRel), 'utf8');
            const tsink = new RiskSink(tplRel, new LineMap(tpl));
            angularTemplateRisks(tpl, 0, tsink, '');
            for (const { risk } of tsink.items) add(risk);
          }
        } catch {
          extraSkipped.push({ file: tplRel, reason: `templateUrl of ${unit.export} not found` });
        }
      }
    }
  }
  return { file, source, units, looseRisks: loose, imports, ngDeclared: found.ngDeclared, angular: found.angular };
}

/* ------------------------------------------------------------ graph */

function resolveLocal(fromFile: string, spec: string, known: Set<string>): string | null {
  if (!spec.startsWith('.')) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
  const stem = base.replace(/\.(m?js|jsx|cjs)$/, '');
  const candidates = [base, ...RESOLVE_EXT.map((e) => base + e), ...RESOLVE_EXT.map((e) => stem + e), ...RESOLVE_EXT.map((e) => `${base}/index${e}`)];
  for (const c of candidates) if (known.has(c)) return c;
  return null;
}

/** Iterative Tarjan. Emits SCCs dependencies-first. */
function tarjan(ids: string[], edges: Map<string, string[]>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  let counter = 0;
  for (const root of ids) {
    if (index.has(root)) continue;
    const work: { v: string; i: number }[] = [{ v: root, i: 0 }];
    index.set(root, counter);
    low.set(root, counter++);
    stack.push(root);
    onStack.add(root);
    while (work.length > 0) {
      const frame = work[work.length - 1]!;
      const succ = edges.get(frame.v) ?? [];
      if (frame.i < succ.length) {
        const w = succ[frame.i++]!;
        if (!index.has(w)) {
          index.set(w, counter);
          low.set(w, counter++);
          stack.push(w);
          onStack.add(w);
          work.push({ v: w, i: 0 });
        } else if (onStack.has(w)) low.set(frame.v, Math.min(low.get(frame.v)!, index.get(w)!));
      } else {
        work.pop();
        if (work.length > 0) {
          const parent = work[work.length - 1]!.v;
          low.set(parent, Math.min(low.get(parent)!, low.get(frame.v)!));
        }
        if (low.get(frame.v) === index.get(frame.v)) {
          const comp: string[] = [];
          let w: string;
          do {
            w = stack.pop()!;
            onStack.delete(w);
            comp.push(w);
          } while (w !== frame.v);
          out.push(comp.sort());
        }
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------ readiness */

const SEVERITY_RANK: Record<Severity, number> = { blocker: 3, high: 2, medium: 1, info: 0 };

export function readinessOf(risks: readonly Risk[]): Readiness {
  let worst = -1;
  for (const r of risks) worst = Math.max(worst, SEVERITY_RANK[r.severity]);
  return worst === 3 ? 'blocked' : worst === 2 ? 'hard' : worst === 1 ? 'needs-review' : 'ready';
}

function shellQuote(s: string): string {
  return /^[\w@%+=:,./#-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

export function bridgeCommand(repo: string, id: string): string {
  return `octane-anything bridge ${shellQuote(repo)} ${shellQuote(id)}`;
}

/* ------------------------------------------------------------ analyze */

export async function analyze(repoPath: string, options: AnalyzeOptions = {}): Promise<AnalyzeResult> {
  const root = path.resolve(repoPath);
  const st = await fs.stat(root).catch(() => null);
  if (!st || !st.isDirectory()) throw new Error(`analyze: not a directory: ${repoPath}`);

  const include = options.include?.length ? options.include.map(globToRegExp) : null;
  const exclude = (options.exclude ?? DEFAULT_EXCLUDE).map(globToRegExp);
  const hints = await repoHints(root);
  const { files, skipped } = await walk(root, include, exclude);

  const scans: FileOut[] = [];
  const texts = new Map<string, string>();
  let filesScanned = 0;
  for (const file of files) {
    let text: string;
    try {
      const fst = await fs.stat(path.join(root, file));
      if (fst.size > MAX_FILE_BYTES) {
        skipped.push({ file, reason: `larger than ${MAX_FILE_BYTES} bytes (${fst.size})` });
        continue;
      }
      text = await fs.readFile(path.join(root, file), 'utf8');
      texts.set(file, text);
    } catch (err) {
      skipped.push({ file, reason: `unreadable: ${(err as Error).message}` });
      continue;
    }
    filesScanned++;
    if (text.includes('\u0000')) {
      skipped.push({ file, reason: 'binary content' });
      continue;
    }
    try {
      const res = await scanFile(root, file, text, hints, skipped);
      if ('error' in res) skipped.push({ file, reason: `parse failed: ${res.error}` });
      else scans.push(res);
    } catch (err) {
      skipped.push({ file, reason: `analyzer error: ${(err as Error).message}` });
    }
  }

  // Version-dependent source kinds: say so when the major could not be determined (the default kind was kept).
  const unknownNote = (pkg: 'svelte' | 'solid-js', info: VersionInfo, kind: SourceKind, others: string) => {
    if (options.source && options.source !== kind) return;
    const found = info.how === 'none' ? `${pkg} is not in package.json or node_modules` : info.how === 'range' ? `the ${pkg} range in package.json is ambiguous` : `the installed ${pkg} has an unexpected major`;
    fileRisks.push({
      code: `${kind}-version-unknown`,
      severity: 'info',
      message: `${pkg} major version could not be determined (${found}); files were scanned as ${kind} (${others}). Install it (node_modules/${pkg}/package.json) or pin an exact range such as "^4.2.0", then re-run.`,
      file: 'package.json',
      line: 1,
    });
  };
  const fileRisks: Risk[] = [];
  if (![4, 5].includes(hints.svelte.major ?? -1) && scans.some((s) => s.file.endsWith('.svelte') && s.source === 'svelte')) unknownNote('svelte', hints.svelte, 'svelte', 'Svelte 5 rules; Svelte 4 projects need svelte4');
  if (![1, 2].includes(hints.solid.major ?? -1) && scans.some((s) => s.source === 'solid')) unknownNote('solid-js', hints.solid, 'solid', 'Solid 1 rules; Solid 2 projects need solid2');

  // Repo-wide Angular NgModule declarations.
  const ngDeclared = new Set(scans.flatMap((s) => s.ngDeclared));

  const known = new Set(scans.map((s) => s.file));
  const byFile = new Map(scans.map((s) => [s.file, s]));
  const units: Unit[] = [];
  const unitsByFile = new Map<string, Unit[]>();

  for (const s of scans) {
    const libs: LibraryUse[] = [];
    const seenLib = new Set<string>();
    for (const im of s.imports) {
      if (!isBareThirdParty(im.module) || seenLib.has(im.module)) continue;
      seenLib.add(im.module);
      libs.push({ module: im.module, package: packageName(im.module), binding: bindingFor(im.module), line: im.line });
    }
    const kept: Unit[] = [];
    // Export aliases of one declaration (`export { Foo as Bar }`, `export default Foo` beside `export { Foo }`) are
    // one unit: the one whose export name is the local name, listing the others as aliases.
    const aliasesOf = new Map<unknown, string[]>();
    const primaries: typeof s.units = [];
    for (const raw of s.units) {
      const group = s.units.filter((x) => x.start === raw.start && x.end === raw.end && x.source === raw.source);
      const primary = group.find((x) => x.export === x.local) ?? group[0]!;
      if (primary !== raw) continue;
      primaries.push(raw);
      const others = group.filter((x) => x !== raw).map((x) => x.export).filter((n) => n !== raw.export);
      if (others.length) aliasesOf.set(raw, [...new Set(others)].sort());
    }
    for (const raw of primaries) {
      if (options.source && raw.source !== options.source) continue;
      const risks = [...raw.risks, ...s.looseRisks];
      const meta = s.angular.find((m) => m.start === raw.start);
      if (meta && (meta.standalone === false || ngDeclared.has(meta.className)))
        risks.push({ code: 'angular-ngmodule', severity: 'high', message: `${meta.className} is NgModule-declared (not standalone): its template dependencies come from the module's imports/providers, which must be made explicit.`, file: s.file, line: meta.line });
      if (raw.source === 'react')
        for (const lib of libs)
          if (!lib.binding && /react/i.test(lib.package))
            risks.push({ code: 'react-no-binding', severity: 'medium', message: `${lib.module} has no @octanejs binding (catalog ${BINDINGS_TAKEN}); it can only stay in React via <ReactCompat>, or be replaced.`, file: s.file, line: lib.line, docs: DOCS.reactCompat });
      risks.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.line - b.line || a.code.localeCompare(b.code));
      const u: Unit = {
        id: `${s.file}#${raw.export}`,
        file: s.file,
        export: raw.export,
        source: raw.source,
        line: raw.line,
        confidence: raw.confidence,
        kind: raw.kind,
        risks,
        libraries: libs,
        dependsOn: [],
        readiness: readinessOf(risks),
      };
      if (raw.selector) u.selector = raw.selector;
      const aliases = aliasesOf.get(raw);
      if (aliases) u.aliases = aliases;
      kept.push(u);
    }
    // Disambiguate duplicate ids (same export found twice).
    const seenIds = new Set<string>();
    for (const u of kept) {
      if (seenIds.has(u.id)) continue;
      seenIds.add(u.id);
      units.push(u);
      const arr = unitsByFile.get(u.file) ?? [];
      arr.push(u);
      unitsByFile.set(u.file, arr);
    }
    // In a repo built on a UI framework a plain module is a helper (server utils, caches, scripts), not a vanilla
    // component: its module state and global listeners are not component hazards.
    const helperOnly = s.source === 'vanilla' && s.units.length === 0 && (hints.hasFramework || scans.some((x) => x.source !== 'vanilla'));
    if (s.units.length === 0 && !helperOnly && (!options.source || s.source === options.source)) fileRisks.push(...s.looseRisks);
  }

  // Edges: unit -> local units it imports (through barrels up to a few hops).
  const targetsOf = (file: string, names: string[], depth: number, visited: Set<string>): Unit[] => {
    if (visited.has(file) || depth > 6) return [];
    visited.add(file);
    const here = unitsByFile.get(file) ?? [];
    const all = names.includes('*');
    const direct = here.filter((u) => all || names.includes(u.export) || (u.aliases ?? []).some((a) => names.includes(a)));
    if (direct.length > 0 || here.length > 0) return direct;
    const scan = byFile.get(file);
    if (!scan) return [];
    const out: Unit[] = [];
    for (const im of scan.imports) {
      const target = resolveLocal(file, im.module, known);
      if (target) out.push(...targetsOf(target, all ? im.names : im.names.filter((n) => n === '*' || names.includes(n)).concat(im.names.includes('*') ? names : []), depth + 1, visited));
    }
    return out;
  };
  const edges = new Map<string, string[]>();
  for (const [file, fileUnits] of unitsByFile) {
    const scan = byFile.get(file)!;
    const deps = new Set<string>();
    for (const im of scan.imports) {
      const target = resolveLocal(file, im.module, known);
      if (!target || target === file) continue;
      for (const t of targetsOf(target, im.names, 0, new Set())) deps.add(t.id);
    }
    // Same-file edges are per unit: A depends on B when A's own code renders or calls B.
    const text = texts.get(file) ?? '';
    const raws = scan.units;
    for (const u of fileUnits) {
      const own = new Set(deps);
      const ru = raws.find((r) => r.export === u.export);
      if (ru && text) {
        const body = text.slice(ru.start, ru.end);
        for (const v of fileUnits) {
          if (v === u) continue;
          const rv = raws.find((r) => r.export === v.export);
          const name = rv?.local || (v.export !== 'default' ? v.export : '');
          if (name && new RegExp(`<${name}\\b|\\b${name}\\s*\\(`).test(body)) own.add(v.id);
        }
      }
      u.dependsOn = [...own].filter((d) => d !== u.id).sort();
      edges.set(u.id, u.dependsOn);
    }
  }

  const ids = units.map((u) => u.id).sort();
  const sccs = tarjan(ids, edges);
  const order = sccs.flat();
  const cycles = sccs.filter((c) => c.length > 1 || (edges.get(c[0]!) ?? []).includes(c[0]!));
  const inCycle = new Set(cycles.flat());
  const pos = new Map(order.map((id, i) => [id, i]));
  units.sort((a, b) => pos.get(a.id)! - pos.get(b.id)!);

  const bySource = Object.fromEntries(SOURCE_KINDS.map((k) => [k, 0])) as Record<SourceKind, number>;
  const byReadiness = Object.fromEntries(READINESS_LEVELS.map((k) => [k, 0])) as Record<Readiness, number>;
  for (const u of units) {
    bySource[u.source]++;
    byReadiness[u.readiness]++;
  }

  // Recommend: leaf units (no local deps, not in a cycle), easiest readiness first, then graph order.
  const rank: Record<Readiness, number> = { ready: 0, 'needs-review': 1, hard: 2, blocked: 3 };
  const recommended: Recommendation[] = units
    .filter((u) => u.dependsOn.length === 0 && !inCycle.has(u.id) && u.readiness !== 'blocked' && u.confidence !== 'low')
    .sort((a, b) => rank[a.readiness] - rank[b.readiness] || pos.get(a.id)! - pos.get(b.id)!)
    .slice(0, RECOMMEND_COUNT)
    .map((u) => ({ id: u.id, readiness: u.readiness, command: bridgeCommand(root, u.id) }));

  skipped.sort((a, b) => a.file.localeCompare(b.file));
  return {
    repo: root,
    filesScanned,
    units,
    order,
    cycles,
    fileRisks,
    skipped,
    summary: { bySource, byReadiness, recommended },
    bindings: { taken: BINDINGS_TAKEN, octaneVersion: BINDINGS_OCTANE_VERSION },
  };
}

/* ------------------------------------------------------------ report */

function riskLine(r: Risk, indent: string): string[] {
  const out = [`${indent}[${r.severity}] ${r.code}  ${r.file}:${r.line}`, `${indent}  ${r.message}`];
  if (r.docs) out.push(`${indent}  docs: ${r.docs}`);
  return out;
}

export function formatAnalyze(result: AnalyzeResult): string {
  const L: string[] = [];
  const { summary } = result;
  L.push(`octane-anything analyze: ${result.repo}`);
  L.push(`Binding catalog: octane ${result.bindings.octaneVersion}, taken ${result.bindings.taken}`);
  L.push(`Scanned ${result.filesScanned} files, found ${result.units.length} units, skipped ${result.skipped.length}.`);
  const src = SOURCE_KINDS.filter((k) => summary.bySource[k] > 0).map((k) => `${k} ${summary.bySource[k]}`);
  L.push(`By source: ${src.length ? src.join(', ') : 'none'}`);
  L.push(`Readiness: ${READINESS_LEVELS.map((k) => `${k} ${summary.byReadiness[k]}`).join(', ')}`);
  L.push('');

  L.push('Start here (leaf units, easiest first):');
  if (summary.recommended.length === 0) L.push('  none: every unit has local dependencies, sits in a cycle, or is blocked.');
  summary.recommended.forEach((r, i) => {
    L.push(`  ${i + 1}. ${r.id}  [${r.readiness}]`);
    L.push(`     ${r.command}`);
  });
  L.push('');

  L.push('Units, leaf-first:');
  for (const u of result.units) {
    const sel = u.selector ? ` <${u.selector}>` : '';
    L.push(`  ${u.id}  ${u.source} ${u.kind}${sel}  line ${u.line}  ${u.readiness}${u.confidence !== 'high' ? `  (confidence ${u.confidence})` : ''}`);
    if (u.aliases?.length) L.push(`    also exported as: ${u.aliases.join(', ')}`);
    if (u.dependsOn.length) L.push(`    depends on: ${u.dependsOn.join(', ')}`);
    for (const lib of u.libraries) L.push(`    library: ${lib.module} -> ${lib.binding ?? 'no Octane binding'}`);
    for (const r of u.risks) L.push(...riskLine(r, '    '));
  }
  if (result.units.length === 0) L.push('  none');
  L.push('');

  if (result.cycles.length) {
    L.push('Import cycles (port each cycle together):');
    for (const c of result.cycles) L.push(`  ${c.join(' -> ')} -> ${c[0]}`);
    L.push('');
  }
  if (result.fileRisks.length) {
    L.push('Risks in files without a unit (entry points, helpers):');
    for (const r of result.fileRisks) L.push(...riskLine(r, '  '));
    L.push('');
  }
  if (result.skipped.length) {
    L.push('Skipped:');
    for (const s of result.skipped) L.push(`  ${s.file}: ${s.reason}`);
    L.push('');
  }
  L.push('Readiness: any blocker -> blocked; else any high -> hard; else any medium -> needs-review; else ready.');
  return L.join('\n');
}
