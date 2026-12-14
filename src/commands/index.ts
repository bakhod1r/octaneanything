// Command registry. Each command returns text for humans and data for --json.
import fs from 'node:fs';
import { safeWrite } from '../fsafe.js';
import { acceptedDivergences, locateUnit, readKnownDiffs, readRecording, readScenarios, unitFile, UsageError } from '../unit.js';
import { diffUnit, recordUnit } from './core.js';
import { gateUnit, type GateOptions } from './gate.js';
import { divergenceHint, divergenceLine, type DivergenceName } from '../diff.js';
import { fuzzUnit, minimizeFailures } from '../fuzz.js';
import { formatDifference } from '../diff.js';
import { scenariosToJsonl } from '../scenario.js';
import { selftest } from '../selftest/index.js';
import { bridgeCommand } from './bridge.js';
import { doctor } from './doctor.js';
import { map } from './map.js';
import { next } from './next.js';
import { report } from './report.js';
import { reportHtml } from './report-html.js';
import { watch } from './watch.js';
import { bench } from './bench.js';
import { enable, disable } from './enable.js';
import { ssr } from './ssr.js';
import { fromTests } from './from-tests.js';
import { confidence } from './confidence.js';
import { analyze, formatAnalyze, DEFAULT_EXCLUDE } from '../analyze/index.js';
import { mcp, setRegistry } from '../mcp/index.js';
import type { SourceKind } from '../types.js';

export interface CommandInput {
  positional: string[];
  flags: Record<string, string | boolean>;
}
export interface CommandResult {
  ok: boolean;
  text: string;
  data: Record<string, unknown>;
}
export type Command = (input: CommandInput) => Promise<CommandResult>;

function need(input: CommandInput, i: number, what: string): string {
  const v = input.positional[i];
  if (!v) throw new UsageError(`missing ${what}`);
  return v;
}

