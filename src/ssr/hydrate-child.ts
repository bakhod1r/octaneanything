// Child process: for each scenario, hydrate the port's server HTML and run the recorded steps,
// then run the same steps on a plain client mount. Same jsdom environment and page core as the
// runner's child (src/runner/child.ts); the difference is "mount from existing HTML".
// Invoked as: node hydrate-child.js <job.json>. Writes { results } to job.out.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { VirtualConsole } from 'jsdom';
import { installJsdomGlobals } from '../runner/jsdom-env.js';
import { installBlockHooks } from '../runner/block-loader.js';
import { blockedIn } from './sandbox.js';
import { createPage, stepLabel, type Runtime } from '../runner/page-core.js';
import { installFakeClock, type FakeClock } from '../runner/clock.js';
import { installSeededRandom } from '../runner/seeded-random.js';
import { createFrameChecker, createTimerCallerChecker } from '../runner/frames.js';
import { serializeValue, setDescriber } from '../runner/serialize.js';
import type { ConsoleEntry, Scenario, ScenarioResult } from '../types.js';
import { HYDRATION_MAX_MS, HYDRATION_POLL_MS, HYDRATION_QUIET_MS, HYDRATION_SETTLE_MS, SUSPENSE_MARKER } from './constants.js';
import type { HydrationRun } from './types.js';

export interface HydrateJob {
  bundle: string;
  scenarios: Scenario[];
  /** Server HTML of the port per scenario name; null when the server render failed. */
  html: Record<string, string | null>;
  propMap?: Record<string, string>;
  hostMode?: 'children' | 'keep';
  timeoutMs: number;
  /** Regex sources of imports that must fail to resolve (the port is always the hydrated side). */
  block?: string[];
  /** The port's own source files (absolute): timers from these are the component's (fake clock). */
  userFiles?: string[];
  /** "fake": the component's timers and the time are controlled by the runner (`advance` steps), as in the runner's child. */
  clock?: 'fake';
  /** "seeded": the component's Math.random / crypto randomness comes from PRNG streams reset per scenario, as in the runner's child. */
  random?: 'seeded';
  out: string;
}
export interface HydrateScenarioOut {
  name: string;
  hydration: HydrationRun;
  hydrated: ScenarioResult | null;
  mounted: ScenarioResult;
}

const job: HydrateJob = JSON.parse(fs.readFileSync(process.argv[2]!, 'utf8'));
// The hydration waits below measure real time: keep the real Date and timers before a fake clock replaces them.
const realNow = Date.now.bind(Date);
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

const blockedImports = new Set<string>();
const errorsSink: string[] = [];
const consoleSink: ConsoleEntry[] = [];
const errText = (e: unknown) => {
  const t = e && typeof e === 'object' && 'message' in e ? `${(e as Error).name || 'Error'}: ${(e as Error).message}` : `Thrown: ${String(e)}`;
  const b = blockedIn(t);
  if (b) blockedImports.add(b);
  return t;
};
const fmt = (a: unknown): string => (typeof a === 'string' ? a : a instanceof Error ? `${a.name}: ${a.message}` : (() => { try { return JSON.stringify(serializeValue(a)); } catch { return String(a); } })());

const virtualConsole = new VirtualConsole();
virtualConsole.on('jsdomError', (e: Error & { type?: string }) => {
  if (/Not implemented/i.test(e.message) || e.type === 'unhandled-exception') return;
  errorsSink.push(errText(e));
});
const { win } = installJsdomGlobals(virtualConsole);
win.addEventListener('error', (e: ErrorEvent) => { errorsSink.push(errText(e.error ?? e.message)); e.preventDefault(); });
process.on('unhandledRejection', (r) => errorsSink.push(errText(r)));
process.on('uncaughtException', (r) => errorsSink.push(errText(r)));
// Every console.error/warn counts: a hydration mismatch is reported there, and it is the signal.
for (const level of ['error', 'warn'] as const) {
  console[level] = (...args: unknown[]) => { const text = args.map(fmt).join(' '); const b = blockedIn(text); if (b) blockedImports.add(b); consoleSink.push({ level, text }); };
}

let runtime: Runtime & { hydrate(container: HTMLElement, props: Record<string, unknown>, component: unknown, onRecoverableError: (e: unknown) => void): unknown };
let component: unknown;

async function act(fn: () => unknown): Promise<void> {
  try { if (runtime.act) await runtime.act(fn); else await fn(); } catch (e) { errorsSink.push(errText(e)); }
  try { await runtime.settle?.(); } catch (e) { errorsSink.push(errText(e)); }
}
const sleep = (ms: number) => new Promise<void>((r) => realSetTimeout(r, ms));

// Fake clock (unit.json "clock": "fake"): installed before the bundle loads, same rules as the runner's child.
const isFrameworkFrame = createFrameChecker(job.userFiles ?? [], ['hydrate-child.', '/runner/clock.js']);
let clock: FakeClock | undefined;
if (job.clock === 'fake') {
  clock = installFakeClock(globalThis as unknown as Record<string, unknown>, win as unknown as Record<string, unknown>, () => !isFrameworkFrame(new Error().stack ?? ''));
}

// Seeded random (unit.json "random": "seeded"): same streams as the runner's child, reset per scenario.
let resetRandom = (): void => {};
if (job.random === 'seeded') {
  const isTimerCaller = createTimerCallerChecker(job.userFiles ?? [], ['hydrate-child.', '/runner/clock.js', '/runner/seeded-random.js']);
  resetRandom = installSeededRandom(win, () => isTimerCaller(new Error().stack ?? ''));
}

