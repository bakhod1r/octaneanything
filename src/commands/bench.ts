// bench <unit>: measured numbers for original vs port under jsdom.
// Sizes: the component alone, minified and gzipped, with framework packages excluded
// (left as imports) and included (bundled, browser conditions, NODE_ENV=production).
// Timings: mount and per-step update over the recorded scenarios, in one child
// process per side, run sequentially (original first, then port), warm-up discarded.
// jsdom timings say nothing about browser paint, layout or real-device speed.
import fs from 'node:fs';
import { safeWrite } from '../fsafe.js';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import type { Command } from './index.js';
import type { Scenario, Step } from '../types.js';
import { bundleContext, bundleUnitSide, portPropMap, type Side } from '../runner/run.js';
import { octaneAdapter, sourceAdapter } from '../adapters/index.js';
import { usesAdvance } from '../scenario.js';
import { locateUnit, readRecording, readScenarios, UsageError, type Unit } from '../unit.js';

export const DISCLAIMER =
  'jsdom timings are not browser performance: no layout, paint, compositing or real event loop pressure was measured, and they say nothing about speed on real devices. Both sides ran their development builds (as recorded).';

export interface Stats {
  n: number;
  median: number;
  min: number;
  max: number;
  p10: number;
  p90: number;
}

export function stats(xs: number[]): Stats | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => {
    const i = (s.length - 1) * p;
    const lo = Math.floor(i);
    const hi = Math.ceil(i);
    return s[lo]! + (s[hi]! - s[lo]!) * (i - lo);
  };
  const r = (x: number) => Math.round(x * 1000) / 1000;
  return { n: s.length, median: r(q(0.5)), min: r(s[0]!), max: r(s[s.length - 1]!), p10: r(q(0.1)), p90: r(q(0.9)) };
}

export type Verdict = { kind: 'none'; reason: string } | { kind: 'faster' | 'slower'; ratio: number; reason: string };

/** Fewest samples per side before any faster/slower verdict. */
export const MIN_SAMPLES = 5;
/** A side whose p10..p90 spread exceeds this multiple of its median is too noisy for a verdict. */
export const MAX_RELATIVE_SPREAD = 1.5;

/** "faster"/"slower" only when the p10..p90 ranges do not overlap; otherwise no verdict. */
export function compare(original: Stats | null, port: Stats | null): Verdict {
  if (!original || !port) return { kind: 'none', reason: 'not measured on both sides' };
  if (original.n < MIN_SAMPLES || port.n < MIN_SAMPLES) return { kind: 'none', reason: `too few samples: ${Math.min(original.n, port.n)} per side, at least ${MIN_SAMPLES} are needed (use --iterations ${MIN_SAMPLES} or more)` };
  const noisy = (x: Stats) => x.median > 0 && (x.p90 - x.p10) / x.median > MAX_RELATIVE_SPREAD;
  if (noisy(original) || noisy(port)) return { kind: 'none', reason: `too noisy: a p10..p90 spread wider than ${MAX_RELATIVE_SPREAD}x the median` };
  if (port.p90 < original.p10) return { kind: 'faster', ratio: port.median / original.median, reason: 'port p90 below original p10' };
  if (port.p10 > original.p90) return { kind: 'slower', ratio: port.median / original.median, reason: 'port p10 above original p90' };
  return { kind: 'none', reason: 'spreads (p10..p90) overlap: no faster/slower verdict' };
}

// ------------------------------------------------------------------ sizes

export interface SizeResult {
  /** Framework packages left as imports: the component's own code only. */
  excluded: { minified: number; gzip: number } | { error: string };
  /** Framework packages bundled (browser conditions, NODE_ENV=production, tree-shaken). */
  included: { minified: number; gzip: number } | { error: string };
}

const emptyCss: esbuild.Plugin = {
  name: 'bench-css',
  setup(build) {
    build.onResolve({ filter: /\.(css|scss|sass|less|styl)(\?.*)?$/ }, (a) => ({ path: a.path, namespace: 'bench-empty' }));
    build.onLoad({ filter: /.*/, namespace: 'bench-empty' }, () => ({ contents: '', loader: 'js' }));
  },
};

