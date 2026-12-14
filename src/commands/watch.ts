// watch <unit>: re-run diff (or diff then gate with --gate) when the port, a local
// file it imports, the scenarios, the recording, known-diffs or unit.json change.
// Event-driven (fs.watch on the containing directories); polling only as a fallback.
import fs from 'node:fs';
import path from 'node:path';
import type { Command } from './index.js';
import { diffUnit } from './core.js';
import { gateUnit } from './gate.js';
import { bundleUnitSide } from '../runner/run.js';
import { formatDifference } from '../diff.js';
import { locateUnit, portPath, unitFile, UsageError, type Unit } from '../unit.js';

export interface Watcher {
  close(): void;
}
/** Watch these absolute files; call onChange(file) when one may have changed. */
export type WatchFactory = (files: string[], onChange: (file: string) => void) => Watcher;

export interface RunReport {
  ok: boolean;
  text: string;
}

export interface WatchLoopOptions {
  /** Files to watch; asked again after every run (imports can change). */
  inputs: () => Promise<string[]>;
  run: () => Promise<RunReport>;
  watch: WatchFactory;
  print: (s: string) => void;
  /** Clears the screen between runs (pass only on a TTY). */
  clear?: () => void;
  debounceMs?: number;
  signal: AbortSignal;
}

/** Run once, then once per burst of changes; never two runs at a time; changes during a run cause exactly one more run. */
export async function watchLoop(o: WatchLoopOptions): Promise<{ runs: number }> {
  const debounce = o.debounceMs ?? 150;
  let runs = 0;
  let running = null as Promise<void> | null;
  let again = false;
  let timer = null as ReturnType<typeof setTimeout> | null;
  let watcher = null as Watcher | null;
  let watched = '';
  let stopped = false;

  const arm = async () => {
    let files: string[];
    try {
      files = [...new Set(await o.inputs())].sort();
    } catch (e) {
      o.print(`watch: could not list inputs: ${(e as Error).message}`);
      return;
    }
    const key = files.join('\n');
    if (key === watched && watcher) return;
    watcher?.close();
    watched = key;
    watcher = o.watch(files, onChange);
  };

  const runOnce = async () => {
    o.clear?.();
    runs++;
    let r: RunReport;
    try {
      r = await o.run();
    } catch (e) {
      r = { ok: false, text: `error: ${(e as Error).message}` };
    }
    o.print(r.text);
    if (!stopped) await arm();
  };

  const kick = () => {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = (async () => {
      do {
        again = false;
        await runOnce();
      } while (again && !stopped);
      running = null;
    })();
  };

  function onChange(): void {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      kick();
    }, debounce);
  }

  kick();
  await new Promise<void>((resolve) => {
    if (o.signal.aborted) return resolve();
    o.signal.addEventListener('abort', () => resolve(), { once: true });
  });
  stopped = true;
  if (timer) clearTimeout(timer);
  watcher?.close();
  if (running) await running;
  return { runs };
}

/**
 * fs.watch on each file's directory (survives editors that save by rename), filtered to
 * the watched names. Falls back to fs.watchFile (1 s stat polling) for a directory fs.watch
 * cannot watch, or everywhere when OCTANE_ANYTHING_WATCH_POLL=1 (network drives, some containers).
 */
export const fsWatchFactory: WatchFactory = (files, onChange) => {
  const byDir = new Map<string, Set<string>>();
  for (const f of files) {
    const d = path.dirname(f);
    if (!byDir.has(d)) byDir.set(d, new Set());
    byDir.get(d)!.add(path.basename(f));
  }
  const closers: (() => void)[] = [];
  const poll = process.env.OCTANE_ANYTHING_WATCH_POLL === '1';
  for (const [dir, names] of byDir) {
    let ok = false;
    if (!poll) {
      try {
        const w = fs.watch(dir, { persistent: true }, (_ev, name) => {
          // A null name (some platforms) means "something here changed".
          if (name === null || names.has(String(name))) onChange(name === null ? dir : path.join(dir, String(name)));
        });
        w.on('error', () => undefined);
        closers.push(() => w.close());
        ok = true;
      } catch {
        ok = false;
      }
    }
    if (!ok) {
      for (const n of names) {
        const f = path.join(dir, n);
        const l = () => onChange(f);
        fs.watchFile(f, { interval: 1000, persistent: true }, l);
        closers.push(() => fs.unwatchFile(f, l));
      }
    }
  }
  return { close: () => closers.forEach((c) => c()) };
};

