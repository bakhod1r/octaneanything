// map: one row per unit, read from disk only. Also home of the shared
// "what state is this unit in" reader used by next and report.
import fs from 'node:fs';
import path from 'node:path';
import type { Command } from './index.js';
import type { CheckResult, SourceKind, UnitConfig } from '../types.js';
import { changedFiles, lastStatus, PORT_DIR, readKnownDiffs, readRecording, readScenarios, type Unit } from '../unit.js';
import { staleness } from './core.js';
import { codemodMarkerIn } from '../codemod.js';
import { readEnabled } from '../enable/config.js';
import { sha256 } from '../project.js';

export interface BrokenUnit {
  dir: string;
  error: string;
}

/** Every unit dir under <repo>/octane-port, keeping the ones whose unit.json does not parse. */
export function scanUnits(repo: string): { units: Unit[]; broken: BrokenUnit[] } {
  const base = path.join(repo, PORT_DIR);
  const units: Unit[] = [];
  const broken: BrokenUnit[] = [];
  if (!fs.existsSync(base)) return { units, broken };
  for (const n of fs.readdirSync(base).sort()) {
    const dir = path.join(base, n);
    const f = path.join(dir, 'unit.json');
    if (!fs.existsSync(f)) continue;
    try {
      const config = JSON.parse(fs.readFileSync(f, 'utf8')) as UnitConfig;
      if (!config || typeof config !== 'object' || !config.name || !config.source || !config.original?.file || !config.port?.file) {
        throw new Error('unit.json needs name, source, original.file and port.file');
      }
      units.push({ dir, repo, config });
    } catch (e) {
      broken.push({ dir, error: (e as Error).message });
    }
  }
  return { units, broken };
}

export interface AuditLine {
  at: string;
  unit: string;
  source?: string;
  ok: boolean;
  seed?: number;
  fresh?: number;
  perturbed?: number;
  knownDiffs?: number;
  tool?: string;
  checks?: CheckResult[];
}

/** All audit.jsonl lines for one unit, oldest first. Unparseable lines are skipped. */
export function auditLines(repo: string, unit: string): AuditLine[] {
  const f = path.join(repo, PORT_DIR, 'audit.jsonl');
  if (!fs.existsSync(f)) return [];
  const out: AuditLine[] = [];
  for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try {
      const v = JSON.parse(l) as AuditLine & { kind?: string };
      // Only gate results; lines without a kind come from older versions and are gates.
      if (v && v.unit === unit && (v.kind === undefined || v.kind === 'gate')) out.push(v);
    } catch {
      /* skip */
    }
  }
  return out;
}

/** Marker a port stub carries until someone ports it. Assumed to be written by `bridge`. */
export const STUB_MARKER = 'octane-anything:stub';

/** True when the port file is empty or still carries the stub marker. */
export function isUnportedStub(file: string): boolean {
  const text = fs.readFileSync(file, 'utf8');
  return text.trim() === '' || text.includes(STUB_MARKER);
}

export interface GateState {
  ok: boolean;
  /** pass | fail | not-verified (a gate with the held-out check skipped or too small). */
  outcome: 'pass' | 'fail' | 'not-verified';
  /** sha256 of each file the verdict depends on, when the gate recorded them. */
  inputs: Record<string, string> | null;
  at: string;
  seed: number | null;
  checks: CheckResult[] | null;
  /** status.json carries only "name:status" pairs. */
  checkSummary: string[];
}

export interface UnitState {
  name: string;
  dir: string;
  source: SourceKind;
  original: string;
  port: string;
  originalExists: boolean;
  portExists: boolean;
  portStub: boolean;
  scenarios: number;
  scenariosError: string | null;
  interactive: number;
  recorded: number;
  recordedAt: string | null;
  observations: number;
  knownDiffs: number;
  /** Named accepted divergences from unit.json "acceptDivergences". */
  acceptDivergences: string[];
  knownDiffsError: string | null;
  lastDiff: { result: string; matched: number; total: number; ok: boolean; at: string } | null;
  lastGate: GateState | null;
  stale: string[];
  /** Newest mtime (ms) of port, scenarios, recording, known-diffs and unit.json. */
  changedAt: number;
  /** A passing gate exists and every file it depended on still has the same hash. */
  gateCurrent: boolean;
  /** Files changed since the last gate (by hash). */
  changedSinceGate: string[];
  /** The last diff is newer than port, scenarios and recording. */
  diffCurrent: boolean;
  /** Codemod version when the port still carries the unreviewed codemod marker. */
  portCodemod: string | null;
}

const mtime = (f: string) => {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return 0;
  }
};
const str = (v: unknown) => (typeof v === 'string' ? v : null);

