// record and diff, and the staleness rules both share with gate.
import fs from 'node:fs';
import type { Difference, ScenarioResult } from '../types.js';
import { countDivergences, diffScenario, diffScenarioDetailed, divergenceHint, divergenceLine, formatDifference, type DivergenceName } from '../diff.js';
import { runSide } from '../runner/run.js';
import {
  changedFiles,
  hashFiles,
  originalSha,
  readKnownDiffs,
  acceptedDivergences,
  readRecording,
  readScenarios,
  resultsSha,
  saveStatus,
  writeRecording,
  type Unit,
  UsageError,
} from '../unit.js';
import { OBSERVER_VERSION, TOOL_VERSION } from '../version.js';
import { nondeterminismHints, realClockWarning } from '../timers.js';

export interface RecordOutcome {
  ok: boolean;
  recorded: number;
  nondeterministic: { scenario: string; difference: string }[];
  missingTargets: { scenario: string; step: number; target: string; candidates: string[] }[];
  fatal: { scenario: string; error: string }[];
  text: string;
}

export async function recordUnit(u: Unit, opts: { allowNondeterministic?: boolean } = {}): Promise<RecordOutcome> {
  const { list, sha } = readScenarios(u);
  if (!list.length) throw new UsageError(`no scenarios in ${u.dir}/scenarios.jsonl`);
  const first = await runSide(u, 'original', list);
  const second = await runSide(u, 'original', list, { bundle: first.bundle });
  const nondeterministic: RecordOutcome['nondeterministic'] = [];
  const missingTargets: RecordOutcome['missingTargets'] = [];
  const fatal: RecordOutcome['fatal'] = [];
  const keep: ScenarioResult[] = [];
  const differing: { expected: string; got: string }[] = [];
  for (let i = 0; i < list.length; i++) {
    const a = first.results[i]!;
    const b = second.results[i]!;
    if (a.fatal) fatal.push({ scenario: a.name, error: a.fatal });
    // A step whose target does not exist on the original tests nothing.
    for (const o of a.observations) {
      if (o.missingTarget && typeof o.at === 'number') {
        missingTargets.push({ scenario: a.name, step: o.at, target: o.missingTarget, candidates: o.candidates ?? [] });
      }
    }
    const d = diffScenario(a, b);
    if (d) {
      nondeterministic.push({ scenario: a.name, difference: formatDifference(d) });
      differing.push({ expected: String(d.expected), got: String(d.got) });
      if (!opts.allowNondeterministic) continue;
    }
    keep.push(a);
  }
  const lines: string[] = [];
  const mountFailed = fatal.filter((f) => f.error.includes('mount failed:'));
  if (mountFailed.length) {
    lines.push(`Refusing to record: the original threw while mounting in ${mountFailed.length} scenario(s).`);
    for (const f of mountFailed) lines.push(`- ${f.scenario}: ${f.error}`);
  }
  if (missingTargets.length) {
    lines.push(`Refusing to record: ${missingTargets.length} step(s) target an element the original does not have.`);
    for (const m of missingTargets) {
      lines.push(`- ${m.scenario}, step ${m.step}: no element matches ${m.target}`);
      if (m.candidates.length) lines.push(`  it could have matched: ${m.candidates.slice(0, 10).join(' | ')}`);
    }
    lines.push('Fix the target in scenarios.jsonl.');
  }
  if (nondeterministic.length && !opts.allowNondeterministic) {
    lines.push(`Refusing to record: ${nondeterministic.length} scenario(s) behave differently on two runs of the original.`);
    for (const n of nondeterministic) lines.push(n.difference);
    lines.push(...nondeterminismHints(u, differing, first.ownTimers));
    lines.push('Make the scenario deterministic (avoid timers, randomness, dates; see "Non-deterministic originals" in the README) or pass --allow-nondeterministic to record anyway.');
  }
  if (lines.length) return { ok: false, recorded: 0, nondeterministic, missingTargets, fatal, text: lines.join('\n') };
  writeRecording(u, {
    meta: {
      kind: 'meta',
      tool: TOOL_VERSION,
      observer: OBSERVER_VERSION,
      scenariosSha256: sha,
      originalSha256: originalSha(u),
      originalInputs: hashFiles(u.repo, first.bundle.inputs),
      source: u.config.source,
      recordedAt: new Date().toISOString(),
      scenarioCount: keep.length,
      ...(u.config.clock !== 'fake' ? { ownTimers: first.ownTimers } : {}),
    },
    results: keep,
  });
  saveStatus(u, { recordedAt: new Date().toISOString(), recorded: keep.length });
  lines.push(`Recorded ${keep.length} scenario(s) from the ${u.config.source} original (${keep.reduce((n, r) => n + r.observations.length, 0)} observations).`);
  for (const n of nondeterministic) lines.push(`warning: recorded non-deterministic scenario ${n.scenario}`);
  for (const r of keep) {
    const errs = r.observations[0]?.errors ?? [];
    if (errs.length) lines.push(`warning: ${r.name} throws on mount in the original: ${errs[0]}`);
    else if (!r.observations[0]?.dom.length) lines.push(`warning: ${r.name} renders nothing on mount in the original (missing required props?)`);
  }
  for (const f of fatal) lines.push(`warning: ${f.scenario} did not complete on the original: ${f.error}`);
  const clockWarning = realClockWarning(u, { ownTimers: first.ownTimers });
  if (clockWarning) lines.push(clockWarning);
  return { ok: true, recorded: keep.length, nondeterministic, missingTargets, fatal, text: lines.join('\n') };
}