/** Files a unit's diff depends on: the port bundle's local inputs plus the unit's own files. */
export async function unitInputs(u: Unit): Promise<string[]> {
  const own = ['scenarios.jsonl', 'recording.jsonl', 'known-diffs.jsonl', 'unit.json'].map((n) => unitFile(u, n));
  let port: string[] = [portPath(u)];
  try {
    port = (await bundleUnitSide(u, 'port')).inputs;
    if (!port.includes(portPath(u))) port.push(portPath(u));
  } catch {
    /* the port does not bundle right now: watch the port file itself */
  }
  return [...own, ...port];
}

const time = () => new Date().toTimeString().slice(0, 8);

/** One compact result: a headline and at most the first difference. */
export async function diffOnce(u: Unit, opts: { gate?: boolean } = {}): Promise<RunReport> {
  // unit.json may have changed: read it again.
  const fresh = locateUnit(u.dir);
  const d = await diffUnit(fresh);
  const lines = [`[${time()}] diff ${fresh.config.name}: ${d.matched}/${d.total} scenarios match${d.ok ? '' : ' (FAIL)'}`];
  if (d.differences[0]) lines.push(formatDifference(d.differences[0]) + (d.differences.length > 1 ? `\n  (+${d.differences.length - 1} more scenario(s) differ)` : ''));
  for (const b of d.blocked.slice(0, 1)) lines.push(`blocked: ${b}`);
  if (d.stale.length) lines.push(`warning: recording is stale (${d.stale[0]}); re-record before trusting this`);
  if (!opts.gate || !d.ok) return { ok: d.ok, text: lines.join('\n') };
  const g = await gateUnit(fresh);
  const word = g.outcome === 'pass' ? 'PASS' : g.outcome === 'not-verified' ? 'NOT VERIFIED' : 'FAIL';
  lines.push(`[${time()}] gate ${fresh.config.name}: ${word}`);
  for (const c of g.checks.filter((c) => c.status !== 'pass').slice(0, 3)) lines.push(`  ${c.name}: ${c.status}: ${c.reason.split('\n')[0]}`);
  return { ok: g.outcome === 'pass', text: lines.join('\n') };
}

export const watch: Command = async (input) => {
  const arg = input.positional[0];
  if (!arg) throw new UsageError('missing <unit>');
  const u = locateUnit(arg);
  const ac = new AbortController();
  const stop = () => ac.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const tty = process.stdout.isTTY === true;
  const debounce = typeof input.flags.debounce === 'string' ? Number(input.flags.debounce) : undefined;
  if (debounce !== undefined && (!Number.isFinite(debounce) || debounce < 0)) throw new UsageError('--debounce needs a non-negative number of milliseconds');
  process.stderr.write(`watching ${u.config.name} (Ctrl-C to stop)\n`);
  const opts: WatchLoopOptions = {
    inputs: () => unitInputs(u),
    run: () => diffOnce(u, { gate: input.flags.gate === true }),
    watch: fsWatchFactory,
    print: (s) => process.stdout.write(s + '\n'),
    signal: ac.signal,
  };
  if (tty) opts.clear = () => process.stdout.write('\x1b[2J\x1b[H');
  if (debounce !== undefined) opts.debounceMs = debounce;
  const r = await watchLoop(opts);
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
  return { ok: true, text: `stopped after ${r.runs} run(s)`, data: { runs: r.runs } };
};
