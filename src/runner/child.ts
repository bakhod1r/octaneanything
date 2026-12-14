// Child process: runs scenarios against ONE side (one framework) under jsdom.
// Invoked as: node child.js <job.json>. Writes results to job.out.
// jsdom globals are installed before the framework bundle is imported.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { VirtualConsole } from 'jsdom';
import { installJsdomGlobals } from './jsdom-env.js';
import type { ConsoleEntry, Observation, Probe, Scenario, ScenarioResult } from '../types.js';
import { setResidue, useStyleDocument, type Residue } from '../normalize.js';
import { setDescriber, serializeValue } from './serialize.js';
import { BLOCK_PREFIX, installBlockHooks } from './block-loader.js';
import { createPage, stepLabel, type Runtime } from './page-core.js';
import { installFakeClock, type FakeClock } from './clock.js';
import { installSeededRandom } from './seeded-random.js';
import { PROGRESS_MARK } from './progress.js';
import { createFrameChecker, createTimerCallerChecker } from './frames.js';

export interface Job {
  bundle: string;
  scenarios: Scenario[];
  timeoutMs: number;
  mode: 'run' | 'probe';
  out: string;
  /** Props renaming applied before mounting (interface map), already resolved. */
  propMap?: Record<string, string>;
  /** Root selector inside the container to compare (Angular host handling). */
  /** When the runtime reports a host element: compare its children (default) or keep it. */
  hostMode?: 'children' | 'keep';
  side?: 'original' | 'port';
  /** Residue rules for this side (original: the source adapter's; port: none). */
  residue?: Residue;
  /** Port side: package specifiers (regex sources) that must not load. */
  block?: string[];
  /** The unit's own source files (absolute): console calls and timers from these are the component's. */
  userFiles?: string[];
  /** "fake": the component's timers and the time are controlled by the runner (`advance` step). */
  clock?: 'fake';
  /** "seeded": Math.random / crypto.randomUUID / crypto.getRandomValues of the component come from a PRNG reset per scenario. */
  random?: 'seeded';
  /** Stop after the first stalled scenario (fuzz): later ones would each cost the same again. */
  stopOnStall?: boolean;
}

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const jobPath = process.argv[2];
if (!jobPath) throw new Error('child: missing job path');
const job: Job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
setResidue(job.residue);
const blockedImports = new Set<string>();

// ---------------------------------------------------------------- jsdom setup
const errorsSink: string[] = [];
/** Error objects already recorded in the current observation (one error seen by two channels counts once). */
let seenErrors = new WeakSet<object>();
function pushError(e: unknown): void {
  if (e && typeof e === 'object') {
    if (seenErrors.has(e)) return;
    seenErrors.add(e);
  }
  const t = errText(e);
  if (t.includes(BLOCK_PREFIX)) blockedImports.add(t.slice(t.indexOf(BLOCK_PREFIX)));
  errorsSink.push(t);
}
const virtualConsole = new VirtualConsole();
virtualConsole.on('jsdomError', (e: Error & { type?: string }) => {
  // "Not implemented" notices (navigation, layout) are environment limits, not behavior.
  if (/Not implemented/i.test(e.message)) return;
  // Uncaught errors in event listeners also reach window 'error'; that path records them.
  if (e.type === 'unhandled-exception') return;
  pushError(e);
});
const { win } = installJsdomGlobals(virtualConsole);
useStyleDocument(win.document as never);


win.addEventListener('error', (e: ErrorEvent) => {
  pushError(e.error ?? e.message);
  e.preventDefault();
});
process.on('unhandledRejection', (r) => pushError(r));
process.on('uncaughtException', (r) => pushError(r));

function errText(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) {
    const name = (e as Error).name || 'Error';
    return `${name}: ${(e as Error).message}`;
  }
  return `Thrown: ${String(e)}`;
}

// ---------------------------------------------------------- console capture
const consoleSink: ConsoleEntry[] = [];
let frameworkNoise = 0;
const realConsole = { error: console.error, warn: console.warn };
/**
 * Is the code that called console/setTimeout the component's own code? The
 * caller is the first frame outside the runner; it is "user code" only when it
 * is one of the unit's own source files (the bundle's local inputs; frames are
 * source-mapped back to them). Frameworks, bundled or not, are never in that
 * list, whatever path their own source maps point at.
 */
