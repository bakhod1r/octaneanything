// record --from-tests: capture the project's own tests, convert them to scenarios,
// verify every scenario against what the test saw, write the reviewable files.
import fs from 'node:fs';
import { safeWrite } from '../fsafe.js';
import os from 'node:os';
import path from 'node:path';
import { bridge, portFileFor, unitNameFor } from '../commands/bridge.js';
import { recordUnit } from '../commands/core.js';
import { scenariosToJsonl } from '../scenario.js';
import type { Scenario, UnitConfig } from '../types.js';
import { findRepo, listUnits, locateUnit, readRecording, UsageError, type Unit } from '../unit.js';
import { capture, detectRunners, type RunInfo } from './capture.js';
import { COMPOSE_DIR, type Composition } from './compose.js';
import { convert, type UnitCandidates } from './convert.js';
import { matchesGlob } from './glob.js';
import { mergeAccepted } from './merge.js';
import { scanProject } from './scan.js';
import type { Candidate, CapturedTest, RenderOutcome, Runner } from './types.js';
import { describeMismatch, verifyCandidate, type Mismatch } from './verify.js';

export interface FromTestsOptions {
  /** A unit (name or path) to restrict to; otherwise every component the tests render. */
  unit?: string;
  repo?: string;
  runner?: Runner;
  only?: string;
  approx?: 'allow' | 'refuse';
  compositions?: boolean;
  accept?: boolean;
  dryRun?: boolean;
}

export interface UnitReport {
  unit: string;
  key: string;
  dir: string | null;
  existed: boolean;
  bridged: boolean;
  emitted: number;
  duplicates: number;
  refusedByRecord: { scenario: string; why: string }[];
  rejected: { scenario: string; why: string }[];
  verified: number;
  observationsCompared: number;
  focusExpected: number;
  selectionOnly: number;
  recordError?: string;
  written: string[];
  accepted?: { written: number; replaced: number; removed: number; droppedDuplicates: { name: string; of: string }[] };
}

export interface FromTestsResult {
  ok: boolean;
  repo: string;
  dryRun: boolean;
  accept: boolean;
  runs: RunInfo[];
  testsSeen: number;
  rendersSeen: number;
  emitted: number;
  duplicates: number;
  refused: number;
  refusedByReason: { reason: string; count: number }[];
  rejected: number;
  verified: number;
  units: UnitReport[];
  compositions: string[];
  outcomes: RenderOutcome[];
  warnings: string[];
}

const RECORD_ROUNDS = 6;