async function sizeOf(u: Unit, side: Side, withFrameworks: boolean): Promise<{ minified: number; gzip: number } | { error: string }> {
  try {
    const ctx = bundleContext(u, side);
    const adapter = side === 'original' ? sourceAdapter(u.config.source) : octaneAdapter;
    const { bundleFrameworks: _b, plugins: extraPlugins, banner: _banner, ...extra } = (adapter.esbuild?.(ctx) ?? {}) as Record<string, unknown> & { plugins?: esbuild.Plugin[] };
    const imp = ctx.exportName === 'default' ? `export { default } from ${JSON.stringify(ctx.file)};` : `export { ${ctx.exportName} } from ${JSON.stringify(ctx.file)};`;
    const options: esbuild.BuildOptions = {
      stdin: { contents: imp, resolveDir: path.dirname(ctx.file), loader: 'js' },
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      write: false,
      minify: true,
      logLevel: 'silent',
      absWorkingDir: ctx.projectRoot,
      define: { 'process.env.NODE_ENV': '"production"' },
      resolveExtensions: side === 'port' ? ['.tsrx', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.json'] : ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.vue', '.svelte', '.json'],
      loader: { '.svg': 'text', '.png': 'dataurl', '.jpg': 'dataurl', '.gif': 'dataurl' },
      ...extra,
      plugins: [emptyCss, ...(await adapter.plugins(ctx)), ...(extraPlugins ?? [])],
    };
    options.minify = true;
    options.define = { ...(options.define ?? {}), 'process.env.NODE_ENV': '"production"' };
    if (withFrameworks) {
      delete options.packages;
      options.conditions = ['browser', 'production', 'import', 'module', 'default'];
    } else options.packages = 'external';
    const r = await esbuild.build(options);
    const code = Buffer.concat((r.outputFiles ?? []).filter((f) => !f.path.endsWith('.map')).map((f) => Buffer.from(f.contents)));
    return { minified: code.length, gzip: zlib.gzipSync(code, { level: 9 }).length };
  } catch (e) {
    const err = e as { errors?: { text: string }[]; message: string };
    return { error: (err.errors?.map((x) => x.text).join('; ') ?? err.message).slice(0, 400) };
  }
}

export async function bundleSizes(u: Unit, side: Side): Promise<SizeResult> {
  return { excluded: await sizeOf(u, side, false), included: await sizeOf(u, side, true) };
}

// ---------------------------------------------------------------- timings

export interface TimingSamples {
  /** Per measured iteration: total mount time over all scenarios (ms). */
  mount: number[];
  /** Per measured iteration: total time of all timed steps (ms). */
  update: number[];
  /** Steps timed per iteration (wait steps are run but not timed). */
  steps: number;
  mounts: number;
  errors: number;
}

interface ChildJob {
  bundle: string;
  scenarios: Scenario[];
  iterations: number;
  warmup: number;
  side: Side;
  hostMode?: 'children' | 'keep';
  propMap?: Record<string, string>;
  random?: 'seeded';
  userFiles?: string[];
  out: string;
}

const SELF = fileURLToPath(import.meta.url);
const CHILD_FLAG = '--octane-anything-bench-child';