const isFrameworkFrame = createFrameChecker(job.userFiles ?? [], ['/runner/child.js', '/runner/clock.js', '/runner/seeded-random.js']);
/** Timer callers the fake clock controls: the unit's own files and non-framework libraries (Radix, ...). */
const isTimerCaller = createTimerCallerChecker(job.userFiles ?? [], ['/runner/child.js', '/runner/clock.js', '/runner/seeded-random.js']);
function formatArgs(args: unknown[]): string {
  if (typeof args[0] === 'string' && /%[sdifoOc]/.test(args[0])) {
    let i = 1;
    const head = (args[0] as string).replace(/%[sdifoOc]/g, (m) => {
      if (m === '%c') { i++; return ''; }
      return i < args.length ? fmt(args[i++]) : m;
    });
    return [head, ...args.slice(i).map(fmt)].join(' ');
  }
  return args.map(fmt).join(' ');
}
function fmt(a: unknown): string {
  if (typeof a === 'string') return a;
  if (a instanceof Error) return `${a.name}: ${a.message}`;
  try { return JSON.stringify(serializeValue(a)); } catch { return String(a); }
}
for (const level of ['error', 'warn'] as const) {
  console[level] = (...args: unknown[]) => {
    const stack = new Error().stack ?? '';
    if (process.env.OCTANE_ANYTHING_DEBUG_TIMERS) process.stderr.write('console: ' + stack + '\n');
    if (isFrameworkFrame(stack)) {
      frameworkNoise++;
      return;
    }
    consoleSink.push({ level, text: formatArgs(args) });
  };
}

// ---------------------------------------------------------------- fake clock
// Installed before the bundle loads and before the timer tracking below wraps it.
let clock: FakeClock | undefined;
if (job.clock === 'fake') {
  clock = installFakeClock(globalThis as unknown as Record<string, unknown>, win as unknown as Record<string, unknown>, () => isTimerCaller(new Error().stack ?? ''));
}

// ------------------------------------------------------------ seeded random
// "random": "seeded": the component's (and its libraries') Math.random, crypto.randomUUID and
// crypto.getRandomValues read one PRNG (mulberry32) that restarts at every scenario, so both sides
// draw the same sequence. The UI framework's own calls keep the real generators.
let resetRandom = (): void => {};
if (job.random === 'seeded') resetRandom = installSeededRandom(win, () => isTimerCaller(new Error().stack ?? ''));

// ------------------------------------------------------------- timer tracking
// Timers created by the component's own code or by libraries it uses (not by the UI framework
// runtime, not by the runner) are tracked per scenario. Whatever is still
// pending after unmount is reported and then cleared, so it cannot fire into
// the next scenario.
const liveTimers = new Map<unknown, 'timeout' | 'interval' | 'frame' | 'idle'>();
/** Timers the component's own code created in the whole job (reported beside the results; not an observation). */
let ownTimersCreated = 0;
{
  const g = globalThis as unknown as Record<string, (...a: unknown[]) => unknown>;
  const wrap = (name: string, clearName: string, kind: 'timeout' | 'interval' | 'frame' | 'idle', once: boolean) => {
    const orig = g[name];
    const origClear = g[clearName];
    if (typeof orig !== 'function') return;
    const wrapped = function (this: unknown, cb: unknown, ...rest: unknown[]) {
      if (typeof cb !== 'function' || !isTimerCaller(new Error().stack ?? '')) return orig.call(this, cb, ...rest);
      let id: unknown;
      const fn = once
        ? (...a: unknown[]) => {
            liveTimers.delete(key(id));
            return (cb as (...x: unknown[]) => unknown)(...a);
          }
        : cb;
      id = orig.call(this, fn, ...rest);
      liveTimers.set(key(id), kind);
      ownTimersCreated++;
      if (process.env.OCTANE_ANYTHING_DEBUG_TIMERS) process.stderr.write(`timer ${kind}: ${new Error().stack}\n`);
      return id;
    };
    const key = (id: unknown) => (id && typeof id === 'object' && Symbol.toPrimitive in (id as object) ? Number(id) : id);
    g[name] = wrapped as never;
    if (typeof origClear === 'function') {
      g[clearName] = function (this: unknown, id: unknown) {
        liveTimers.delete(key(id));
        return origClear.call(this, id);
      } as never;
    }
    if ((win as unknown as Record<string, unknown>)[name] === orig) (win as unknown as Record<string, unknown>)[name] = g[name];
    if ((win as unknown as Record<string, unknown>)[clearName] === origClear) (win as unknown as Record<string, unknown>)[clearName] = g[clearName];
  };
  wrap('setTimeout', 'clearTimeout', 'timeout', true);
  wrap('setInterval', 'clearInterval', 'interval', false);
  wrap('requestAnimationFrame', 'cancelAnimationFrame', 'frame', true);
  wrap('requestIdleCallback', 'cancelIdleCallback', 'idle', true);
}
function clearUserTimers(): number {
  const n = liveTimers.size;
  const g = globalThis as unknown as Record<string, (id: unknown) => void>;
  for (const [id, kind] of liveTimers) {
    if (kind === 'timeout') g.clearTimeout!(id);
    else if (kind === 'interval') g.clearInterval!(id);
    else if (kind === 'frame') g.cancelAnimationFrame!(id);
    else g.cancelIdleCallback?.(id);
  }
  liveTimers.clear();
  return n;
}

// -------------------------------------------------------------------- runner
let runtime: Runtime;
let component: unknown;

async function act(fn: () => unknown): Promise<void> {
  try {
    if (runtime.act) await runtime.act(fn);
    else await fn();
  } catch (e) {
    pushError(e);
  }
  try {
    await runtime.settle?.();
  } catch (e) {
    pushError(e);
  }
}