export function readUnitState(u: Unit): UnitState {
  const c = u.config;
  const originalAbs = path.resolve(u.repo, c.original.file);
  const portAbs = path.resolve(u.repo, c.port.file);
  const portExists = fs.existsSync(portAbs);
  const originalExists = fs.existsSync(originalAbs);
  let scenarios = 0;
  let interactive = 0;
  let scenariosError: string | null = null;
  try {
    const list = readScenarios(u).list;
    scenarios = list.length;
    interactive = list.filter((s) => s.steps.some((st) => st.do !== 'wait' && st.do !== 'rerender' && st.do !== 'unmount')).length;
  } catch (e) {
    scenariosError = (e as Error).message;
  }
  let rec: ReturnType<typeof readRecording> = null;
  let recError: string | null = null;
  try {
    rec = readRecording(u);
  } catch (e) {
    recError = (e as Error).message;
  }
  let knownDiffs = 0;
  let knownDiffsError: string | null = null;
  try {
    knownDiffs = readKnownDiffs(u).list.length;
  } catch (e) {
    knownDiffsError = (e as Error).message;
  }
  let stale: string[];
  if (recError) stale = [`recording.jsonl does not parse: ${recError}`];
  else if (!originalExists) stale = rec ? [`original file ${c.original.file} is missing`] : staleness(u);
  else {
    try {
      stale = staleness(u);
    } catch (e) {
      stale = [(e as Error).message];
    }
  }
  let status: Record<string, unknown> = {};
  try {
    status = lastStatus(u);
  } catch {
    status = {};
  }

  let lastDiff: UnitState['lastDiff'] = null;
  const d = str(status.diff);
  const dAt = str(status.diffAt);
  if (d && dAt) {
    const [m, t] = d.split('/').map(Number);
    lastDiff = { result: d, matched: m ?? 0, total: t ?? 0, ok: status.diffOk === true, at: dAt };
  }

  // Gate: the newer of status.json and the last audit line for this unit.
  const audits = auditLines(u.repo, c.name);
  const lastAudit = audits[audits.length - 1];
  let lastGate: GateState | null = null;
  const sAt = str(status.gateAt);
  if (sAt) {
    lastGate = {
      ok: status.gateOk === true,
      outcome: status.gateOutcome === 'not-verified' ? 'not-verified' : status.gateOk === true ? 'pass' : 'fail',
      inputs: status.gateInputs && typeof status.gateInputs === 'object' ? (status.gateInputs as Record<string, string>) : null,
      at: sAt,
      seed: typeof status.gateSeed === 'number' ? status.gateSeed : null,
      checks: null,
      checkSummary: Array.isArray(status.gateChecks) ? status.gateChecks.map(String) : [],
    };
  }
  if (lastAudit && (!lastGate || Date.parse(lastAudit.at) >= Date.parse(lastGate.at))) {
    const la = lastAudit as AuditLine & { outcome?: string; inputs?: Record<string, string> };
    lastGate = {
      ok: lastAudit.ok === true,
      outcome: la.outcome === 'not-verified' ? 'not-verified' : lastAudit.ok === true ? 'pass' : 'fail',
      inputs: la.inputs && typeof la.inputs === 'object' ? la.inputs : null,
      at: lastAudit.at,
      seed: typeof lastAudit.seed === 'number' ? lastAudit.seed : null,
      checks: Array.isArray(lastAudit.checks) ? lastAudit.checks : null,
      checkSummary: Array.isArray(lastAudit.checks) ? lastAudit.checks.map((x) => `${x.name}:${x.status}`) : [],
    };
  }

  const f = (n: string) => path.join(u.dir, n);
  const inputs = Math.max(mtime(portAbs), mtime(f('scenarios.jsonl')), mtime(f('recording.jsonl')));
  const changedAt = Math.max(inputs, mtime(f('known-diffs.jsonl')), mtime(f('unit.json')));
  // Hashes when the gate recorded them (every file the port bundles, plus the unit's
  // files); the modification-time rule only for gates written before that.
  const changedSinceGate = lastGate?.inputs ? changedFiles(u.repo, lastGate.inputs) : [];
  const fresh = lastGate?.inputs ? changedSinceGate.length === 0 : !!lastGate && Date.parse(lastGate.at) >= changedAt;
  const gateCurrent = !!lastGate && lastGate.outcome === 'pass' && fresh && stale.length === 0;
  const diffCurrent = !!lastDiff && Date.parse(lastDiff.at) >= inputs;

  return {
    name: c.name,
    dir: u.dir,
    source: c.source,
    original: `${c.original.file}#${c.original.export}`,
    port: c.port.file,
    originalExists,
    portExists,
    portStub: portExists ? isUnportedStub(portAbs) : false,
    portCodemod: portExists ? codemodMarkerIn(fs.readFileSync(portAbs, 'utf8')) : null,
    scenarios,
    scenariosError,
    interactive,
    recorded: rec?.results.length ?? 0,
    recordedAt: rec?.meta.recordedAt ?? null,
    observations: rec ? rec.results.reduce((n, r) => n + (r.observations?.length ?? 0), 0) : 0,
    knownDiffs,
    acceptDivergences: [...new Set(c.acceptDivergences ?? [])].sort(),
    knownDiffsError,
    lastDiff,
    lastGate,
    stale: rec || recError ? stale : [],
    changedAt,
    gateCurrent,
    changedSinceGate,
    diffCurrent,
  };
}

