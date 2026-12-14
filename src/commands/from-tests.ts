// record --from-tests: turn the project's existing component tests into scenarios.
//   record --from-tests [<unit>|--all] [--runner vitest|jest] [--only <glob>] [--approx allow|refuse]
//                       [--no-compositions] [--accept] [--dry-run]
import { UsageError } from '../unit.js';
import { runFromTests, type FromTestsResult } from '../from-tests/index.js';
import type { Runner } from '../from-tests/types.js';
import type { Command } from './index.js';

export function formatFromTests(r: FromTestsResult): string {
  const L: string[] = [];
  for (const run of r.runs) L.push(`${run.runner}: ${run.passed}/${run.tests} tests passed under capture${run.status ? ` (exit ${run.status})` : ''}`);
  L.push(`${r.testsSeen} test(s) rendered a component; ${r.rendersSeen} render(s)`);
  L.push(`scenarios emitted: ${r.emitted}${r.duplicates ? ` (+${r.duplicates} duplicate(s) merged)` : ''}; refused: ${r.refused}; rejected by verification: ${r.rejected}; recorded and verified: ${r.verified}`);
  if (r.refusedByReason.length) {
    L.push('refused, by reason:');
    for (const x of r.refusedByReason) L.push(`  ${String(x.count).padStart(3)}  ${x.reason}`);
  }
  for (const u of r.units) {
    L.push(`unit ${u.unit} (${u.key})${u.existed ? '' : u.bridged ? ' [bridged]' : ' [no unit yet]'}: emitted ${u.emitted}, refused by record ${u.refusedByRecord.length}, rejected ${u.rejected.length}, verified ${u.verified}; ${u.observationsCompared} observation(s) compared; focus differs after fireEvent/trigger (expected): ${u.focusExpected}`);
    for (const x of u.refusedByRecord) L.push(`  record refused: ${x.scenario}: ${x.why}`);
    for (const x of u.rejected) L.push(`  REJECTED: ${x.scenario}: ${x.why}`);
    if (u.recordError) L.push(`  record failed: ${u.recordError}`);
    if (u.accepted) L.push(`  accepted into scenarios.jsonl: ${u.accepted.written} generated line(s) (${u.accepted.replaced} replaced, ${u.accepted.removed} stale removed, ${u.accepted.droppedDuplicates.length} dropped as duplicates)`);
  }
  for (const w of r.warnings) L.push(`warning: ${w}`);
  if (r.dryRun) L.push('dry run: nothing was written.');
  else if (r.units.some((u) => u.written.length)) {
    L.push(`wrote scenarios.from-tests.jsonl (+ .rejected.jsonl, from-tests.report.json) in ${r.units.filter((u) => u.dir).length} unit dir(s).`);
    if (r.accept) L.push('scenarios.jsonl changed: run octane-anything record <unit> to refresh the recording.');
    else L.push('Review the diff, then re-run with --accept to append the verified scenarios to scenarios.jsonl.');
  }
  return L.join('\n');
}

export const fromTests: Command = async (input) => {
  const f = input.flags;
  const runner = f.runner;
  if (runner !== undefined && runner !== 'vitest' && runner !== 'jest') throw new UsageError('--runner must be vitest or jest');
  const approx = f.approx;
  if (approx !== undefined && approx !== 'allow' && approx !== 'refuse') throw new UsageError('--approx must be allow or refuse');
  const unit = input.positional[0];
  if (unit && f.all === true) throw new UsageError('give a <unit> or --all, not both');
  const r = await runFromTests({
    ...(unit ? { unit } : {}),
    ...(typeof f.project === 'string' ? { repo: f.project } : {}),
    ...(runner ? { runner: runner as Runner } : {}),
    ...(typeof f.only === 'string' ? { only: f.only } : {}),
    ...(approx ? { approx: approx as 'allow' | 'refuse' } : {}),
    compositions: f['no-compositions'] !== true && f.compositions !== false,
    accept: f.accept === true,
    dryRun: f['dry-run'] === true,
  });
  return { ok: r.ok, text: formatFromTests(r), data: r as unknown as Record<string, unknown> };
};
