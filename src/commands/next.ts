// next: one command and one reason, decided from disk state only.
import fs from 'node:fs';
import path from 'node:path';
import type { Command } from './index.js';
import { locateUnit, UsageError } from '../unit.js';
import { readUnitState, type UnitState } from './map.js';

export type NextStage = 'unit' | 'scenarios' | 'record' | 'port' | 'diff' | 'gate' | 'report' | 'done';

export interface NextStep {
  stage: NextStage;
  command: string;
  reason: string;
}

export function reportPath(dir: string): string {
  return path.join(dir, 'report', 'REPORT.md');
}

export function decideNext(s: UnitState): NextStep {
  const n = s.name;
  const scen = path.join(s.dir, 'scenarios.jsonl');
  if (!s.originalExists) return { stage: 'unit', command: `octane-anything bridge <repo> <file>#<export>`, reason: `the original ${s.original} is missing; fix unit.json or re-create the unit.` };
  if (s.scenariosError) return { stage: 'scenarios', command: `$EDITOR ${scen}`, reason: `scenarios.jsonl does not parse: ${s.scenariosError}` };
  if (s.scenarios === 0) return { stage: 'scenarios', command: `$EDITOR ${scen}`, reason: 'there are no scenarios yet; write at least one that interacts with the component.' };
  if (s.recorded === 0 && s.portCodemod) return { stage: 'record', command: `octane-anything record ${n}`, reason: `the port is unreviewed codemod ${s.portCodemod} output: review the codemod notes in ${path.join(s.dir, 'TASK.md')}, then record.` };
  if (s.recorded === 0) return { stage: 'record', command: `octane-anything record ${n}`, reason: 'the original has not been recorded yet.' };
  if (s.stale.length) return { stage: 'record', command: `octane-anything record ${n}`, reason: `the recording is stale (${s.stale.join('; ')}).` };
  if (!s.portExists || s.portStub) {
    return { stage: 'port', command: `$EDITOR ${s.port}`, reason: `the port ${s.port} ${s.portExists ? 'is still the unported stub' : 'does not exist'}; port it following ${path.join(s.dir, 'TASK.md')}.` };
  }
  if (!s.lastDiff) return { stage: 'diff', command: `octane-anything diff ${n}`, reason: 'the port has never been diffed against the recording.' };
  if (!s.diffCurrent) return { stage: 'diff', command: `octane-anything diff ${n}`, reason: `the port, scenarios or recording changed after the last diff (${s.lastDiff.result} at ${s.lastDiff.at}).` };
  if (!s.lastDiff.ok) return { stage: 'diff', command: `octane-anything diff ${n}`, reason: `the last diff failed (${s.lastDiff.result} matched); fix the port and diff again.` };
  if (!s.gateCurrent) {
    const flag = s.knownDiffs ? ' --accept-known-diffs <sha256 printed by gate>' : '';
    const why = !s.lastGate
      ? 'the diff passes but the unit has never been gated'
      : s.lastGate.outcome === 'not-verified'
        ? `the last gate (${s.lastGate.at}) was not verified: its held-out check was skipped or too small; run it without --no-fuzz`
        : s.lastGate.outcome === 'fail'
          ? `the diff passes but the last gate (${s.lastGate.at}) failed`
          : `inputs changed after the last passing gate (${s.lastGate.at})${s.changedSinceGate.length ? `: ${s.changedSinceGate.join(', ')}` : ''}`;
    return { stage: 'gate', command: `octane-anything gate ${n}${flag}`, reason: `${why}${s.knownDiffs ? `; review the ${s.knownDiffs} known-diffs.jsonl entries first` : ''}.` };
  }
  if (s.portCodemod) return { stage: 'port', command: `$EDITOR ${s.port}`, reason: 'gate passed on codemod output, unreviewed: review it and delete the marker line, then gate again.' };
  const rp = reportPath(s.dir);
  let reportAt = 0;
  try {
    reportAt = fs.statSync(rp).mtimeMs;
  } catch {
    reportAt = 0;
  }
  if (reportAt < Date.parse(s.lastGate!.at)) return { stage: 'report', command: `octane-anything report ${n}`, reason: 'the gate passed; write the report that records what was measured.' };
  return { stage: 'done', command: `cat ${rp}`, reason: 'the gate passed on current inputs and the report is newer than it; this unit is done.' };
}

export const next: Command = async (input) => {
  const arg = input.positional[0];
  if (!arg) throw new UsageError('missing <unit>');
  const s = readUnitState(locateUnit(arg));
  const step = decideNext(s);
  return { ok: true, text: `${step.command}\n  ${step.reason}`, data: { unit: s.name, ...step } };
};