const page = createPage({
  win,
  act,
  error: (m) => { errorsSink.push(m); },
  drain: () => ({ console: consoleSink.splice(0), errors: errorsSink.splice(0) }),
  sleep,
  ...(clock ? { advance: async (ms: number) => { const problem = await clock!.advance(ms, (run) => act(run)); if (problem) errorsSink.push(problem); } } : {}),
  hostMode: job.hostMode,
  side: 'port',
  propMap: job.propMap,
});

/** Wait until the container's HTML has been unchanged for HYDRATION_QUIET_MS (and, with Suspense boundaries, at least HYDRATION_SETTLE_MS). */
async function waitQuiet(container: HTMLElement, suspense: boolean): Promise<boolean> {
  const start = realNow();
  let last = container.innerHTML;
  let since = realNow();
  for (;;) {
    await sleep(HYDRATION_POLL_MS);
    const now = realNow();
    const cur = container.innerHTML;
    if (cur !== last) { last = cur; since = now; }
    if (now - start >= (suspense ? HYDRATION_SETTLE_MS : 0) && now - since >= HYDRATION_QUIET_MS) return true;
    if (now - start >= HYDRATION_MAX_MS) return false;
  }
}

const emptyRun = (): HydrationRun => ({ logs: [], recoverable: [], reuse: { serverElements: 0, kept: 0, created: 0 } });

async function runScenario(sc: Scenario, html: string | null): Promise<{ result: ScenarioResult; hydration: HydrationRun }> {
  const { container, ctx } = page.begin();
  clock?.reset();
  resetRandom();
  const hydration = emptyRun();
  const observations: ScenarioResult['observations'] = [];
  let fatal: string | undefined;
  let before: Element[] = [];
  const hydrating = html !== null;
  const run = async () => {
    if (hydrating) {
      container.innerHTML = html!;
      before = Array.from(container.querySelectorAll('*'));
      hydration.reuse.serverElements = before.length;
    }
    consoleSink.length = 0;
    errorsSink.length = 0;
    const rt: Runtime = hydrating
      ? { mount: (c, p, comp) => runtime.hydrate(c, p, comp, (e) => hydration.recoverable.push(errText(e).slice(0, 500))) as ReturnType<Runtime['mount']>, ...(runtime.act ? { act: runtime.act.bind(runtime) } : {}), ...(runtime.settle ? { settle: runtime.settle.bind(runtime) } : {}) }
      : runtime;
    await page.mount(rt, component, ctx, container, sc.props);
    if (hydrating) {
      const settled = await waitQuiet(container, SUSPENSE_MARKER.test(html!));
      if (!settled) hydration.logs.push(`octane-anything: the container kept changing for ${HYDRATION_MAX_MS} ms after hydration`);
      const after = new Set(container.querySelectorAll('*'));
      const beforeSet = new Set(before);
      hydration.reuse.kept = before.filter((n) => after.has(n)).length;
      hydration.reuse.created = Array.from(after).filter((n) => !beforeSet.has(n)).length;
      // Everything the component or framework reported while hydrating belongs to the hydration check, not to the first observation.
      for (const c of consoleSink.splice(0)) hydration.logs.push(`${c.level}: ${c.text}`.slice(0, 600));
      for (const e of errorsSink.splice(0)) hydration.logs.push(`uncaught: ${e}`.slice(0, 600));
    }
    observations.push(page.observe('mount', container));
    for (let i = 0; i < sc.steps.length; i++) {
      const step = sc.steps[i]!;
      const extra = await page.runStep(step, ctx, container);
      const o = page.observe(i, container, stepLabel(step));
      Object.assign(o, extra);
      observations.push(o);
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([run(), new Promise((_, rej) => { timer = realSetTimeout(() => rej(new Error(`scenario timed out after ${job.timeoutMs}ms`)), job.timeoutMs); })]);
  } catch (e) {
    fatal = errText(e);
    if (hydrating) hydration.error = fatal;
  } finally {
    realClearTimeout(timer);
  }
  if (ctx.handle) {
    try { await act(async () => { await ctx.handle?.unmount?.(); }); } catch { /* recorded by act */ }
  }
  clock?.reset();
  errorsSink.length = 0;
  consoleSink.length = 0;
  page.end();
  const result: ScenarioResult = { name: sc.name, observations };
  if (fatal) result.fatal = fatal;
  return { result, hydration };
}

async function main(): Promise<void> {
  setDescriber(page.describe);
  if (job.block?.length) installBlockHooks(job.block);
  const mod = (await import(pathToFileURL(job.bundle).href)) as { runtime: typeof runtime; component: unknown };
  runtime = mod.runtime;
  component = mod.component;
  const results: HydrateScenarioOut[] = [];
  for (const sc of job.scenarios) {
    const html = job.html[sc.name] ?? null;
    const mounted = await runScenario(sc, null);
    if (html === null) {
      results.push({ name: sc.name, hydration: emptyRun(), hydrated: null, mounted: mounted.result });
      continue;
    }
    const hydrated = await runScenario(sc, html);
    results.push({ name: sc.name, hydration: hydrated.hydration, hydrated: hydrated.result, mounted: mounted.result });
  }
  fs.writeFileSync(job.out, JSON.stringify({ results, ...(blockedImports.size ? { blocked: [...blockedImports] } : {}) }));
  process.exit(0);
}

main().catch((e) => {
  fs.writeFileSync(job.out, JSON.stringify({ crash: errText(e) + ((e as { resource?: string })?.resource ? ` (resource: ${(e as { resource?: string }).resource})` : '') + '\n' + ((e as Error)?.stack ?? '') }));
  process.exit(0);
});