export async function runFromTests(opts: FromTestsOptions): Promise<FromTestsResult> {
  const only = opts.only;
  const inRepo = opts.unit && opts.repo ? path.join(path.resolve(opts.repo), 'octane-port', opts.unit) : null;
  const wanted: Unit | null = opts.unit ? locateUnit(inRepo && fs.existsSync(path.join(inRepo, 'unit.json')) ? inRepo : opts.unit) : null;
  // Real path: the runners report test files by real path (macOS /var -> /private/var).
  const repo = fs.realpathSync(path.resolve(opts.repo ?? wanted?.repo ?? findRepo(process.cwd()) ?? process.cwd()));
  if (!fs.existsSync(path.join(repo, 'package.json'))) throw new UsageError(`${repo} has no package.json: run this inside the project that has the tests (or pass --project)`);
  const runners: Runner[] = opts.runner ? [opts.runner] : detectRunners(repo);
  if (!runners.length) throw new UsageError('no vitest or jest found in the project; pass --runner');
  const dryRun = opts.dryRun === true;
  const scan = scanProject(repo);
  const warnings: string[] = [];
  const cap = await capture({ repo, scan, runners, ...(only ? { only } : {}) });
  for (const r of cap.runs) {
    if (r.error) warnings.push(`${r.runner}: ${r.error}`);
    else if (r.tests === 0) warnings.push(`${r.runner}: ran no tests${r.log ? `: ${r.log.split('\n').slice(-8).join(' | ')}` : ''}`);
    if (r.failed) warnings.push(`${r.runner}: ${r.failed} test(s) fail under capture (they are not converted): ${r.failedNames.slice(0, 5).join(' | ')}`);
  }
  // Runners finish files in any order; a stable sort by file keeps output (and so reruns) deterministic.
  let captures: CapturedTest[] = [...cap.captures].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  if (only) captures = captures.filter((c) => matchesGlob(only, path.relative(repo, c.file)));

  const unitFilter = wanted ? new Set([`${wanted.config.original.file}#${wanted.config.original.export}`]) : undefined;
  const conv = convert(captures, { repo, scan, approx: opts.approx ?? 'allow', compositions: opts.compositions !== false, failed: cap.failed, ...(unitFilter ? { unitFilter } : {}) });

  // Generated compositions must exist in the project to be imported while verifying; a dry run removes them again.
  const composeWritten = writeCompositions(repo, conv.compositions);
  const existingUnits = listUnits(repo);
  const reports: UnitReport[] = [];
  try {
    for (const uc of conv.units.values()) reports.push(await processUnit(repo, uc, existingUnits, opts, dryRun, wanted));
  } finally {
    if (dryRun) for (const f of composeWritten) fs.rmSync(f, { force: true });
  }
  if (dryRun) {
    try {
      fs.rmdirSync(path.join(repo, COMPOSE_DIR));
    } catch {
      // not empty or absent
    }
  }

  const refusedList = conv.outcomes.filter((o) => o.status === 'refused');
  const byReason = new Map<string, number>();
  for (const o of refusedList) for (const r of new Set(o.reasons.map(shortReason))) byReason.set(r, (byReason.get(r) ?? 0) + 1);
  const res: FromTestsResult = {
    ok: reports.every((r) => !r.recordError) && !cap.runs.some((r) => r.error),
    repo,
    dryRun,
    accept: opts.accept === true && !dryRun,
    runs: cap.runs,
    testsSeen: conv.testsSeen,
    rendersSeen: conv.outcomes.length,
    emitted: conv.outcomes.filter((o) => o.status === 'emitted').length,
    duplicates: conv.outcomes.filter((o) => o.status === 'duplicate').length,
    refused: refusedList.length,
    refusedByReason: [...byReason].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    rejected: reports.reduce((n, r) => n + r.rejected.length, 0),
    verified: reports.reduce((n, r) => n + r.verified, 0),
    units: reports,
    compositions: conv.compositions.map((c) => c.unit.file),
    outcomes: conv.outcomes,
    warnings,
  };
  return res;
}

function shortReason(r: string): string {
  return r.length > 140 ? r.slice(0, 140) + '...' : r;
}

function writeCompositions(repo: string, comps: Composition[]): string[] {
  const written: string[] = [];
  for (const c of comps) {
    const f = path.join(repo, c.unit.file);
    safeWrite(repo, f, c.code);
    written.push(f);
  }
  return written;
}

