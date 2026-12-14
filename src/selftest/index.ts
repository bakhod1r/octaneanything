// selftest: build an original in a scratch repo, plant wrong ports and one
// correct port, and check that diff and gate refuse every wrong one and accept
// the correct one. This is the proof that the checker checks.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURES as FIXTURES_V1, type Fixture } from './fixtures.js';
import { FIXTURES_V2 } from './fixtures-v2.js';
import { ROUND2_FIXTURE } from './round2.js';
import { HOST_FIXTURE } from './host.js';
import { CLOCK_FIXTURE } from './clock.js';
import { ROUND4_FIXTURES } from './round4.js';
const FIXTURES: Fixture[] = [...FIXTURES_V1, ROUND2_FIXTURE, HOST_FIXTURE, CLOCK_FIXTURE, ...FIXTURES_V2, ...ROUND4_FIXTURES];
import { recordUnit, diffUnit } from '../commands/core.js';
import { gateUnit } from '../commands/gate.js';
import { locateUnit, readRecording, readScenarios } from '../unit.js';
import { runSide, timing, useBundleCache } from '../runner/run.js';
import { CHANNELS, diffScenarioDetailed, type Channel } from '../diff.js';
import type { ScenarioResult } from '../types.js';
import { packageDir } from '../project.js';
import { supportedSources } from '../adapters/index.js';

export interface SelftestRound {
  source: string;
  port: string;
  expect: 'accept' | 'refuse';
  diff: 'accepted' | 'refused';
  gate: 'accepted' | 'refused';
  ok: boolean;
  detail: string;
}

export interface MutationResult {
  fixture: string;
  /** Channel -> planted ports that slip through when only that channel is switched off. */
  covered: Record<string, string[]>;
  uncovered: Channel[];
}

export interface SelftestOutcome {
  ok: boolean;
  rounds: SelftestRound[];
  mutation: MutationResult[];
  skipped: { source: string; reason: string }[];
  text: string;
}

function defaultProject(): string {
  const own = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  if (packageDir(own, 'octane') && fs.existsSync(path.join(own, 'node_modules'))) return own;
  return process.cwd();
}

/** Held-out budget of selftest's own gates: the gate's minimum by default, the full one with --thorough. */
const BUDGET = { quick: { fresh: 20, perturbed: 20 }, thorough: { fresh: 40, perturbed: 20 } };
const TIMINGS = process.env.OCTANE_ANYTHING_TIMINGS === '1';
const phase = { diffMs: 0, gateMs: 0 };

/**
 * Why a fixture is skipped. solid-js 2 cannot share node_modules with solid-js 1, so the solid2
 * demo unit has its own install (demo/solid2-counter/node_modules, `npm run setup:solid2`). `gate` and
 * `diff` on that unit resolve packages from that nested folder (the nearest one with node_modules),
 * so they can pass while selftest, which looks in --project (default: this package), finds nothing.
 */
export function notInstalledReason(fx: Pick<Fixture, 'source' | 'needs'>, project: string, missing: string[]): string {
  const base = `not installed in ${project}: ${missing.join(', ')}`;
  if (fx.source !== 'solid2') return base;
  const own = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const nested = path.join(own, 'demo', 'solid2-counter');
  if (path.resolve(project) !== nested && fx.needs.every((n) => packageDir(nested, n))) {
    return `${base}. They are installed in the nested project ${nested}/node_modules (which is why \`gate solid2-counter\` can pass); to run this round: \`octane-anything selftest --source solid2 --project demo/solid2-counter\``;
  }
  return `${base}; run \`npm run setup:solid2\` (installs solid-js 2 into demo/solid2-counter/node_modules), then \`octane-anything selftest --source solid2 --project demo/solid2-counter\``;
}

