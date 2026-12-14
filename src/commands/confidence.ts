// confidence <unit>: mutation testing of the port. Would the scenarios catch a bug?
import os from 'node:os';
import type { CheckResult } from '../types.js';
import { locateUnit, UsageError, type Unit } from '../unit.js';
import { confidenceUnit, DEFAULT_MAX, formatReport, pct, writeReport, type ConfidenceOptions, type ConfidenceReport } from '../confidence/run.js';
import type { Command, CommandInput } from './index.js';

function int(v: string | boolean | undefined, name: string, min = 0): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (typeof v !== 'string' || !Number.isFinite(n) || n < min) throw new UsageError(`--${name} needs a number >= ${min}`);
  return Math.floor(n);
}

function list(v: string | boolean | undefined, name: string): string[] | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw new UsageError(`--${name} needs a comma-separated list of operator names`);
  return v.split(',').map((x) => x.trim()).filter(Boolean);
}

export function confidenceOptions(input: CommandInput): ConfidenceOptions {
  const f = input.flags;
  const o: ConfidenceOptions = { fuzz: f.fuzz === true };
  const max = int(f.max, 'max', 1);
  const seed = int(f.seed, 'seed');
  const jobs = int(f.jobs, 'jobs', 1);
  const timeout = int(f.timeout, 'timeout', 1);
  if (max !== undefined) o.max = max;
  if (seed !== undefined) o.seed = seed;
  if (jobs !== undefined) o.jobs = jobs;
  if (timeout !== undefined) o.timeout = timeout;
  const only = list(f.only, 'only');
  const skip = list(f.skip, 'skip');
  if (only) o.only = only;
  if (skip) o.skip = skip;
  if (process.stderr.isTTY) {
    o.progress = (done, total) => {
      process.stderr.write(`\rmutants ${done}/${total}`);
    };
  }
  return o;
}

export const confidence: Command = async (input) => {
  const arg = input.positional[0];
  if (!arg) throw new UsageError('missing <unit>');
  const u = locateUnit(arg);
  const opts = confidenceOptions(input);
  const r = await confidenceUnit(u, opts);
  if (process.stderr.isTTY && opts.progress) process.stderr.write('\r\x1b[K');
  const file = writeReport(u, r);
  const text = formatReport(r) + `\nreport: ${file}`;
  return { ok: r.counts.run > 0, text, data: r as unknown as Record<string, unknown> };
};

/**
 * A gate check for a future `gate --min-confidence <pct>`: pass when the share of valid
 * mutants the recorded scenarios kill reaches `min` (a percentage, 0 to 100). A unit with
 * no valid mutants is skipped, never passed.
 */
export async function confidenceGateCheck(u: Unit, o: { min: number; seed?: number; max?: number; jobs?: number; only?: string[]; skip?: string[] }): Promise<CheckResult> {
  const opts: ConfidenceOptions = { seed: o.seed ?? 1, max: o.max ?? DEFAULT_MAX, write: false };
  if (o.jobs !== undefined) opts.jobs = o.jobs;
  if (o.only) opts.only = o.only;
  if (o.skip) opts.skip = o.skip;
  let r: ConfidenceReport;
  try {
    r = await confidenceUnit(u, opts);
  } catch (e) {
    return { name: 'confidence', status: 'fail', reason: `confidence could not run: ${(e as Error).message}` };
  }
  const c = r.counts;
  const data = { valid: c.valid, run: c.run, killed: c.killed, survived: c.survived, invalid: c.invalid, min: o.min, scorePercent: r.score === null ? -1 : Math.round(r.score * 1000) / 10 };
  if (!c.run || r.score === null) {
    return { name: 'confidence', status: 'skip', reason: `no valid mutants to run (${c.candidates} candidate site(s), ${c.invalid} invalid, ${c.identical} identical); the scenarios' sensitivity was not measured`, data };
  }
  const details = { survivors: r.survivors.slice(0, 10).map((m) => ({ operator: m.operator, at: `${m.file}:${m.line}:${m.col}`, description: m.description, suggestion: m.suggestion })), seed: r.seed };
  const ok = r.score * 100 >= o.min;
  return {
    name: 'confidence',
    status: ok ? 'pass' : 'fail',
    reason: `mutation score ${pct(r.score)} (${c.killed}/${c.killed + c.survived}) ${ok ? 'reaches' : 'is below'} the minimum ${o.min}%${ok ? '' : `; ${c.survived} mutant(s) survived, e.g. ${r.survivors[0] ? `${r.survivors[0].operator} at ${r.survivors[0].file}:${r.survivors[0].line}` : 'none'}`}`,
    data,
    details,
  };
}

export const defaultJobs = () => Math.max(1, Math.floor(os.cpus().length / 2));