async function processUnit(repo: string, uc: UnitCandidates, existing: Unit[], opts: FromTestsOptions, dryRun: boolean, wanted: Unit | null): Promise<UnitReport> {
  const [file, exp] = [uc.unit.file, uc.unit.export];
  let unit = wanted && wanted.config.original.file === file && wanted.config.original.export === exp ? wanted : (existing.find((u) => u.config.original.file === file && u.config.original.export === exp) ?? null);
  const taken = new Set(existing.map((u) => u.config.name));
  let name = unit?.config.name ?? unitNameFor(file, exp);
  if (!unit) for (let n = 2; taken.has(name); n++) name = `${unitNameFor(file, exp)}-${n}`;
  const report: UnitReport = {
    unit: name,
    key: uc.key,
    dir: unit?.dir ?? null,
    existed: !!unit,
    bridged: false,
    emitted: uc.candidates.length,
    duplicates: [...uc.candidates].reduce((n, c) => n + c.also.length, 0),
    refusedByRecord: [],
    rejected: [],
    verified: 0,
    observationsCompared: 0,
    focusExpected: 0,
    selectionOnly: 0,
    written: [],
  };

  // Verification runs in a scratch unit dir, so the real scenarios.jsonl / recording.jsonl are never touched.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-ft-unit-'));
  try {
    const abs = path.resolve(repo, file);
    const config: UnitConfig =
      unit?.config ?? {
        name,
        source: uc.source,
        original: { file, export: exp },
        port: { file: path.relative(repo, portFileFor(abs)).split(path.sep).join('/'), export: exp === 'default' ? (uc.source === 'react' ? 'default' : 'Component') : exp },
      };
    const scratchUnit: Unit = { repo, dir: scratch, config, writeRoot: scratch };
    let pending: Candidate[] = uc.candidates.slice();
    const rejectedAtRecord = new Map<string, string>();
    for (let round = 0; round < RECORD_ROUNDS && pending.length; round++) {
      fs.writeFileSync(path.join(scratch, 'scenarios.jsonl'), scenariosToJsonl(pending.map((c) => c.scenario as Scenario)));
      let out;
      try {
        out = await recordUnit(scratchUnit);
      } catch (e) {
        report.recordError = (e as Error).message;
        break;
      }
      const bad = new Map<string, string>();
      for (const m of out.missingTargets) bad.set(m.scenario, `record: no element matches ${m.target} at step ${m.step}`);
      for (const n of out.nondeterministic) bad.set(n.scenario, `record: not deterministic (${n.difference.split('\n')[0]})`);
      for (const f of out.fatal) if (f.error.includes('mount failed:')) bad.set(f.scenario, `record: ${f.error.split('\n')[0]}`);
      if (!out.ok && !bad.size) {
        report.recordError = out.text.split('\n').slice(0, 3).join(' | ');
        break;
      }
      if (bad.size) {
        for (const [s, why] of bad) rejectedAtRecord.set(s, why);
        pending = pending.filter((c) => !bad.has(c.scenario.name));
        continue;
      }
      break;
    }
    report.refusedByRecord = [...rejectedAtRecord].map(([scenario, why]) => ({ scenario, why }));
    const rec = report.recordError ? null : readRecording(scratchUnit);
    const verified: Candidate[] = [];
    const rejected: { cand: Candidate; why: string; mismatch?: Mismatch }[] = [];
    for (const [s, why] of rejectedAtRecord) {
      const cand = uc.candidates.find((c) => c.scenario.name === s)!;
      rejected.push({ cand, why });
    }
    if (rec) {
      for (const cand of pending) {
        const result = rec.results.find((r) => r.name === cand.scenario.name);
        if (!result) {
          rejected.push({ cand, why: 'record produced no result for this scenario' });
          continue;
        }
        const v = verifyCandidate(result, cand, config.source);
        report.observationsCompared += v.compared;
        report.focusExpected += v.focusExpected;
        report.selectionOnly += v.selectionOnly;
        if (v.mismatches.length) rejected.push({ cand, why: describeMismatch(v.mismatches[0]!), mismatch: v.mismatches[0]! });
        else verified.push(cand);
      }
    }
    report.verified = verified.length;
    report.rejected = rejected.filter((r) => !rejectedAtRecord.has(r.cand.scenario.name)).map((r) => ({ scenario: r.cand.scenario.name, why: r.why }));

    if (dryRun) return report;

    // Everything below writes into the project.
    if (!unit) {
      if (!verified.length && !rejected.length) return report;
      const b = await bridge(repo, uc.key, { name, source: uc.source });
      report.bridged = true;
      unit = locateUnit(String((b.data as { dir: string }).dir));
    }
    report.dir = unit.dir;
    const gen = path.join(unit.dir, 'scenarios.from-tests.jsonl');
    const rej = path.join(unit.dir, 'scenarios.from-tests.rejected.jsonl');
    safeWrite(repo, gen, verified.map((c) => JSON.stringify(c.scenario)).join('\n') + (verified.length ? '\n' : ''));
    report.written.push(path.relative(repo, gen));
    const rejLines = rejected.map((r) => JSON.stringify({ ...r.cand.scenario, note: `${r.cand.scenario.note}; REJECTED: ${r.why}` }));
    safeWrite(repo, rej, rejLines.join('\n') + (rejLines.length ? '\n' : ''));
    report.written.push(path.relative(repo, rej));
    if (opts.accept) {
      const sf = path.join(unit.dir, 'scenarios.jsonl');
      const m = mergeAccepted(fs.existsSync(sf) ? fs.readFileSync(sf, 'utf8') : '', verified.map((c) => c.scenario as Scenario & { note: string }));
      safeWrite(repo, sf, m.text);
      report.written.push(path.relative(repo, sf));
      report.accepted = { written: m.added.length, replaced: m.replaced, removed: m.removed, droppedDuplicates: m.droppedDuplicates };
    }
    const rp = path.join(unit.dir, 'from-tests.report.json');
    safeWrite(repo, rp, JSON.stringify({ ...report, generatedAt: new Date().toISOString(), rejectedDetail: rejected.map((r) => ({ scenario: r.cand.scenario.name, why: r.why, mismatch: r.mismatch })), scenarios: uc.candidates.map((c) => ({ name: c.scenario.name, note: c.scenario.note, also: c.also })) }, null, 2) + '\n');
    report.written.push(path.relative(repo, rp));
    return report;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