export async function selftest(opts: { project?: string; keep?: boolean; only?: string; thorough?: boolean } = {}): Promise<SelftestOutcome> {
  const project = path.resolve(opts.project ?? defaultProject());
  const rounds: SelftestRound[] = [];
  const mutation: MutationResult[] = [];
  const skipped: SelftestOutcome['skipped'] = [];
  const supported = supportedSources();
  const todo: Fixture[] = [];
  for (const fx of FIXTURES) {
    if (opts.only && fx.source !== opts.only && fx.label !== opts.only) continue;
    if (!supported.includes(fx.source)) {
      skipped.push({ source: fx.source, reason: 'adapter not in this build' });
      continue;
    }
    const missing = fx.needs.filter((n) => !packageDir(project, n));
    if (missing.length) {
      skipped.push({ source: fx.source, reason: notInstalledReason(fx, project, missing) });
      continue;
    }
    todo.push(fx);
  }
  // Fixtures are independent (own scratch repo, own child processes): run them in parallel, up to the CPU count.
  // Results are collected by position, so the report order does not depend on who finishes first.
  const budget = opts.thorough ? BUDGET.thorough : BUDGET.quick;
  const results: Awaited<ReturnType<typeof runFixture>>[] = new Array(todo.length);
  const t0 = Date.now();
  let nextIdx = 0;
  useBundleCache(true);
  try {
    const worker = async (): Promise<void> => {
      for (;;) {
        const k = nextIdx++;
        if (k >= todo.length) return;
        const t = Date.now();
        results[k] = await runFixture(todo[k]!, project, opts.keep === true, budget);
        if (TIMINGS) process.stderr.write(`[timing] ${(todo[k]!.label ?? todo[k]!.source).padEnd(10)} ${((Date.now() - t) / 1000).toFixed(1)}s\n`);
      }
    };
    const width = Math.max(1, Math.min(os.cpus().length, todo.length));
    await Promise.all(Array.from({ length: width }, worker));
  } finally {
    useBundleCache(false);
  }
  if (TIMINGS) process.stderr.write(`[timing] total      ${((Date.now() - t0) / 1000).toFixed(1)}s (${opts.thorough ? 'thorough' : 'quick'}, ${Math.min(os.cpus().length, todo.length)} workers)\n`);
  if (TIMINGS) {
    process.stderr.write(`[timing] summed over workers: bundling ${(timing.bundleMs / 1000).toFixed(1)}s in ${timing.bundles} bundle(s); child processes ${(timing.childMs / 1000).toFixed(1)}s in ${timing.children} run(s); diff ${(phase.diffMs / 1000).toFixed(1)}s, gate ${(phase.gateMs / 1000).toFixed(1)}s (each includes the bundling and child time above)\n`);
  }
  for (const r of results) {
    rounds.push(...r.rounds);
    if (r.mutation) mutation.push(r.mutation);
  }
  const ok = rounds.length > 0 && rounds.every((r) => r.ok) && mutation.every((m) => m.uncovered.length === 0);
  const lines: string[] = [];
  for (const r of rounds) {
    lines.push(`${r.ok ? 'ok  ' : 'FAIL'}  ${r.source.padEnd(8)} ${r.port.padEnd(38)} expect ${r.expect.padEnd(6)}  diff ${r.diff.padEnd(8)}  gate ${r.gate}`);
    if (!r.ok) lines.push('      ' + r.detail.split('\n').join('\n      '));
  }
  for (const s of skipped) lines.push(`skip  ${s.source.padEnd(8)} ${s.reason}`);
  for (const m of mutation) {
    const n = Object.keys(m.covered).length;
    lines.push(`mutation check (${m.fixture}): ${n}/${n + m.uncovered.length} channels each catch a planted port that nothing else catches${m.uncovered.length ? `; NOT covered: ${m.uncovered.join(', ')}` : ''}`);
  }
  const wrong = rounds.filter((r) => r.expect === 'refuse');
  const right = rounds.filter((r) => r.expect === 'accept');
  lines.push(`${wrong.filter((r) => r.ok).length}/${wrong.length} wrong ports refused, ${right.filter((r) => r.ok).length}/${right.length} correct ports accepted.`);
  if (skipped.length) lines.push(`Not covered by this run: ${[...new Set(skipped.map((s) => s.source))].join(', ')} (skipped sources are not counted as tested).`);
  lines.push(ok ? 'Selftest passed.' : 'Selftest failed.');
  return { ok, rounds, mutation, skipped, text: lines.join('\n') };
}

