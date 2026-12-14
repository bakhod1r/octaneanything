// Run the project's own tests with recording shims substituted for the testing libraries,
// through the runner's own alias mechanism. Nothing is written into the project: the
// generated config, shims and setup files live in a temp directory.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { packageDir, resolveFromProject } from '../project.js';
import { UsageError } from '../unit.js';
import { literalHint } from './glob.js';
import type { ProjectScan } from './scan.js';
import type { CapturedTest, Runner } from './types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The testing libraries that get a recording shim, and the recorder wrapper for each. */
export const SHIMMED: Record<string, string> = {
  '@testing-library/react': 'wrapRTL',
  '@testing-library/user-event': 'wrapUserEvent',
  '@vue/test-utils': 'wrapVTU',
};

/** Where recorder.cjs lives: beside this module in dist (after the build step) or src. */
export function runtimeDir(): string {
  const candidates = [path.join(HERE, 'runtime'), path.resolve(HERE, '..', '..', 'src', 'from-tests', 'runtime')];
  for (const c of candidates) if (fs.existsSync(path.join(c, 'recorder.cjs'))) return c;
  throw new UsageError(`recorder.cjs not found (looked in ${candidates.join(', ')}). The build must copy src/from-tests/runtime/*.cjs to dist/from-tests/runtime/.`);
}

export interface RunInfo {
  runner: Runner;
  status: number | null;
  tests: number;
  passed: number;
  failed: number;
  failedNames: string[];
  error?: string;
  /** Tail of the runner's output, kept when it ran no tests or exited non-zero. */
  log?: string;
}

export interface CaptureResult {
  runs: RunInfo[];
  captures: CapturedTest[];
  /** `file|test name` of tests that failed under capture. */
  failed: Set<string>;
  /** Libraries that were shimmed. */
  shimmed: string[];
}

const VITEST_CONFIGS = ['vitest.config.ts', 'vitest.config.mts', 'vitest.config.js', 'vitest.config.mjs', 'vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs'];
const JEST_CONFIGS = ['jest.config.js', 'jest.config.cjs', 'jest.config.mjs', 'jest.config.json'];

export function detectRunners(repo: string): Runner[] {
  let pkg: Record<string, Record<string, string>> = {};
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
  } catch {
    // no package.json
  }
  const has = (n: string) => !!(pkg.dependencies?.[n] || pkg.devDependencies?.[n]) || packageDir(repo, n) !== null;
  const out: Runner[] = [];
  if (has('vitest')) out.push('vitest');
  if (has('jest')) out.push('jest');
  return out;
}

function esc(s: string): string {
  return JSON.stringify(s);
}

async function buildCore(gen: string): Promise<string> {
  const ts = path.join(HERE, 'core-entry.ts');
  const entry = fs.existsSync(ts) ? ts : path.join(HERE, 'core-entry.js');
  const outfile = path.join(gen, 'core.cjs');
  await build({ entryPoints: [entry], bundle: true, format: 'cjs', platform: 'node', outfile, logLevel: 'silent', target: 'node22' });
  return outfile;
}

function run(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<{ status: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const add = (d: Buffer) => {
      out = (out + d.toString()).slice(-8000);
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ status: code, out });
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ status: -1, out: String(e) });
    });
  });
}

interface JsonTestResults {
  numTotalTests: number;
  numPassedTests: number;
  numFailedTests: number;
  testResults: { name: string; assertionResults: { ancestorTitles: string[]; title: string; status: string; failureMessages?: string[] }[] }[];
}

function summarize(runner: Runner, status: number | null, jsonFile: string, out: string, failed: Set<string>): RunInfo {
  let res: JsonTestResults;
  try {
    res = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
  } catch {
    return { runner, status, tests: 0, passed: 0, failed: 0, failedNames: [], error: `${runner} produced no result file: ${out.trim().split('\n').slice(-6).join(' | ')}` };
  }
  const failedNames: string[] = [];
  for (const f of res.testResults)
    for (const a of f.assertionResults)
      if (a.status === 'failed') {
        const name = [...a.ancestorTitles, a.title].join(' > ');
        failed.add(`${f.name}|${name}`);
        failedNames.push(`${path.basename(f.name)} > ${name}: ${a.failureMessages?.[0]?.split('\n')[0] ?? ''}`);
      }
  const info: RunInfo = { runner, status, tests: res.numTotalTests, passed: res.numPassedTests, failed: res.numFailedTests, failedNames };
  if (!res.numTotalTests || (status && !res.numFailedTests)) info.log = out.trim().slice(-1500);
  return info;
}