export const commands: Record<string, Command> = {
  async record(input) {
    if (input.flags['from-tests'] === true) return fromTests(input);
    const u = locateUnit(need(input, 0, '<unit>'));
    const r = await recordUnit(u, { allowNondeterministic: input.flags['allow-nondeterministic'] === true });
    return { ok: r.ok, text: r.text, data: { recorded: r.recorded, nondeterministic: r.nondeterministic, missingTargets: r.missingTargets, fatal: r.fatal } };
  },
  async diff(input) {
    const u = locateUnit(need(input, 0, '<unit>'));
    const r = await diffUnit(u, { allowCompat: input.flags['allow-compat'] === true });
    return { ok: r.ok, text: r.text, data: { matched: r.matched, total: r.total, differences: r.differences, known: r.known, divergences: r.divergences, stale: r.stale, blocked: r.blocked } };
  },
  async gate(input) {
    const u = locateUnit(need(input, 0, '<unit>'));
    const opts: GateOptions = {
      allowCompat: input.flags['allow-compat'] === true,
      noFuzz: input.flags['no-fuzz'] === true,
    };
    if (input.flags.ssr === true) opts.ssr = true;
    if (input.flags['no-original'] === true) opts.ssrOriginal = false;
    if (input.flags.fresh !== undefined) opts.fresh = num(input.flags.fresh, 'fresh');
    if (input.flags.perturbed !== undefined) opts.perturbed = num(input.flags.perturbed, 'perturbed');
    if (input.flags.seed !== undefined) opts.seed = num(input.flags.seed, 'seed');
    if (input.flags['min-confidence'] !== undefined) {
      const m = Number(input.flags['min-confidence']);
      if (typeof input.flags['min-confidence'] !== 'string' || !Number.isFinite(m) || m < 0 || m > 100) throw new UsageError('--min-confidence needs a percentage from 0 to 100');
      opts.minConfidence = m;
    }
    const akd = input.flags['accept-known-diffs'];
    if (akd !== undefined) {
      if (typeof akd !== 'string' || !/^[0-9a-f]{8,64}$/.test(akd)) throw new UsageError('--accept-known-diffs takes the sha256 (at least 8 hex characters) of known-diffs.jsonl and ssr-known-diffs.jsonl combined, as printed by gate or ssr');
      opts.acceptKnownDiffs = akd;
    }
    const r = await gateUnit(u, opts);
    return { ok: r.ok, text: r.text, data: { outcome: r.outcome, checks: r.checks, seed: r.seed } };
  },
  async selftest(input) {
    const opts: { project?: string; keep?: boolean; only?: string; thorough?: boolean } = { keep: input.flags.keep === true, thorough: input.flags.thorough === true };
    if (typeof input.flags.project === 'string') opts.project = input.flags.project;
    if (typeof input.flags.source === 'string') opts.only = input.flags.source;
    const r = await selftest(opts);
    return { ok: r.ok, text: r.text, data: { rounds: r.rounds.map(({ detail, ...x }) => x), mutation: r.mutation, skipped: r.skipped } };
  },
  async fuzz(input) {
    const u = locateUnit(need(input, 0, '<unit>'));
    const seed = input.flags.seed !== undefined ? num(input.flags.seed, 'seed') : (Date.now() >>> 0);
    const fresh = input.flags.fresh !== undefined ? num(input.flags.fresh, 'fresh') : 50;
    const perturbed = input.flags.perturbed !== undefined ? num(input.flags.perturbed, 'perturbed') : 50;
    const { list } = readScenarios(u);
    const rec = readRecording(u);
    const kd = readKnownDiffs(u);
    const f = await fuzzUnit(u, list, rec?.results ?? [], { seed, fresh, perturbed, known: kd.list, accept: acceptedDivergences(u) });
    const lines = [`seed ${seed}`, `${f.fresh.matched}/${f.fresh.run} fresh and ${f.perturbed.matched}/${f.perturbed.run} perturbed cases match`];
    if (f.perturbedIdentical) lines.push(`${f.perturbedIdentical} perturbation(s) changed nothing and were not run`);
    if (f.skippedNondeterministic) lines.push(`${f.skippedNondeterministic} case(s) skipped: the original behaved differently on two runs`);
    if (f.acceptedKnown) lines.push(`${f.acceptedKnown} case(s) matched only through an accepted known difference`);
    for (const [n, c] of Object.entries(f.divergences ?? {})) lines.push(divergenceLine(n as DivergenceName, c));
    let kept: typeof f.failures = [];
    if (f.timedOut) lines.push(`${f.timedOut.stalled ? `stalled (${f.timedOut.stalled}) in case ${f.timedOut.case}` : `timed out (possible infinite loop) in case ${f.timedOut.case}`} with props ${JSON.stringify(f.timedOut.props)} on the ${f.timedOut.side}; the fuzz phase stopped there\n  case: ${JSON.stringify(f.timedOut.scenario)}`);
    if (f.failures.length) {
      // One case per distinct difference, shortened to the fewest steps that still show it.
      kept = await minimizeFailures(u, f.failures, kd.list, 3, acceptedDivergences(u));
      lines.push(`${f.failures.length} failing case(s), ${kept.length} distinct difference(s):`);
      for (const x of kept) lines.push(formatDifference(x.difference) + `\n  case: ${JSON.stringify(x.scenario)}`);
      if (f.failures.every((x) => x.coveredBy?.length)) lines.push(divergenceHint([...new Set(f.failures.flatMap((x) => x.coveredBy!))]));
    }
    if (input.flags.keep === true && kept.length) {
      const file = unitFile(u, 'scenarios.jsonl');
      const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      safeWrite(u.repo, file, existing + (existing && !existing.endsWith('\n') ? '\n' : '') + scenariosToJsonl(kept.map((x) => x.scenario)));
      lines.push(`kept ${kept.length} minimized case(s) in scenarios.jsonl; re-record: octane-anything record ${u.config.name}`);
    }
    const ok = f.failures.length === 0 && !f.timedOut && f.fresh.run + f.perturbed.run > 0;
    return { ok, text: lines.join('\n'), data: { ...f, kept: kept.map((x) => x.scenario) } };
  },
};

commands.bridge = bridgeCommand;
commands.doctor = doctor;
commands.map = map;
commands.next = next;
commands.report = async (input) => (input.flags.html === true ? reportHtml(input) : report(input));
commands.watch = watch;
commands.bench = bench;
commands.confidence = confidence;
commands.enable = enable;
commands.ssr = ssr;
commands.disable = disable;
commands.analyze = async (input) => {
  const repo = need(input, 0, '<repo>');
  const opts: Parameters<typeof analyze>[1] & object = {};
  if (typeof input.flags.source === 'string') opts.source = input.flags.source as NonNullable<typeof opts.source>;
  if (typeof input.flags.include === 'string') opts.include = input.flags.include.split(',');
  // --exclude adds to the default exclusions (tests, stories, configs, .d.ts).
  if (typeof input.flags.exclude === 'string') opts.exclude = [...DEFAULT_EXCLUDE, ...input.flags.exclude.split(',')];
  const r = await analyze(repo, opts);
  return { ok: true, text: formatAnalyze(r), data: r as unknown as Record<string, unknown> };
};
commands.mcp = mcp;
setRegistry(commands);

function num(v: string | boolean, name: string): number {
  const n = Number(v);
  if (typeof v !== 'string' || !Number.isFinite(n) || n < 0) throw new UsageError(`--${name} needs a non-negative number`);
  return Math.floor(n);
}

export { need, num };
