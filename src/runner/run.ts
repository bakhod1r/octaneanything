// Parent side: bundle a unit's side and run scenarios in a child process.
// React and Octane (or any two frameworks) never share a process.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { Probe, Scenario, ScenarioResult } from '../types.js';
import type { Job } from './child.js';
import { PROGRESS_MARK } from './progress.js';
import { bundleSide, type BundleResult } from '../bundle.js';
import { LEFTOVER_IMPORTS, octaneAdapter, sourceAdapter } from '../adapters/index.js';
import { findProjectRoot } from '../project.js';
import { originalPath, portPath, UsageError, type Unit } from '../unit.js';
import { usesAdvance } from '../scenario.js';
import type { BundleContext } from '../adapters/types.js';

const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'child.js');

export type Side = 'original' | 'port';

export interface SideRun {
  results: ScenarioResult[];
  probe?: Probe;
  bundle: BundleResult;
  /** Port side: source-framework imports attempted at run time (and refused). */
  blocked: string[];
  /** Timers the component's own code created during this run. */
  ownTimers: number;
  /** A scenario that never returned control (set only with stopOnHang): its index in `results` (the last one; later scenarios did not run). */
  hungAt?: number;
  /** With stopOnHang: why the scenario at `hungAt` stalled (zero-delay timer cap, per-scenario timeout) rather than hung. */
  stalledReason?: string;
}

export class RunError extends Error {}

export function bundleContext(u: Unit, side: Side): BundleContext {
  const file = side === 'original' ? originalPath(u) : portPath(u);
  if (!fs.existsSync(file)) throw new RunError(`${side} file not found: ${file}`);
  const ctx: BundleContext = {
    projectRoot: findProjectRoot(file),
    file,
    exportName: side === 'original' ? u.config.original.export : u.config.port.export,
  };
  if (side === 'original' && u.config.adapter) ctx.adapterModule = path.resolve(u.repo, u.config.adapter);
  if (side === 'original' && u.config.shape) ctx.shape = u.config.shape;
  if (side === 'original' && u.config.setup) ctx.setupModule = path.resolve(u.repo, u.config.setup);
  return ctx;
}

/**
 * Opt-in (selftest): reuse a bundle while the entry file's content, side and export are unchanged.
 * Only valid for units whose bundle inputs are that single file.
 */
let bundleCache: Map<string, Promise<BundleResult>> | null = null;
export function useBundleCache(on: boolean): void {
  bundleCache = on ? new Map() : null;
}

export async function bundleUnitSide(u: Unit, side: Side): Promise<BundleResult> {
  if (!bundleCache) return bundleUnitSideUncached(u, side);
  const ctx = bundleContext(u, side);
  const key = [side, ctx.file, ctx.exportName, u.config.source, u.config.shape ?? '', ctx.adapterModule ?? '', createHash('sha256').update(fs.readFileSync(ctx.file)).digest('hex')].join('|');
  let hit = bundleCache.get(key);
  if (!hit) {
    hit = bundleUnitSideUncached(u, side);
    bundleCache.set(key, hit);
    hit.catch(() => bundleCache?.delete(key));
  }
  return hit;
}

/** Cumulative wall time (summed over concurrent calls) spent bundling and in child processes; for selftest timings. */
export const timing = { bundleMs: 0, bundles: 0, childMs: 0, children: 0 };

async function bundleUnitSideUncached(u: Unit, side: Side): Promise<BundleResult> {
  const t0 = Date.now();
  try {
    return await bundleUnitSideRaw(u, side);
  } finally {
    timing.bundleMs += Date.now() - t0;
    timing.bundles++;
  }
}

async function bundleUnitSideRaw(u: Unit, side: Side): Promise<BundleResult> {
  const adapter = side === 'original' ? sourceAdapter(u.config.source) : octaneAdapter;
  try {
    return await bundleSide(adapter, bundleContext(u, side), side);
  } catch (e) {
    const err = e as { errors?: { text: string; location?: { file: string; line: number } | null }[]; message: string };
    const detail = err.errors?.map((x) => `${x.text}${x.location ? ` (${x.location.file}:${x.location.line})` : ''}`).join('\n  ') ?? err.message;
    throw new RunError(`could not bundle the ${side}:\n  ${detail}`);
  }
}