async function runFixture(fx: Fixture, project: string, keep: boolean, quickBudget: { fresh: number; perturbed: number }): Promise<{ rounds: SelftestRound[]; mutation?: MutationResult }> {
  const label = fx.label ?? fx.source;
  const budget = fx.budget ? { fresh: Math.max(fx.budget.fresh, quickBudget.fresh), perturbed: Math.max(fx.budget.perturbed, quickBudget.perturbed) } : quickBudget;
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), `octane-anything-selftest-${fx.source}-`));
  // Scratch repo borrows the project's installed packages.
  fs.symlinkSync(path.join(project, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'selftest', private: true, type: 'module' }));
  for (const [rel, src] of Object.entries(fx.files)) {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), src);
  }
  const unitDir = path.join(repo, 'octane-port', 'selftest');
  fs.mkdirSync(unitDir, { recursive: true });
  fs.writeFileSync(
    path.join(unitDir, 'unit.json'),
    JSON.stringify({ name: 'selftest', source: fx.source, original: fx.original, port: fx.port, ...(fx.unitExtra ?? {}) }, null, 2),
  );
  fs.writeFileSync(path.join(unitDir, 'scenarios.jsonl'), fx.scenarios.map((s) => JSON.stringify(s)).join('\n') + '\n');
  const portFile = path.join(repo, fx.port.file);
  const rounds: SelftestRound[] = [];
  try {
    const u = locateUnit(unitDir);
    const rec = await recordUnit(u);
    if (!rec.ok) {
      return { rounds: [{ source: label, port: '(record)', expect: 'accept', diff: 'refused', gate: 'refused', ok: false, detail: rec.text }] };
    }
    const broken = readRecording(u)?.results.filter((r) => r.observations[0]?.errors.length || r.fatal) ?? [];
    if (broken.length) {
      return { rounds: [{ source: label, port: '(original)', expect: 'accept', diff: 'refused', gate: 'refused', ok: false,
        detail: `the original itself fails: ${broken[0]!.fatal ?? broken[0]!.observations[0]!.errors.join('; ')}` }] };
    }
    const variants = [...fx.wrong.map((w) => ({ ...w, expect: 'refuse' as const })), { name: 'correct port', source: fx.correct, expect: 'accept' as const, gateOnly: false }];
    const recorded = readRecording(u)!.results;
    const portRuns: { name: string; results: ScenarioResult[]; recorded: ScenarioResult[] }[] = [];
    for (const v of variants) {
      fs.writeFileSync(portFile, v.source);
      if (fx.mutation && v.expect === 'refuse' && !v.gateOnly) {
        portRuns.push({ name: v.name, results: (await runSide(u, 'port', readScenarios(u).list)).results, recorded });
      }
      rounds.push(await judge(v));
    }
    for (const a of fx.alt ?? []) {
      // Recorded and judged under its own unit.json.
      fs.writeFileSync(path.join(unitDir, 'unit.json'), JSON.stringify({ name: 'selftest', source: fx.source, original: fx.original, port: fx.port, ...a.unitExtra }, null, 2));
      const ua = locateUnit(unitDir);
      const reca = await recordUnit(ua);
      if (!reca.ok) return { rounds: [...rounds, { source: label, port: a.name, expect: 'refuse', diff: 'accepted', gate: 'accepted', ok: false, detail: reca.text }] };
      fs.writeFileSync(portFile, a.source);
      portRuns.push({ name: a.name, results: (await runSide(ua, 'port', readScenarios(ua).list)).results, recorded: readRecording(ua)!.results });
      rounds.push(await judge({ name: a.name, source: a.source, expect: 'refuse', gateOnly: false }));
    }
    async function judge(v: { name: string; source: string; expect: 'accept' | 'refuse'; gateOnly?: boolean }): Promise<SelftestRound> {
      let diffOk = false;
      let gateOk = false;
      let detail = '';
      try {
        const t = Date.now();
        const d = await diffUnit(locateUnit(unitDir));
        phase.diffMs += Date.now() - t;
        diffOk = d.ok;
        detail += d.text;
      } catch (e) {
        detail += 'diff error: ' + (e as Error).message;
      }
      try {
        const t = Date.now();
        const g = await gateUnit(locateUnit(unitDir), { seed: 1234, ...budget });
        phase.gateMs += Date.now() - t;
        gateOk = g.ok;
        detail += '\n' + g.text;
      } catch (e) {
        detail += '\ngate error: ' + (e as Error).message;
      }
      const want = v.expect === 'accept';
      // A gate-only mistake is invisible to the recorded scenarios: diff accepts it, gate must not.
      const wantDiff = v.gateOnly ? true : want;
      return {
        source: label,
        port: v.name,
        expect: v.expect,
        diff: diffOk ? 'accepted' : 'refused',
        gate: gateOk ? 'accepted' : 'refused',
        ok: diffOk === wantDiff && gateOk === want,
        detail,
      };
    }
    if (fx.mutation) {
      // Switch each channel off in turn: some planted port must then look correct.
      const covered: Record<string, string[]> = {};
      const uncovered: Channel[] = [];
      // 'target' is excluded: targets resolve from the DOM, so a missing target always
      // comes with a DOM difference and cannot be the only thing that catches a port.
      for (const ch of CHANNELS.filter((c) => c !== 'target' && (fx.channels ? fx.channels.includes(c) : c !== 'host'))) {
        const slips = portRuns
          .filter((p) => p.recorded.every((e) => {
            const g = p.results.find((r) => r.name === e.name);
            return !!g && !diffScenarioDetailed(e, g, { disable: [ch] }).first;
          }))
          .map((p) => p.name);
        if (slips.length) covered[ch] = slips;
        else uncovered.push(ch);
      }
      return { rounds, mutation: { fixture: label, covered, uncovered } };
    }
  } finally {
    if (!keep) fs.rmSync(repo, { recursive: true, force: true });
  }
  return { rounds };
}