export interface DiffOutcome {
  ok: boolean;
  matched: number;
  total: number;
  differences: Difference[];
  known: Difference[];
  /** Differences accepted through unit.json "acceptDivergences". */
  divergences: Difference[];
  stale: string[];
  blocked: string[];
  text: string;
}

/** Why the recording can no longer be trusted (empty when it can). */
export function staleness(u: Unit): string[] {
  const rec = readRecording(u);
  if (!rec) return ['no recording; run: octane-anything record ' + u.config.name];
  const out: string[] = [];
  const { sha } = readScenarios(u);
  if ((rec.meta.observer ?? 1) !== OBSERVER_VERSION) out.push(`recorded with observer version ${rec.meta.observer ?? 1}, this tool observes with version ${OBSERVER_VERSION}`);
  if (!rec.meta.resultsSha256) out.push('recording.jsonl has no content hash (made by an older version)');
  else if (rec.meta.resultsSha256 !== resultsSha(rec.results)) out.push('recording.jsonl was edited after it was recorded (content hash mismatch)');
  if (rec.meta.scenariosSha256 !== sha) out.push('scenarios.jsonl changed since recording');
  if (fs.existsSync(u.dir) && rec.meta.originalSha256 !== originalSha(u)) out.push('original source changed since recording');
  const changed = changedFiles(u.repo, rec.meta.originalInputs);
  if (changed.length) out.push(`files the original imports changed since recording: ${changed.join(', ')}`);
  return out;
}

export async function diffUnit(u: Unit, opts: { allowCompat?: boolean } = {}): Promise<DiffOutcome> {
  const rec = readRecording(u);
  if (!rec) throw new UsageError(`no recording for ${u.config.name}; run: octane-anything record ${u.dir}`);
  const stale = staleness(u);
  const scenarios = readScenarios(u).list.filter((s) => rec.results.some((r) => r.name === s.name));
  const port = await runSide(u, 'port', scenarios, opts.allowCompat ? { allowCompat: true } : {});
  const kd = readKnownDiffs(u);
  const differences: Difference[] = [];
  const knownHits: Difference[] = [];
  const divergent: Difference[] = [];
  const covered = new Set<DivergenceName>();
  let uncovered = 0;
  let matched = 0;
  for (const expected of rec.results) {
    const got = port.results.find((r) => r.name === expected.name);
    if (!got) {
      differences.push({ scenario: expected.name, at: 'mount', where: 'run', expected: 'scenario present', got: 'not run (scenario removed?)' });
      continue;
    }
    const r = diffScenarioDetailed(expected, got, { ignore: u.config.ignore ?? [], known: kd.list, accept: acceptedDivergences(u) });
    knownHits.push(...r.accepted);
    divergent.push(...r.divergences);
    if (r.first) {
      differences.push(r.first);
      if (r.coveredBy?.length) r.coveredBy.forEach((n) => covered.add(n));
      else uncovered++;
    } else matched++;
  }
  const total = rec.results.length;
  const lines = [`${matched}/${total} scenarios match`];
  if (knownHits.length) lines.push(`${knownHits.length} difference(s) accepted from known-diffs.jsonl (comparison continued after each)`);
  for (const [n, c] of Object.entries(countDivergences(divergent))) lines.push(divergenceLine(n as DivergenceName, c!));
  for (const d of differences) lines.push(formatDifference(d));
  if (differences.length && !uncovered && covered.size && !port.blocked.length) lines.push(divergenceHint([...covered]));
  for (const b of port.blocked) lines.push(`blocked: ${b}`);
  for (const p of kd.problems) lines.push(`warning: ${p}`);
  for (const s of stale) lines.push(`warning: ${s}; re-record before trusting this result`);
  const clockWarning = realClockWarning(u, rec.meta);
  if (clockWarning) lines.push(clockWarning);
  const ok = differences.length === 0 && port.blocked.length === 0;
  saveStatus(u, { diffAt: new Date().toISOString(), diff: `${matched}/${total}`, diffOk: ok });
  return { ok, matched, total, differences, known: knownHits, divergences: divergent, stale, blocked: port.blocked, text: lines.join('\n') };
}
