// Child process: render one built server bundle for each scenario. Node, no jsdom.
// Invoked as: node server-child.js <job.json>. Writes { results } to job.out.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { hydrateProps } from '../runner/serialize.js';
import { installBlockHooks } from '../runner/block-loader.js';
import { blockedIn } from './sandbox.js';
import { installSeededRandom } from '../runner/seeded-random.js';
import { createTimerCallerChecker } from '../runner/frames.js';

export interface ServerJob {
  bundle: string;
  scenarios: { name: string; props: Record<string, unknown> }[];
  /** Port side: original prop name -> port prop name (interface map), as the client runner applies it. */
  propMap?: Record<string, string>;
  side: 'original' | 'port';
  timeoutMs: number;
  /** Port side: regex sources of imports that must fail to resolve. */
  block?: string[];
  /** "seeded": the component's Math.random / crypto randomness comes from PRNG streams reset per scenario (same as the client runner). */
  random?: 'seeded';
  /** The bundle and its source files, to tell the component's random calls from the framework's (the server bundle's frames are not source-mapped). */
  userFiles?: string[];
  out: string;
}
export interface ServerResult {
  name: string;
  html?: string;
  error?: string;
  /** The render did not finish in time (a component waiting on data that never arrives). */
  timedOut?: boolean;
}

function mapProps(p: Record<string, unknown>, side: string, propMap?: Record<string, string>): Record<string, unknown> {
  if (side !== 'port') return p;
  const out: Record<string, unknown> = {};
  const put = (k: string, v: unknown) => { out[propMap?.[k] ?? k] = v; };
  for (const [k, v] of Object.entries(p)) {
    if (k === '$events' && v && typeof v === 'object') {
      for (const [ev, fn] of Object.entries(v as Record<string, unknown>)) put('on' + ev[0]!.toUpperCase() + ev.slice(1), fn);
      continue;
    }
    put(k, v);
  }
  return out;
}

async function main(): Promise<void> {
  const job: ServerJob = JSON.parse(fs.readFileSync(process.argv[2]!, 'utf8'));
  const results: ServerResult[] = [];
  let crash: string | undefined;
  let resetRandom = (): void => {};
  const blocked = new Set<string>();
  const note = (t: string) => { const b = blockedIn(t); if (b) blocked.add(b); };
  try {
    if (job.block?.length) installBlockHooks(job.block);
    if (job.random === 'seeded') {
      const isMine = createTimerCallerChecker(job.userFiles ?? [], ['server-child.', '/runner/seeded-random.js']);
      resetRandom = installSeededRandom(globalThis, () => isMine(new Error().stack ?? ''));
    }
    const mod = (await import(pathToFileURL(job.bundle).href)) as { render(p: Record<string, unknown>): Promise<{ html: string }> };
    for (const sc of job.scenarios) {
      resetRandom();
      // Spies become no-op functions on the server; props are fresh per render.
      const props = mapProps(hydrateProps(structuredClone(sc.props), () => {}), job.side, job.propMap);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const r = await Promise.race([
          mod.render(props),
          new Promise<never>((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error(`server render did not finish in ${job.timeoutMs} ms`), { timedOut: true })), job.timeoutMs); }),
        ]);
        results.push({ name: sc.name, html: r.html });
      } catch (e) {
        const err = e as Error & { timedOut?: boolean };
        note(`${err.name}: ${err.message}`);
        results.push({ name: sc.name, error: `${err.name}: ${err.message}`, ...(err.timedOut ? { timedOut: true } : {}) });
      } finally {
        clearTimeout(timer);
      }
    }
  } catch (e) {
    const res = (e as { resource?: string }).resource;
    crash = `${(e as Error).name}: ${(e as Error).message}${res ? ` (resource: ${res})` : ''}`;
    note(crash);
  }
  fs.writeFileSync(job.out, JSON.stringify({ results, ...(crash ? { crash } : {}), ...(blocked.size ? { blocked: [...blocked] } : {}) }));
  process.exit(0);
}

main();