const sleep = (ms: number) => new Promise<void>((r) => realSetTimeout(r, ms));

/**
 * Step-level act: run fn, settle the framework, then (fake clock only) drain what a library or the
 * component scheduled for "right now": timers due at the current fake time (zero delay, chains
 * included) and one generation of animation-frame callbacks. Nonzero timers never move here.
 */
let stall: string | undefined;

async function actStep(fn: () => unknown): Promise<void> {
  await act(fn);
  if (clock) {
    const problem = await clock.drain((run) => act(run));
    if (problem) { errorsSink.push(problem); stall ??= problem; }
  }
}

const page = createPage({
  win,
  act: actStep,
  error: (msg) => { errorsSink.push(msg); },
  drain: () => {
    const out = { console: consoleSink.splice(0), errors: errorsSink.splice(0) };
    seenErrors = new WeakSet();
    return out;
  },
  sleep,
  ...(clock ? { advance: async (ms: number) => { const problem = await clock!.advance(ms, (run) => act(run)); if (problem) { errorsSink.push(problem); stall ??= problem; } } } : {}),
  hostMode: job.hostMode,
  side: job.side,
  propMap: job.propMap,
});

/** Kept for importers of the old location. */
export { stepLabel };

async function runScenario(sc: Scenario, probe?: Map<string, Probe['elements'][number]>): Promise<ScenarioResult> {
  const { container, ctx } = page.begin();
  clearUserTimers();
  clock?.reset();
  stall = undefined;
  resetRandom();
  errorsSink.length = 0;
  consoleSink.length = 0;
  frameworkNoise = 0;
  const observations: Observation[] = [];
  const collect = () => {
    if (probe) page.collect(container, probe);
  };
  const run = async () => {
    await page.mount(runtime, component, ctx, container, sc.props);
    observations.push(page.observe('mount', container));
    collect();
    for (let i = 0; i < sc.steps.length; i++) {
      const step = sc.steps[i]!;
      const extra = await page.runStep(step, ctx, container);
      const o = page.observe(i, container, stepLabel(step));
      Object.assign(o, extra);
      observations.push(o);
      collect();
    }
  };
  let fatal: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      run(),
      new Promise((_, rej) => { timer = realSetTimeout(() => rej(new Error(`scenario timed out after ${job.timeoutMs}ms`)), job.timeoutMs); }),
    ]);
  } catch (e) {
    fatal = errText(e);
  } finally {
    realClearTimeout(timer);
  }
  // Full teardown between scenarios.
  if (ctx.handle) {
    try { await act(async () => { await ctx.handle?.unmount?.(); }); } catch { /* recorded by act */ }
  }
  // A leak the original does not have is a real difference: count what the
  // component's own code left scheduled after unmount, then clear it.
  const pending = clearUserTimers();
  clock?.reset();
  errorsSink.length = 0;
  consoleSink.length = 0;
  page.end();
  const res: ScenarioResult = { name: sc.name, observations };
  if (pending) res.pendingTimers = pending;
  if (fatal) res.fatal = fatal;
  if (stall) res.stalled = stall;
  else if (fatal && /scenario timed out after/.test(fatal)) res.stalled = fatal;
  if (frameworkNoise) res.frameworkNoise = frameworkNoise;
  return res;
}

async function main(): Promise<void> {
  setDescriber(page.describe);
  if (job.block?.length) {
    installBlockHooks(job.block);
  }
  const mod = (await import(pathToFileURL(job.bundle).href)) as { runtime: Runtime; component: unknown };
  runtime = mod.runtime;
  component = mod.component;
  const results: ScenarioResult[] = [];
  const probe = job.mode === 'probe' ? new Map<string, Probe['elements'][number]>() : undefined;
  const partial = job.out + '.partial';
  let stalledAt: number | undefined;
  for (let i = 0; i < job.scenarios.length; i++) {
    // Progress for the parent's watchdog: a synchronous infinite loop cannot be interrupted from in here.
    fs.writeSync(1, PROGRESS_MARK + i + '\n');
    const res = await runScenario(job.scenarios[i]!, probe);
    results.push(res);
    fs.appendFileSync(partial, JSON.stringify(res) + '\n');
    if (job.stopOnStall && res.stalled) { stalledAt = i; break; }
  }
  const out: Record<string, unknown> = probe ? { results, probe: { elements: [...probe.values()] } } : { results };
  if (blockedImports.size) out.blocked = [...blockedImports];
  out.ownTimers = ownTimersCreated;
  if (stalledAt !== undefined) out.stalledAt = stalledAt;
  fs.writeFileSync(job.out, JSON.stringify(out));
  realConsole.error === console.error; // keep reference
  process.exit(0);
}

main().catch((e) => {
  const res = (e as { resource?: string })?.resource;
  fs.writeFileSync(job.out, JSON.stringify({ crash: errText(e) + (res ? ` (resource: ${res})` : '') + '\n' + ((e as Error)?.stack ?? '') }));
  process.exit(0);
});
