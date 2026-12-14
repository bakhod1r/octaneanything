// report: write <unit>/report/REPORT.md from measured state on disk.
import { gateUnit } from './gate.js';
import { safeWrite } from '../fsafe.js';
import fs from 'node:fs';
import path from 'node:path';
import type { Command } from './index.js';
import type { CheckResult } from '../types.js';
import { DIVERGENCES, type DivergenceName } from '../diff.js';
import { findProjectRoot, packageVersion } from '../project.js';
import { locateUnit, readKnownDiffs, readRecording, UsageError, type Unit } from '../unit.js';
import { auditLines, readUnitState, type UnitState } from './map.js';
import { SOURCE_PACKAGES } from './doctor.js';
import { reportPath } from './next.js';

export type ReportVerdict = 'passed' | 'passed-outdated' | 'failed' | 'not-verified' | 'ungated';

export interface ReportData {
  path: string;
  unit: string;
  verdict: ReportVerdict;
  versions: Record<string, string | null>;
  heldOut: { seed: number | null; fresh: [number, number] | null; perturbed: [number, number] | null } | null;
  reactCompatFallbacks: number | null;
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, '<br>');

export function verdictOf(s: UnitState): ReportVerdict {
  if (!s.lastGate) return 'ungated';
  if (s.lastGate.outcome === 'not-verified') return 'not-verified';
  if (!s.lastGate.ok) return 'failed';
  return s.gateCurrent ? 'passed' : 'passed-outdated';
}