export async function timeSide(u: Unit, side: Side, scenarios: Scenario[], iterations: number, warmup: number): Promise<TimingSamples | { error: string }> {
  let bundle;
  try {
    bundle = await bundleUnitSide(u, side);
  } catch (e) {
    return { error: (e as Error).message.split('\n').slice(0, 3).join(' ') };
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-bench-'));
  const job: ChildJob = { bundle: bundle.file, scenarios, iterations, warmup, side, out: path.join(tmp, 'out.json') };
  if (u.config.host) job.hostMode = u.config.host;
  if (u.config.random === 'seeded') { job.random = 'seeded'; job.userFiles = bundle.inputs; }
  if (side === 'port') {
    const pm = portPropMap(u);
    if (pm) job.propMap = pm;
  }
  const jobFile = path.join(tmp, 'job.json');
  fs.writeFileSync(jobFile, JSON.stringify(job));
  const timeout = (u.config.timeoutMs ?? 10_000) * (scenarios.length + 1) * (iterations + warmup) + 60_000;
  const stderr = await new Promise<string>((resolve) => {
    const child = spawn(process.execPath, ['--enable-source-maps', SELF, CHILD_FLAG, jobFile], { cwd: bundleContext(u, side).projectRoot, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, NODE_ENV: 'development' } });
    let err = '';
    child.stderr.on('data', (d) => (err += String(d)));
    const t = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('close', () => {
      clearTimeout(t);
      resolve(err);
    });
  });
  try {
    if (!fs.existsSync(job.out)) return { error: `the ${side} bench run produced no result${stderr ? ': ' + stderr.slice(-500) : ''}` };
    const out = JSON.parse(fs.readFileSync(job.out, 'utf8')) as TimingSamples | { error: string };
    return out;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Child side: install jsdom globals, load the bundle, time mount and steps. */
async function benchChild(jobFile: string): Promise<void> {
  const job = JSON.parse(fs.readFileSync(jobFile, 'utf8')) as ChildJob;
  const write = (v: unknown) => fs.writeFileSync(job.out, JSON.stringify(v));
  try {
    const { installJsdomGlobals } = await import('../runner/jsdom-env.js');
    const { win } = installJsdomGlobals();
    // Framework dev warnings would only add I/O to the timings.
    console.error = console.warn = console.log = () => undefined;
    let errors = 0;
    win.addEventListener('error', (e) => {
      errors++;
      e.preventDefault();
    });
    process.on('unhandledRejection', () => void errors++);
    process.on('uncaughtException', () => void errors++);

    const { createPage } = await import('../runner/page-core.js');
    const mod = (await import(pathToFileURL(job.bundle).href)) as { runtime: { act?(fn: () => unknown): Promise<void>; settle?(): Promise<void> }; component: unknown };
    const runtime = mod.runtime;
    const act = async (fn: () => unknown) => {
      try {
        if (runtime.act) await runtime.act(fn);
        else await fn();
      } catch {
        errors++;
      }
      try {
        await runtime.settle?.();
      } catch {
        errors++;
      }
    };
    const host: Parameters<typeof createPage>[0] = { win, act, error: () => void errors++, drain: () => ({ console: [], errors: [] }), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
    if (job.hostMode) host.hostMode = job.hostMode;
    host.side = job.side;
    if (job.propMap) host.propMap = job.propMap;
    let resetRandom = (): void => {};
    if (job.random === 'seeded') {
      const { installSeededRandom } = await import('../runner/seeded-random.js');
      const { createTimerCallerChecker } = await import('../runner/frames.js');
      const isMine = createTimerCallerChecker(job.userFiles ?? [], ['/commands/bench.js', '/runner/seeded-random.js']);
      resetRandom = installSeededRandom(win, () => isMine(new Error().stack ?? ''));
    }
    const page = createPage(host);
    const mount: number[] = [];
    const update: number[] = [];
    let steps = 0;
    for (let it = 0; it < job.warmup + job.iterations; it++) {
      let m = 0;
      let s = 0;
      steps = 0;
      for (const sc of job.scenarios) {
        const { container, ctx } = page.begin();
        resetRandom();
        let t = performance.now();
        await page.mount(runtime as never, mod.component, ctx, container, sc.props);
        m += performance.now() - t;
        for (const step of sc.steps as Step[]) {
          if (step.do === 'wait') {
            await page.runStep(step, ctx, container);
            continue;
          }
          t = performance.now();
          await page.runStep(step, ctx, container);
          s += performance.now() - t;
          steps++;
        }
        await act(async () => {
          await ctx.handle?.unmount?.();
        });
        page.end();
      }
      if (it >= job.warmup) {
        mount.push(m);
        update.push(s);
      }
    }
    write({ mount, update, steps, mounts: job.scenarios.length, errors } satisfies TimingSamples);
  } catch (e) {
    write({ error: (e as Error)?.message ?? String(e) });
  }
  process.exit(0);
}

if (process.argv[2] === CHILD_FLAG && process.argv[1] && path.resolve(process.argv[1]) === SELF) void benchChild(process.argv[3]!);

// ---------------------------------------------------------------- command

export interface BenchSide {
  size: SizeResult;
  timing: { mountMs: Stats | null; updateMs: Stats | null; perStepMs: Stats | null; steps: number; scenarios: number; errors: number } | { error: string };
}

export interface BenchReport {
  unit: string;
  disclaimer: string;
  method: Record<string, string | number>;
  original: BenchSide;
  port: BenchSide;
  verdict: { mount: Verdict; update: Verdict };
}

function timingOf(t: TimingSamples | { error: string }): BenchSide['timing'] {
  if ('error' in t) return { error: t.error };
  return {
    mountMs: stats(t.mount),
    updateMs: stats(t.update),
    perStepMs: t.steps ? stats(t.update.map((x) => x / t.steps)) : null,
    steps: t.steps,
    scenarios: t.mounts,
    errors: t.errors,
  };
}

export function buildBenchReport(unit: string, iterations: number, warmup: number, sizes: { original: SizeResult; port: SizeResult }, times: { original: TimingSamples | { error: string }; port: TimingSamples | { error: string } }): BenchReport {
  const o = timingOf(times.original);
  const p = timingOf(times.port);
  const pick = (t: BenchSide['timing'], k: 'mountMs' | 'updateMs') => ('error' in t ? null : t[k]);
  return {
    unit,
    disclaimer: DISCLAIMER,
    method: {
      environment: 'jsdom in Node ' + process.version,
      order: 'original then port, one child process per side, sequential',
      iterations,
      warmupDiscarded: warmup,
      mount: 'sum over recorded scenarios of mount (render + settle) per iteration',
      update: 'sum over all non-wait steps of step time (event dispatch + settle) per iteration; observation/normalization not included',
      spread: 'p10..p90 of per-iteration totals; a verdict is given only when the two ranges do not overlap',
      sizeExcluded: 'component and its local imports only; framework packages left as imports; minified; CSS not counted',
      sizeIncluded: 'component bundled with the packages it imports itself (browser conditions, NODE_ENV=production, tree-shaken); minified; CSS not counted. Only what the component imports is counted: a React component imports react but not react-dom, so the React renderer is NOT in the original figure, while an Octane component imports its runtime including the renderer. Compare with care.',
      gzip: 'zlib level 9',
    },
    original: { size: sizes.original, timing: o },
    port: { size: sizes.port, timing: p },
    verdict: { mount: compare(pick(o, 'mountMs'), pick(p, 'mountMs')), update: compare(pick(o, 'updateMs'), pick(p, 'updateMs')) },
  };
}

const kb = (n: number) => `${(n / 1024).toFixed(1)} KiB`;
function sizeText(s: SizeResult['excluded']): string {
  return 'error' in s ? `not measured (${s.error})` : `${kb(s.minified)} min, ${kb(s.gzip)} gzip`;
}
function statText(s: Stats | null): string {
  return s ? `median ${s.median.toFixed(2)} ms (p10 ${s.p10.toFixed(2)}, p90 ${s.p90.toFixed(2)}, n=${s.n})` : 'not measured';
}
function verdictText(v: Verdict): string {
  return v.kind === 'none' ? `no verdict (${v.reason})` : `port ${v.kind} (median ratio ${v.ratio.toFixed(2)}; ${v.reason})`;
}

export function formatBench(r: BenchReport): string {
  const L: string[] = [`bench ${r.unit}`, ''];
  L.push('Bundle size, framework packages excluded (component code only):');
  L.push(`  original: ${sizeText(r.original.size.excluded)}`, `  port:     ${sizeText(r.port.size.excluded)}`);
  L.push('Bundle size, packages the component imports included (browser, production; a React original does not import react-dom, so its renderer is not counted):');
  L.push(`  original: ${sizeText(r.original.size.included)}`, `  port:     ${sizeText(r.port.size.included)}`);
  L.push('', `Timings under jsdom (${r.method.iterations} iterations, ${r.method.warmupDiscarded} warm-up discarded, per side):`);
  for (const [name, t] of [['original', r.original.timing], ['port', r.port.timing]] as const) {
    if ('error' in t) L.push(`  ${name}: not measured (${t.error})`);
    else {
      L.push(`  ${name} mount, all ${t.scenarios} scenario(s): ${statText(t.mountMs)}`);
      L.push(`  ${name} updates, ${t.steps} step(s): ${statText(t.updateMs)}${t.perStepMs ? `; per step ${t.perStepMs.median.toFixed(3)} ms` : ''}`);
      if (t.errors) L.push(`  ${name}: ${t.errors} error(s) were thrown during the timed runs`);
    }
  }
  L.push(`  mount:   ${verdictText(r.verdict.mount)}`, `  updates: ${verdictText(r.verdict.update)}`);
  L.push('', r.disclaimer);
  return L.join('\n');
}

export const bench: Command = async (input) => {
  const arg = input.positional[0];
  if (!arg) throw new UsageError('missing <unit>');
  const u = locateUnit(arg);
  const n = (k: string, d: number, min: number) => {
    const v = input.flags[k];
    if (v === undefined) return d;
    const x = Number(v);
    if (typeof v !== 'string' || !Number.isInteger(x) || x < min) throw new UsageError(`--${k} needs an integer >= ${min}`);
    return x;
  };
  const iterations = n('iterations', 10, 1);
  const warmup = n('warmup', 3, 0);
  const rec = readRecording(u);
  if (!rec) throw new UsageError(`no recording for ${u.config.name}; run: octane-anything record ${u.config.name}`);
  const scenarios = readScenarios(u).list.filter((s) => rec.results.some((r) => r.name === s.name));
  const timed = scenarios.find(usesAdvance);
  if (timed) throw new UsageError(`bench does not run scenarios with an "advance" step ("${timed.name}"): it measures real mount and update time in a plain jsdom child, and a fake clock would make the timings meaningless. Bench a unit whose scenarios have no advance steps.`);
  const sizes = { original: await bundleSizes(u, 'original'), port: await bundleSizes(u, 'port') };
  const original = await timeSide(u, 'original', scenarios, iterations, warmup);
  const port = await timeSide(u, 'port', scenarios, iterations, warmup);
  const report = buildBenchReport(u.config.name, iterations, warmup, sizes, { original, port });
  const file = path.join(u.dir, 'report', 'bench.json');
  safeWrite(u.repo, file, JSON.stringify(report, null, 2) + '\n');
  const measured = !('error' in report.original.timing) && !('error' in report.port.timing);
  return { ok: measured, text: `${formatBench(report)}\nwrote ${file}`, data: { path: file, ...report } as unknown as Record<string, unknown> };
};
