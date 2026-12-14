// End to end on copies of demo/counter: real bundles, real child processes. Needs the
// built tool (npm test builds first); skipped with a visible reason when dist/ lacks it.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { demoRepo, ROOT } from '../e2e/helpers.js';
import type * as RunMod from '../../src/confidence/run.js';
import type * as CmdMod from '../../src/commands/confidence.js';
import type * as UnitMod from '../../src/unit.js';
import type * as CoreMod from '../../src/commands/core.js';
import type { Operator } from '../../src/confidence/operators.js';
import { sha256 } from '../../src/project.js';

const DIST = process.env.OCTANE_ANYTHING_DIST ?? path.join(ROOT, 'dist');
const built = fs.existsSync(path.join(DIST, 'confidence', 'run.js')) && fs.existsSync(path.join(DIST, 'commands', 'confidence.js'));
const load = <T>(rel: string) => import(pathToFileURL(path.join(DIST, rel)).href) as Promise<T>;

describe.skipIf(!built)('confidence on demo/counter', () => {
  const setup = async () => {
    const [run, cmd, unit, core] = await Promise.all([load<typeof RunMod>('confidence/run.js'), load<typeof CmdMod>('commands/confidence.js'), load<typeof UnitMod>('unit.js'), load<typeof CoreMod>('commands/core.js')]);
    const repo = demoRepo(['counter']);
    const dir = path.join(repo, 'octane-port', 'counter');
    return { run, cmd, unit, core, repo, dir, port: path.join(repo, 'demo', 'counter', 'Counter.tsrx'), u: () => unit.locateUnit(dir) };
  };

  it('is deterministic, never touches the port file, and kills the handler-removal mutants', async () => {
    const { run, repo, port, u } = await setup();
    const before = sha256(fs.readFileSync(port));
    const a = await run.confidenceUnit(u(), { seed: 7, max: 12, jobs: 4, write: false });
    const b = await run.confidenceUnit(u(), { seed: 7, max: 12, jobs: 2, write: false });
    expect(sha256(fs.readFileSync(port))).toBe(before);
    expect(JSON.stringify(run.stableView(a))).toBe(JSON.stringify(run.stableView(b)));
    expect(a.counts.run).toBe(12);
    // a different seed samples a different set
    const c = await run.confidenceUnit(u(), { seed: 8, max: 12, write: false });
    expect(c.mutants.map((m) => m.description)).not.toEqual(a.mutants.map((m) => m.description));
    // the increment button's handler: removing it is caught
    const all = await run.confidenceUnit(u(), { max: 100, only: ['handler-removal'], write: false });
    const inc = all.mutants.find((m) => m.line === 6 && m.operator === 'handler-removal')!;
    expect(inc.status).toBe('killed');
    expect(inc.file).toBe('demo/counter/Counter.tsrx');
    expect(inc.original).toContain('onClick={() => setCount(count + step)}');
    expect(inc.mutated).not.toContain('onClick');
    // no leftover bundle caches or temp copies beside the real port
    expect(fs.readdirSync(path.dirname(port)).sort()).toEqual(['Counter.tsrx', 'Counter.tsx', 'Counter.wrong.tsrx']);
    void repo;
  });

  it('the port checksum is unchanged when the run is interrupted by an error', async () => {
    const { run, port, u } = await setup();
    const before = sha256(fs.readFileSync(port));
    let n = 0;
    await expect(
      run.confidenceUnit(u(), {
        max: 20,
        jobs: 2,
        write: false,
        progress: () => {
          if (++n === 3) throw new Error('interrupted on purpose');
        },
      }),
    ).rejects.toThrow('interrupted on purpose');
    expect(sha256(fs.readFileSync(port))).toBe(before);
  });

  it('a mutant that does not compile is discarded as invalid, never killed or survived', async () => {
    const { run, u } = await setup();
    const broken: Operator = { name: 'broken', summary: 'x', weight: 1, find: ({ tokens }) => [{ start: tokens[0]!.start, end: tokens[0]!.end, replacement: '))) @{', description: 'x', suggestion: 'x' }] };
    const r = await run.confidenceUnit(u(), { max: 100, only: ['handler-removal'], extraOperators: [broken], write: false });
    expect(r.byOperator.broken).toMatchObject({ generated: 1, invalid: 1, run: 0, killed: 0, survived: 0 });
    expect(r.counts.invalid).toBe(1);
    expect(r.mutants.some((m) => m.operator === 'broken')).toBe(false);
    expect(r.counts.killed + r.counts.survived).toBe(r.counts.run);
  });

  it('weak scenarios (mount only) score lower and the survivors name the handlers', async () => {
    const { run, core, unit, dir, u } = await setup();
    const full = await run.confidenceUnit(u(), { max: 100, write: false });
    expect(full.counts.survived).toBe(0);
    expect(full.score).toBe(1);
    fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), '{"name":"mount","props":{}}\n');
    const rec = await core.recordUnit(unit.locateUnit(dir));
    expect(rec.ok).toBe(true);
    const weak = await run.confidenceUnit(u(), { max: 100, write: false });
    expect(weak.score!).toBeLessThan(full.score!);
    expect(weak.score!).toBeLessThan(0.8);
    const removed = weak.survivors.filter((m) => m.operator === 'handler-removal');
    expect(removed.map((m) => `${m.file}:${m.line}`).sort()).toEqual(['demo/counter/Counter.tsrx:10', 'demo/counter/Counter.tsrx:6']);
    expect(removed.find((m) => m.line === 6)!.suggestion).toBe('no scenario clicks <button> {label + \': \' + count}');
    expect(removed.find((m) => m.line === 10)!.suggestion).toBe('no scenario clicks <button> "Reset"');
    // survivors are listed most important first: handlers before cosmetic changes
    expect(weak.survivors[0]!.operator).toBe('handler-removal');
    const text = run.formatReport(weak);
    expect(text).toContain('demo/counter/Counter.tsrx:6:');
    expect(text).toContain('to kill it: no scenario clicks <button> "Reset"');
    expect(text).toContain('equivalent mutants');
  });

  it('a mutant that differs only at an accepted known difference is not killed', async () => {
    const { run, dir, u } = await setup();
    const only: RunMod.ConfidenceOptions = { max: 100, only: ['attr-removal'], write: false };
    const target = (r: RunMod.ConfidenceReport) => r.mutants.find((m) => m.line === 8 && m.description.startsWith('class attribute removed'))!;
    let r = await run.confidenceUnit(u(), only);
    expect(target(r).status).toBe('killed');
    const known: string[] = [];
    // accept each place the mutant shows up until none is left
    for (let i = 0; i < 12 && target(r).status === 'killed'; i++) {
      const d = target(r).first!;
      known.push(JSON.stringify({ scenario: d.scenario, at: d.at, path: d.where, reason: 'test: accepted' }));
      fs.writeFileSync(path.join(dir, 'known-diffs.jsonl'), known.join('\n') + '\n');
      r = await run.confidenceUnit(u(), only);
    }
    expect(known.length).toBeGreaterThan(0);
    expect(target(r).status).toBe('survived');
    // other mutants (a differing path not in the list) are still killed
    expect(r.mutants.filter((m) => m.status === 'killed').length).toBeGreaterThan(0);
  });

  it('gate check: pass, fail below the minimum, and skip with no valid mutants', async () => {
    const { cmd, run, dir, u } = await setup();
    const pass = await cmd.confidenceGateCheck(u(), { min: 90, max: 100 });
    expect(pass).toMatchObject({ name: 'confidence', status: 'pass', data: { survived: 0, scorePercent: 100 } });
    // the counter has no hooks with dependency arrays: zero valid mutants is a skip, never a pass
    const none = await run.confidenceUnit(u(), { only: ['deps-empty'], write: false });
    expect(none.counts.run).toBe(0);
    expect(none.score).toBeNull();
    const skip = await cmd.confidenceGateCheck(u(), { min: 0, only: ['deps-empty'] });
    expect(skip.status).toBe('skip');
    expect(skip.reason).toContain('no valid mutants');
    fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), '{"name":"mount","props":{}}\n');
    const core = await load<typeof CoreMod>('commands/core.js');
    const unit = await load<typeof UnitMod>('unit.js');
    await core.recordUnit(unit.locateUnit(dir));
    const fail = await cmd.confidenceGateCheck(u(), { min: 100, max: 100 });
    expect(fail.status).toBe('fail');
    expect(fail.reason).toContain('below the minimum 100%');
    expect((fail.details as { survivors: unknown[] }).survivors.length).toBeGreaterThan(0);
  });

  it('writes report/confidence.json with the full data', async () => {
    const { run, dir, u } = await setup();
    const r = await run.confidenceUnit(u(), { max: 5 });
    const file = run.writeReport(u(), r);
    expect(file).toBe(path.join(dir, 'report', 'confidence.json'));
    const j = JSON.parse(fs.readFileSync(file, 'utf8')) as RunMod.ConfidenceReport;
    expect(Object.keys(j).sort()).toEqual(['byOperator', 'caveats', 'counts', 'durationMs', 'fuzz', 'killKinds', 'max', 'mutants', 'port', 'portSha256', 'score', 'scoreWithFuzz', 'scope', 'seed', 'stale', 'survivors', 'unit'].sort());
    expect(j.scope).toContain('port file itself');
  });
});