export function buildReport(u: Unit, now = new Date()): { markdown: string; data: Omit<ReportData, 'path'> } {
  const s = readUnitState(u);
  const verdict = verdictOf(s);
  const root = findProjectRoot(path.resolve(u.repo, u.config.original.file));
  const versions: Record<string, string | null> = {};
  for (const p of ['octane', '@tsrx/oxc', ...SOURCE_PACKAGES[s.source]]) versions[p] = packageVersion(root, p);
  let meta: ReturnType<typeof readRecording> = null;
  try {
    meta = readRecording(u);
  } catch {
    meta = null;
  }
  let known: { scenario: string; at: string | number; path?: string; reason: string }[] = [];
  try {
    known = readKnownDiffs(u).list;
  } catch {
    known = [];
  }
  const audits = auditLines(u.repo, s.name);
  const checks: CheckResult[] | null = s.lastGate?.checks ?? null;
  const heldCheck = checks?.find((c) => c.name === 'held-out');
  let heldOut: ReportData['heldOut'] = null;
  if (s.lastGate) {
    const d = heldCheck?.data;
    const m = heldCheck && !d ? /(\d+)\/(\d+) fresh and (\d+)\/(\d+) perturbed/.exec(heldCheck.reason) : null;
    heldOut = {
      seed: s.lastGate.seed,
      fresh: d ? [d.freshMatched!, d.freshRun!] : m ? [Number(m[1]), Number(m[2])] : null,
      perturbed: d ? [d.perturbedMatched!, d.perturbedRun!] : m ? [Number(m[3]), Number(m[4])] : null,
    };
  }
  const importsCheck = checks?.find((c) => c.name === 'imports');
  const compatMatch = importsCheck ? /(\d+) ReactCompat/.exec(importsCheck.reason) : null;
  const reactCompatFallbacks = importsCheck?.data?.reactCompat ?? (compatMatch ? Number(compatMatch[1]) : importsCheck ? 0 : null);

  const L: string[] = [];
  L.push(`# Port report: ${s.name}`, '');
  const banner: Record<ReportVerdict, string> = {
    passed: `> **GATE PASSED** at ${s.lastGate?.at} (seed ${s.lastGate?.seed ?? 'unknown'}), and no input has changed since.`,
    'passed-outdated': `> **NOT A CURRENT PASS.** The last gate passed at ${s.lastGate?.at}, but the port, scenarios, recording or known diffs changed after it${s.stale.length ? ', and the recording is stale' : ''}. Run \`octane-anything gate ${s.name}\` again before relying on this port.`,
    failed: `> **GATE FAILED** at ${s.lastGate?.at}. This port is not done. The failing checks are listed below.`,
    'not-verified': `> **NOT VERIFIED.** The last gate (${s.lastGate?.at}) ran without its held-out check, or with too few held-out cases, so it is not a pass. Run \`octane-anything gate ${s.name}\` without --no-fuzz.`,
    ungated: `> **NOT GATED.** No gate has been run for this unit, so nothing here shows the port is done. Run \`octane-anything gate ${s.name}\`.`,
  };
  L.push(banner[verdict], '');
  L.push(`Written ${now.toISOString()} from files on disk; nothing was run to produce it.`, '');

  L.push('## Unit', '');
  L.push(`- Name: ${s.name}`, `- Source: ${s.source}`, `- Original: \`${s.original}\`${s.originalExists ? '' : ' (missing)'}`, `- Port: \`${s.port}\`${s.portExists ? (s.portStub ? ' (still the unported stub)' : '') : ' (missing)'}`);
  L.push('- Installed versions:');
  for (const [k, v] of Object.entries(versions)) L.push(`  - ${k}: ${v ?? 'not installed'}`);
  L.push('');

  L.push('## Recording', '');
  if (!meta) L.push('No recording.');
  else {
    L.push(`- Recorded ${meta.meta.recordedAt} by ${meta.meta.tool} (observer ${meta.meta.observer ?? 1})`);
    L.push(`- Scenarios in scenarios.jsonl: ${s.scenarios} (${s.interactive} with interactions)`);
    L.push(`- Scenarios recorded: ${s.recorded}`);
    L.push(`- Observations recorded: ${s.observations}`);
  }
  L.push('');

  L.push('## Last diff', '');
  L.push(s.lastDiff ? `${s.lastDiff.result} scenarios matched (${s.lastDiff.ok ? 'no unexplained difference' : 'failed'}) at ${s.lastDiff.at}${s.diffCurrent ? '' : '; inputs changed after this diff'}.` : 'No diff has been run.');
  L.push('');

  L.push('## Gate', '');
  if (!s.lastGate) L.push('No gate run.');
  else {
    L.push(`Last gate: **${s.lastGate.outcome}** at ${s.lastGate.at}, seed ${s.lastGate.seed ?? 'unknown'}. Gate runs recorded in audit.jsonl for this unit: ${audits.length} (${audits.filter((a) => a.ok).length} passing).`, '');
    if (checks) {
      L.push('| Check | Status | Reason |', '|---|---|---|');
      for (const c of checks) L.push(`| ${cell(c.name)} | ${c.status} | ${cell(c.reason)} |`);
    } else {
      L.push('Only check statuses are on disk (status.json); no audit line with reasons was found:', '');
      for (const c of s.lastGate.checkSummary) L.push(`- ${c}`);
    }
    L.push('');
    L.push('### Held-out inputs', '');
    if (heldOut?.fresh) L.push(`Seed ${heldOut.seed}: ${heldOut.fresh[0]}/${heldOut.fresh[1]} fresh and ${heldOut.perturbed![0]}/${heldOut.perturbed![1]} perturbed inputs matched.`);
    else L.push(`Seed ${heldOut?.seed ?? 'unknown'}: ${heldCheck ? `held-out check ${heldCheck.status}: ${heldCheck.reason}` : 'no held-out counts on disk.'}`);
    L.push('');
    if (reactCompatFallbacks !== null) L.push(`ReactCompat (\`octane/react\`) fallback imports: ${reactCompatFallbacks}.`, '');
  }

  L.push('## Accepted divergences', '');
  if (!s.acceptDivergences.length) L.push('None (unit.json has no "acceptDivergences").');
  else {
    L.push('Named, built-in matchers for understood framework differences, opted in by unit.json and part of the `--accept-known-diffs` hash:', '');
    for (const n of s.acceptDivergences) {
      const dv = DIVERGENCES[n as DivergenceName];
      L.push(`- \`${n}\`: ${dv ? `${dv.summary} (${dv.decision})` : 'unknown name'}`);
    }
  }
  L.push('');
  L.push('## Known differences', '');
  if (!known.length) L.push('None listed in known-diffs.jsonl.');
  else {
    L.push(`${known.length} entr${known.length === 1 ? 'y' : 'ies'}, accepted only when gate is given \`--accept-known-diffs ${known.length}\`:`, '');
    for (const k of known) L.push(`- \`${k.scenario}\` at ${k.at}${k.path ? `, \`${k.path}\`` : ''}: ${k.reason}`);
  }
  L.push('');

  if (s.stale.length || !s.diffCurrent || (s.lastGate && !s.gateCurrent)) {
    L.push('## Staleness warnings', '');
    for (const w of s.stale) L.push(`- ${w}`);
    if (s.lastDiff && !s.diffCurrent) L.push('- the port, scenarios or recording changed after the last diff');
    if (s.lastGate && !s.gateCurrent && s.lastGate.ok) L.push(`- inputs changed after the last passing gate${s.changedSinceGate.length ? ': ' + s.changedSinceGate.join(', ') : ''}`);
    L.push('');
  }

  L.push('## What this does not show', '');
  L.push(
    '- Both sides ran in jsdom, which is not a browser. Layout, paint, scrolling, CSS and real event timing were not exercised.',
    '- Styling, server-side rendering and hydration were not compared.',
    '- Only the recorded scenarios and the seeded held-out inputs were compared. Inputs nobody tried can still behave differently.',
    '- Observation channels listed under a "loosened" gate check were not compared for this unit.',
    '- Matching the original also means matching its bugs.',
    '- The gate result above is read from status.json and audit.jsonl, files anyone with write access can edit; the hashes there detect accidental staleness and edits, not a developer who wants to cheat. `report --verify` re-runs the gate instead of trusting them.',
  );
  L.push('');
  return { markdown: L.join('\n'), data: { unit: s.name, verdict, versions, heldOut, reactCompatFallbacks } };
}

export const report: Command = async (input) => {
  const arg = input.positional[0];
  if (!arg) throw new UsageError('missing <unit>');
  const u = locateUnit(arg);
  let verified = '';
  if (input.flags.verify === true) {
    // Do not trust stored state: run the gate now (it writes status/audit), then report.
    const seed = typeof input.flags.seed === 'string' ? Number(input.flags.seed) : undefined;
    const g = await gateUnit(u, seed !== undefined && Number.isFinite(seed) ? { seed } : {});
    verified = `\nverified: gate re-run now: ${g.outcome}${g.seed !== null ? ` (seed ${g.seed})` : ''}`;
  }
  const { markdown, data } = buildReport(u);
  const file = reportPath(u.dir);
  safeWrite(u.repo, file, markdown);
  const head = { passed: 'gate passed', 'passed-outdated': 'NOT a current pass (inputs changed after the gate)', failed: 'gate FAILED', 'not-verified': 'NOT verified (held-out check skipped or too small)', ungated: 'NOT gated' }[data.verdict];
  return { ok: true, text: `wrote ${file}\n${head}${verified || '\n(last gate result recorded on disk; pass --verify to re-run it)'}`, data: { path: file, verifiedNow: !!verified, ...data } };
};