/** Map original-vocabulary prop names to port names (interface map). */
export function portPropMap(u: Unit): Record<string, string> | undefined {
  const m = u.config.interface;
  if (!m) return undefined;
  const out: Record<string, string> = { ...(m.props ?? {}) };
  for (const [event, portName] of Object.entries(m.events ?? {})) {
    out['on' + event[0]!.toUpperCase() + event.slice(1)] = portName;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Octane's scoped-style class (from @tsrx/core: `tsrx-` + 8 hex of a sha256). */
/** Regex source of the ids Octane's useId generates (":r0-in-0:"). */
export const OCTANE_GENERATED_ID = ':r[0-9a-z]+(?:-[A-Za-z0-9]+)*:';
export const PORT_STYLE_CLASS = '^tsrx-[0-9a-f]{8}$';

export interface RunOptions {
  probe?: boolean;
  bundle?: BundleResult;
  /** Port side: let octane/react (ReactCompat) load react. */
  allowCompat?: boolean;
  /** On a hang (the child stops answering for longer than the per-scenario timeout), do not run the scenarios after it. */
  stopOnHang?: boolean;
}

/** Grace added to the per-scenario timeout before the parent kills a child that stopped answering. */
export const HANG_GRACE_MS = 2_000;

/**
 * Port side: Node's permission model. The port may read the tool, the bundle, the
 * project's node_modules and its own source files; it may write only the job's
 * temporary folder; no child processes, workers or addons. It cannot read the
 * recording, the scenarios or the original's source. OCTANE_ANYTHING_NO_PERMISSION=1
 * switches it off (diagnosis only).
 */
const symlinkCache = new Map<string, boolean>();
/** node_modules is a link, or holds linked packages (pnpm, npm link, workspaces). */
function hasSymlinkedModules(nm: string): boolean {
  const hit = symlinkCache.get(nm);
  if (hit !== undefined) return hit;
  let out = false;
  try {
    if (fs.lstatSync(nm).isSymbolicLink()) out = true;
    else {
      for (const e of fs.readdirSync(nm, { withFileTypes: true })) {
        if (e.isSymbolicLink()) { out = true; break; }
        if (e.isDirectory() && e.name.startsWith('@')) {
          if (fs.readdirSync(path.join(nm, e.name), { withFileTypes: true }).some((x) => x.isSymbolicLink())) { out = true; break; }
        }
      }
    }
  } catch {
    out = true;
  }
  symlinkCache.set(nm, out);
  return out;
}

/** Whether the permission model is used for this project (false: symlinked node_modules, or switched off by env). */
export function permissionActive(projectRoot: string): boolean {
  return process.env.OCTANE_ANYTHING_NO_PERMISSION !== '1' && !hasSymlinkedModules(path.join(projectRoot, 'node_modules'));
}

/** Node flags for a port child: [] when the model is off. tmp = the job folder (job in, result out). */
export function permissionFlags(opts: { projectRoot: string; bundleFile: string; inputs: string[]; tmp: string }): string[] {
  const { projectRoot, bundleFile, inputs, tmp } = opts;
  // Node's module loader realpaths through symlinked packages in a way the permission
  // model refuses; such layouts (pnpm, links, workspaces) run without it (see docs).
  if (!permissionActive(projectRoot)) return [];
  const toolRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return p;
    }
  };
  const reads = new Set<string>([
    toolRoot,
    real(toolRoot),
    path.dirname(bundleFile),
    real(path.dirname(bundleFile)),
    tmp,
    real(tmp),
    path.join(projectRoot, 'node_modules'),
    real(path.join(projectRoot, 'node_modules')),
    path.join(projectRoot, 'package.json'),
    ...inputs.filter((f) => !/[\\/]node_modules[\\/]/.test(f)).flatMap((f) => [f, real(f)]),
  ]);
  if (process.env.OCTANE_ANYTHING_DEBUG_PERMISSION) process.stderr.write([...reads].join('\n') + '\n');
  return ['--permission', ...[...reads].map((r) => `--allow-fs-read=${r}`), `--allow-fs-write=${tmp}`, `--allow-fs-write=${real(tmp)}`];
}

function permissionArgs(u: Unit, side: Side, bundle: BundleResult, tmp: string): string[] {
  if (side !== 'port') return [];
  return permissionFlags({ projectRoot: bundleContext(u, side).projectRoot, bundleFile: bundle.file, inputs: bundle.inputs, tmp });
}