/**
 * A unit's latest verdict: its gate when the gate is at least as new as its
 * last diff (gate also refreshes the diff), otherwise the diff's result.
 */
export function verdictOfState(s: UnitState): 'pass' | 'fail' | 'not-verified' | 'none' {
  if (s.lastGate && (!s.lastDiff || Date.parse(s.lastGate.at) >= Date.parse(s.lastDiff.at))) return s.lastGate.outcome;
  if (s.lastDiff) return s.lastDiff.ok ? 'none' : 'fail';
  return 'none';
}

/** Left-aligned columns; the last column is never padded so long paths just run on. */
export function table(rows: string[][]): string {
  const w: number[] = [];
  for (const r of rows) r.forEach((c, i) => (w[i] = Math.max(w[i] ?? 0, c.length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(w[i]!))).join('  ').trimEnd()).join('\n');
}

const short = (iso: string) => iso.replace('T', ' ').replace(/\.\d+Z$/, 'Z');

export const map: Command = async (input) => {
  const repo = path.resolve(input.positional[0] ?? process.cwd());
  const { units, broken } = scanUnits(repo);
  const states = units.map(readUnitState);
  const verdict = (s: UnitState) => verdictOfState(s);
  const summary = {
    units: states.length,
    gated: states.filter((s) => s.lastGate).length,
    passing: states.filter((s) => verdict(s) === 'pass').length,
    gatedCurrent: states.filter((s) => s.gateCurrent).length,
    notVerified: states.filter((s) => verdict(s) === 'not-verified').length,
    failing: states.filter((s) => verdict(s) === 'fail').length,
    unrecorded: states.filter((s) => s.recorded === 0).length,
    broken: broken.length,
  };
  const lines: string[] = [];
  if (!states.length && !broken.length) {
    lines.push(`No units in ${path.join(repo, PORT_DIR)}. Create one with: octane-anything bridge ${repo} <file>#<export>`);
  } else {
    const enabled = readEnabled(repo).units;
    const enabledWord = (s: UnitState): string => {
      const e = enabled[s.name];
      if (!e) return '-';
      let cur = '';
      try {
        cur = sha256(fs.readFileSync(path.resolve(repo, e.port)));
      } catch { /* missing */ }
      return (e.mode === 'runtime' ? 'runtime' : 'on') + (cur !== e.portSha256 ? ' (port changed)' : '');
    };
    const rows: string[][] = [['UNIT', 'SOURCE', 'SCEN', 'REC', 'KNOWN', 'DIFF', 'GATE', 'STALE', 'ENABLED', 'ORIGINAL -> PORT']];
    for (const s of states) {
      const diff = s.lastDiff ? `${s.lastDiff.result}${s.lastDiff.ok ? '' : ' fail'}${s.diffCurrent ? '' : ' (old)'}` : '-';
      const word = s.lastGate ? (s.lastGate.outcome === 'not-verified' ? 'not verified' : s.lastGate.outcome) : '-';
      const gate = s.lastGate ? `${word}${s.lastGate.seed !== null ? ` seed ${s.lastGate.seed}` : ''}${s.lastGate.outcome === 'pass' && !s.gateCurrent ? ' (old)' : ''}` : '-';
      rows.push([s.name, s.source, String(s.scenarios), String(s.recorded), String(s.knownDiffs) + (s.acceptDivergences.length ? ` +${s.acceptDivergences.length}div` : ''), diff, gate, s.stale.length ? 'yes' : s.recorded ? 'no' : '-', enabledWord(s), `${s.original} -> ${s.port}${s.portExists ? '' : ' (missing)'}`]);
    }
    lines.push(table(rows));
    for (const s of states) {
      const when = [s.lastDiff ? `diff ${short(s.lastDiff.at)}` : null, s.lastGate ? `gate ${short(s.lastGate.at)}` : null].filter(Boolean).join(', ');
      if (when) lines.push(`  ${s.name}: ${when}`);
      for (const w of s.stale) lines.push(`  ${s.name}: stale: ${w}`);
      if (s.changedSinceGate.length) lines.push(`  ${s.name}: changed since its gate: ${s.changedSinceGate.join(', ')}`);
    }
    for (const b of broken) lines.push(`broken: ${b.dir}: ${b.error}`);
    lines.push(
      `${summary.units} unit(s): ${summary.passing} passing (${summary.gatedCurrent} current), ${summary.notVerified} not verified, ${summary.failing} failing, ${summary.units - summary.passing - summary.notVerified - summary.failing} without a result; ${summary.gated} gated, ${summary.unrecorded} unrecorded${broken.length ? `, ${broken.length} broken` : ''}. "(old)" = inputs changed after that run.`,
      'DIFF and GATE are the last results recorded in files anyone can edit (status.json, audit.jsonl); re-run `gate` to verify one.',
    );
  }
  return { ok: broken.length === 0, text: lines.join('\n'), data: { repo, summary, units: states, broken } };
};