export interface CaptureOptions {
  repo: string;
  scan: ProjectScan;
  runners: Runner[];
  only?: string;
}

export async function capture(o: CaptureOptions): Promise<CaptureResult> {
  const gen = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-from-tests-'));
  try {
    return await captureIn(gen, o);
  } finally {
    if (!process.env.OCTANE_FROM_TESTS_KEEP) fs.rmSync(gen, { recursive: true, force: true });
  }
}

async function captureIn(gen: string, o: CaptureOptions): Promise<CaptureResult> {
  const repo = o.repo;
  const req = createRequire(path.join(repo, 'package.json'));
  const rt = runtimeDir();
  const REC = path.join(rt, 'recorder.cjs');
  const core = await buildCore(gen);
  const indexFile = path.join(gen, 'export-index.json');
  fs.writeFileSync(indexFile, JSON.stringify(o.scan.entries));
  const capFile = path.join(gen, 'captures.jsonl');
  fs.writeFileSync(capFile, '');

  // Shim modules: re-export the real library, wrapped by the recorder.
  const aliases: Record<string, string> = {};
  for (const [spec, wrap] of Object.entries(SHIMMED)) {
    let real: string;
    try {
      real = req.resolve(spec);
    } catch {
      continue;
    }
    const keys = Object.keys(req(real) as object).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== 'default');
    const base = spec.replace(/[@/]/g, '_');
    const isUE = spec === '@testing-library/user-event';
    fs.writeFileSync(
      path.join(gen, base + '.mjs'),
      `import { createRequire } from 'node:module';\nconst r = createRequire(import.meta.url);\nconst rec = r(${esc(REC)});\nconst real = r(${esc(real)});\nconst W = rec.${wrap}(real);\n` +
        (isUE ? 'export default W;\nexport const userEvent = W;\n' : `export const { ${keys.join(', ')} } = W;\nexport default W;\n`),
    );
    fs.writeFileSync(
      path.join(gen, base + '.cjs'),
      `const rec = require(${esc(REC)});\nconst real = require(${esc(real)});\nconst W = rec.${wrap}(real);\n` + (isUE ? 'module.exports = { __esModule: true, default: W, userEvent: W };\n' : 'module.exports = W;\n'),
    );
    aliases[spec] = base;
  }
  if (!Object.keys(aliases).length) throw new UsageError(`none of ${Object.keys(SHIMMED).join(', ')} is installed in ${repo}; there is nothing to record`);

  const env: NodeJS.ProcessEnv = { ...process.env, OCTANE_CORE_CJS: core, OCTANE_CAPTURE_OUT: capFile, OCTANE_EXPORT_INDEX_FILE: indexFile, FORCE_COLOR: '0', CI: '1' };
  const failed = new Set<string>();
  const runs: RunInfo[] = [];
  const hint = o.only ? literalHint(o.only) : '';

  for (const runner of o.runners) {
    if (runner === 'vitest') {
      const vt = packageDir(repo, 'vitest');
      if (!vt) throw new UsageError('--runner vitest: vitest is not installed in the project');
      const cfg = VITEST_CONFIGS.map((f) => path.join(repo, f)).find((f) => fs.existsSync(f));
      const vitestEntry = pathToFileURL(resolveFromProject(repo, 'vitest')).href;
      fs.writeFileSync(
        path.join(gen, 'setup.vitest.mjs'),
        `import { beforeEach, afterEach, vi } from ${esc(vitestEntry)};\nimport { createRequire } from 'node:module';\nconst rec = createRequire(import.meta.url)(${esc(REC)});\nrec.wrapTimerApi(vi);\nbeforeEach((ctx) => { const n = []; for (let t = ctx.task; t; t = t.suite) if (t.name && t !== ctx.task.file) n.unshift(t.name); rec.beforeTest({ file: ctx.task.file.filepath, name: n.join(' > ') }); });\nafterEach(async () => { await rec.flush((p) => import(/* @vite-ignore */ p)); });\n`,
      );
      const aliasList = Object.entries(aliases)
        .map(([s, b]) => `{ find: /^${s.replace(/[/]/g, '\\/')}$/, replacement: ${esc(path.join(gen, b + '.mjs'))} }`)
        .join(', ');
      const jsonOut = path.join(gen, 'vitest-result.json');
      fs.writeFileSync(
        path.join(gen, 'vitest.capture.mjs'),
        `${cfg ? `import user from ${esc(cfg)};` : 'const user = {};'}\n` +
          `const base = typeof user === 'function' ? await user({ mode: 'test', command: 'serve', isSsrBuild: false, isPreview: false }) : await user;\n` +
          `const arr = (x) => (x === undefined ? [] : Array.isArray(x) ? x : [x]);\n` +
          `const a = base?.resolve?.alias;\nconst theirs = Array.isArray(a) ? a : a ? Object.entries(a).map(([find, replacement]) => ({ find, replacement })) : [];\n` +
          `export default { ...base, server: { ...base?.server, fs: { ...base?.server?.fs, strict: false } }, root: ${esc(repo)}, resolve: { ...base?.resolve, alias: [${aliasList}, ...theirs] }, test: { ...base?.test, watch: false, setupFiles: [...arr(base?.test?.setupFiles), ${esc(path.join(gen, 'setup.vitest.mjs'))}], reporters: ['json'], outputFile: ${esc(jsonOut)} } };\n`,
      );
      const r = await run(process.execPath, [path.join(vt, 'vitest.mjs'), 'run', '--config', path.join(gen, 'vitest.capture.mjs'), ...(hint ? [hint] : [])], repo, env, 600_000);
      runs.push(summarize('vitest', r.status, jsonOut, r.out, failed));
    } else {
      const jt = packageDir(repo, 'jest');
      if (!jt) throw new UsageError('--runner jest: jest is not installed in the project');
      const cfg = JEST_CONFIGS.map((f) => path.join(repo, f)).find((f) => fs.existsSync(f));
      let pkgJest = false;
      try {
        pkgJest = !!JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).jest;
      } catch {
        // no package.json
      }
      if (!cfg && fs.existsSync(path.join(repo, 'jest.config.ts'))) throw new UsageError('jest.config.ts is not supported by --from-tests; use a .js/.cjs/.mjs jest config');
      fs.writeFileSync(path.join(gen, 'setup.jest.cjs'), `const rec = require(${esc(REC)});\nrec.wrapTimerApi(jest);\nbeforeEach(() => rec.beforeTest());\nafterEach(async () => { await rec.flush(async (p) => require(p)); });\n`);
      const mapper = Object.entries(aliases)
        .map(([s, b]) => `${esc(`^${s.replace(/[/]/g, '\\/')}$`)}: ${esc(path.join(gen, b + '.cjs'))}`)
        .join(', ');
      const jsonOut = path.join(gen, 'jest-result.json');
      const load = cfg
        ? cfg.endsWith('.json')
          ? `const user = require(${esc(cfg)});`
          : `const m = await import(${esc(pathToFileURL(cfg).href)}); const user = m.default ?? m;`
        : pkgJest
          ? `const user = require(${esc(path.join(repo, 'package.json'))}).jest;`
          : 'const user = {};';
      // A CommonJS wrapper exporting an async function: jest 29 cannot require() a module that awaits at the top level.
      fs.writeFileSync(
        path.join(gen, 'jest.capture.cjs'),
        `module.exports = async () => {\n${load}\nconst base = typeof user === 'function' ? await user() : await user;\n` +
          `return { ...base, rootDir: ${esc(repo)}, moduleNameMapper: { ${mapper}, ...(base.moduleNameMapper ?? {}) }, setupFilesAfterEnv: [...(base.setupFilesAfterEnv ?? []), ${esc(path.join(gen, 'setup.jest.cjs'))}] };\n};\n`,
      );
      const pattern = hint ? [hint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')] : [];
      const r = await run(process.execPath, [path.join(jt, 'bin', 'jest.js'), '--config', path.join(gen, 'jest.capture.cjs'), '--json', '--outputFile', jsonOut, '--runInBand', ...pattern], repo, env, 600_000);
      runs.push(summarize('jest', r.status, jsonOut, r.out, failed));
    }
  }
  const captures = fs
    .readFileSync(capFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as CapturedTest);
  return { runs, captures, failed, shimmed: Object.keys(aliases) };
}