export async function runSide(u: Unit, side: Side, scenarios: Scenario[], opts: RunOptions = {}): Promise<SideRun> {
  const fake = u.config.clock === 'fake';
  if (!fake) {
    const bad = scenarios.find(usesAdvance);
    if (bad) throw new UsageError(`scenario "${bad.name}" has an "advance" step, which needs a fake clock: add "clock": "fake" to ${u.dir}/unit.json`);
  }
  const bundle = opts.bundle ?? (await bundleUnitSide(u, side));
  const timeoutMs = u.config.timeoutMs ?? 10_000;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-'));
  try {
    const baseJob: Omit<Job, 'scenarios' | 'out'> = {
      bundle: bundle.file,
      timeoutMs,
      mode: opts.probe ? 'probe' : 'run',
      side,
      userFiles: bundle.inputs,
    };
    const job = baseJob as Job;
    if (fake) job.clock = 'fake';
    if (u.config.random === 'seeded') job.random = 'seeded';
    if (opts.stopOnHang) job.stopOnStall = true;
    if (side === 'port') {
      const pm = portPropMap(u);
      if (pm) job.propMap = pm;
      // Octane's own scoped-style class (tsrx-<8 hex>) is residue on the port side only;
      // other frameworks' residue (data-v-*, _ngcontent-*, svelte-*) emitted by a port is compared.
      job.residue = { classes: [PORT_STYLE_CLASS], generatedIds: [OCTANE_GENERATED_ID] };
      job.block = LEFTOVER_IMPORTS.filter((l) => !(opts.allowCompat && l.source === 'react')).map((l) => l.re.source);
    } else {
      const residue = sourceAdapter(u.config.source).residue;
      if (residue) job.residue = residue;
    }
    if (u.config.host) job.hostMode = u.config.host;
    type Out = { results?: ScenarioResult[]; probe?: Probe; crash?: string; blocked?: string[]; ownTimers?: number; stalledAt?: number };
    const spawnOnce = async (list: Scenario[], n: number) => {
      const outFile = path.join(tmp, `out${n}.json`);
      const jobFile = path.join(tmp, `job${n}.json`);
      fs.writeFileSync(jobFile, JSON.stringify({ ...job, scenarios: list, out: outFile }));
      const totalTimeout = timeoutMs * (list.length + 1) + 30_000;
      const tChild = Date.now();
      // Every scenario gets timeoutMs (the child's own timer) plus a grace; a child that is silent longer
      // is stuck in a synchronous loop, which only the parent can end.
      const { code, stderr, hung } = await new Promise<{ code: number | null; stderr: string; hung: number | null }>((resolve) => {
        const child = spawn(process.execPath, [...permissionArgs(u, side, bundle, tmp), '--enable-source-maps', CHILD, jobFile], {
          cwd: bundleContext(u, side).projectRoot,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, NODE_ENV: 'development' },
        });
        let err = '';
        let current: number | null = null;
        let hungAt: number | null = null;
        let watchdog: ReturnType<typeof setTimeout> | undefined;
        let tail = '';
        child.stderr.on('data', (d) => {
          err += String(d);
          if (process.env.OCTANE_ANYTHING_DEBUG_TIMERS) process.stderr.write(d);
        });
        child.stdout.on('data', (d) => {
          tail += String(d);
          const lines = tail.split('\n');
          tail = lines.pop() ?? '';
          for (const l of lines) {
            if (!l.startsWith(PROGRESS_MARK)) continue;
            current = Number(l.slice(PROGRESS_MARK.length));
            clearTimeout(watchdog);
            watchdog = setTimeout(() => {
              hungAt = current;
              child.kill('SIGKILL');
            }, timeoutMs + HANG_GRACE_MS);
          }
        });
        const timer = setTimeout(() => child.kill('SIGKILL'), totalTimeout);
        child.on('close', (c) => {
          clearTimeout(timer);
          clearTimeout(watchdog);
          resolve({ code: c, stderr: err, hung: hungAt });
        });
      });
      timing.childMs += Date.now() - tChild;
      timing.children++;
      return { code, stderr, hung, outFile };
    };
    const hangResult = (sc: Scenario): ScenarioResult => ({
      name: sc.name,
      observations: [],
      fatal: `scenario timed out after ${timeoutMs}ms (possible infinite loop: the run never returned control and was killed)`,
      hung: true,
    });
    let attempt = 0;
    let remaining = scenarios;
    const all: ScenarioResult[] = [];
    let hungAt: number | undefined;
    let stalledReason: string | undefined;
    let out: Out = {};
    for (;;) {
      const { code, stderr, hung, outFile } = await spawnOnce(remaining, attempt++);
      if (hung === null) {
        if (!fs.existsSync(outFile)) {
          throw new RunError(`the ${side} run produced no result (exit ${code}).${stderr ? '\n' + stderr.slice(-2000) : ''}`);
        }
        out = JSON.parse(fs.readFileSync(outFile, 'utf8')) as Out;
        all.push(...(out.results ?? []));
        if (opts.stopOnHang && out.stalledAt !== undefined) {
          hungAt = all.length - 1;
          stalledReason = all[hungAt]?.stalled;
        }
        break;
      }
      if (opts.probe) throw new RunError(`the ${side} run did not return within ${timeoutMs}ms while probing (possible infinite loop)`);
      const partialFile = outFile + '.partial';
      const done = fs.existsSync(partialFile) ? fs.readFileSync(partialFile, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as ScenarioResult) : [];
      all.push(...done);
      const stuck = remaining[done.length];
      if (!stuck) throw new RunError(`the ${side} run was killed after its last scenario (exit ${code}).`);
      all.push(hangResult(stuck));
      if (opts.stopOnHang) {
        hungAt = all.length - 1;
        break;
      }
      remaining = remaining.slice(done.length + 1);
      if (!remaining.length) break;
    }
    if (out.crash) throw new RunError(`the ${side} side crashed while loading: ${out.crash}`);
    const r: SideRun = { results: all, bundle, blocked: out.blocked ?? [], ownTimers: out.ownTimers ?? 0 };
    if (out.probe) r.probe = out.probe;
    if (hungAt !== undefined) r.hungAt = hungAt;
    if (stalledReason) r.stalledReason = stalledReason;
    return r;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
