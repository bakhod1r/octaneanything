// confidence: mutation testing of a port. Make many small deliberate bugs in the
// port's own source, run the recorded scenarios against each, and count how many
// the scenarios catch. The user's port file is only ever read.
import fs from 'node:fs';
import { safeWrite } from '../fsafe.js';
import os from 'node:os';
import path from 'node:path';
import type * as esbuild from 'esbuild';
import type { Difference, Scenario, ScenarioResult } from '../types.js';
import { bundleSide } from '../bundle.js';
import { loadOctaneCompiler, octaneAdapter } from '../adapters/octane.js';
import type { SourceAdapter } from '../adapters/types.js';
import { diffScenario, diffScenarioDetailed, formatDifference } from '../diff.js';
import { freshScenario, freshSteps, harvestWords, perturbedScenario, rng } from '../fuzz.js';
import { bundleContext, runSide, type SideRun } from '../runner/run.js';
import { sha256 } from '../project.js';
import { acceptedDivergences, portPath, readKnownDiffs, readRecording, readScenarios, UsageError, type Unit } from '../unit.js';
import { staleness } from '../commands/core.js';
import { applySite, enumerate, OPERATORS, type Candidate, type Operator } from './operators.js';
import { lineCol } from './tokens.js';

export type MutantStatus = 'killed' | 'survived' | 'killed-by-fuzz';
export type KillKind = 'difference' | 'crash' | 'timeout' | 'fuzz';

export interface MutantResult {
  id: number;
  operator: string;
  line: number;
  col: number;
  file: string;
  /** The source line(s) the mutation touches: before and after, one line each. */
  original: string;
  mutated: string;
  description: string;
  suggestion: string;
  status: MutantStatus;
  killedBy?: KillKind;
  /** First difference from the recording (killed), or the fuzz difference, as printed by diff. */
  difference?: string;
  /** The same difference, structured (the fields known-diffs.jsonl matches on). */
  first?: { scenario: string; at: 'mount' | number; where: string; expected: string; got: string };
  ms: number;
}

export interface OperatorStats {
  /** Candidate sites found. */
  generated: number;
  /** Did not compile (or the bundle failed): discarded. */
  invalid: number;
  /** Compiled to the same code as the original: discarded. */
  identical: number;
  run: number;
  killed: number;
  killedByFuzz: number;
  survived: number;
}

export interface ConfidenceOptions {
  max?: number;
  seed?: number;
  jobs?: number;
  /** Per scenario, in ms (the unit's timeoutMs when omitted). */
  timeout?: number;
  fuzz?: boolean;
  fuzzFresh?: number;
  fuzzPerturbed?: number;
  only?: string[];
  skip?: string[];
  /** Extra operators beyond the built-in table (tests use this to inject broken mutants). */
  extraOperators?: Operator[];
  /** Write <unit>/report/confidence.json (default true). */
  write?: boolean;
  progress?: (done: number, total: number) => void;
}

export interface ConfidenceReport {
  unit: string;
  port: string;
  portSha256: string;
  seed: number;
  max: number;
  fuzz: boolean;
  stale: string[];
  counts: {
    candidates: number;
    invalid: number;
    identical: number;
    duplicate: number;
    valid: number;
    run: number;
    killed: number;
    killedByFuzz: number;
    survived: number;
  };
  /** Kills split by how they showed: a scenario differed, the run crashed, or timed out. */
  killKinds: { difference: number; crash: number; timeout: number };
  /** killed / (killed + survived + killedByFuzz): scenarios only. null when nothing ran. */
  score: number | null;
  /** (killed + killedByFuzz) / run; only with --fuzz. */
  scoreWithFuzz: number | null;
  byOperator: Record<string, OperatorStats>;
  /** Survivors, most important first. */
  survivors: MutantResult[];
  mutants: MutantResult[];
  scope: string;
  caveats: string[];
  durationMs: number;
}

export const DEFAULT_MAX = 60;
export const SCOPE = 'only the port file itself is mutated; files it imports (child components, helpers) are not (v1)';
export const CAVEATS = [
  'Some survivors are equivalent mutants (they change no behavior); the tool cannot tell which.',
  'Mutation covers only the port\'s own file, not the files it imports.',
  'A high score shows the scenarios are sensitive to these kinds of bugs, not that the port is correct.',
];

export function selectOperators(only?: string[], skip?: string[]): Operator[] {
  const known = new Set(OPERATORS.map((o) => o.name));
  for (const n of [...(only ?? []), ...(skip ?? [])]) {
    if (!known.has(n)) throw new UsageError(`unknown operator "${n}" (known: ${[...known].join(', ')})`);
  }
  return OPERATORS.filter((o) => (!only?.length || only.includes(o.name)) && !(skip ?? []).includes(o.name));
}

// ---- validation: does the mutant compile? -----------------------------------

interface Compiled {
  ok: boolean;
  code?: string;
  reason?: string;
}

type Compiler = Awaited<ReturnType<typeof loadOctaneCompiler>>;

/** The same compile call the Octane adapter makes. */
export function compileSource(compiler: Compiler, source: string, filename: string): Compiled {
  try {
    const r = compiler.compile(source, filename, { mode: 'client', dev: true, hmr: false });
    const errors = (r.diagnostics ?? []).filter((d) => d.severity === 'error');
    if (errors.length) return { ok: false, reason: errors.map((d) => `${d.code}: ${d.message}`).join('; ') };
    return { ok: true, code: r.code };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

// ---- running one mutant ------------------------------------------------------

/**
 * Port side, with one file swapped: the bundle is built from a temporary copy of the
 * port file; relative imports in it resolve against the real directory. Nothing is
 * written next to the real port.
 */
function redirectImports(tmpFile: string, realDir: string): esbuild.Plugin {
  return {
    name: 'octane-anything:confidence-redirect',
    setup(build) {
      build.onResolve({ filter: /^\.\.?(\/|$)/ }, async (args) => {
        if (args.importer !== tmpFile) return undefined;
        const r = await build.resolve(args.path, { resolveDir: realDir, kind: args.kind, importer: args.importer });
        return r.errors.length ? { errors: r.errors } : { path: r.path, external: r.external, namespace: r.namespace, sideEffects: r.sideEffects };
      });
    },
  };
}

function mutantAdapter(tmpFile: string, realDir: string): SourceAdapter {
  return {
    ...octaneAdapter,
    async plugins(ctx) {
      return [redirectImports(tmpFile, realDir), ...(await octaneAdapter.plugins(ctx))];
    },
  };
}

async function bundleMutant(u: Unit, source: string, tmpRoot: string, id: string) {
  const real = bundleContext(u, 'port');
  const dir = path.join(tmpRoot, id);
  fs.mkdirSync(dir, { recursive: true });
  const tmpFile = path.join(dir, path.basename(real.file));
  fs.writeFileSync(tmpFile, source);
  const bundle = await bundleSide(mutantAdapter(tmpFile, path.dirname(real.file)), { ...real, file: tmpFile }, 'port');
  return bundle;
}

function cleanBundle(file: string): void {
  // bundleSide writes into <project>/node_modules/.cache/octane-anything/<hash>/; that folder is ours.
  const dir = path.dirname(file);
  if (path.basename(path.dirname(dir)) === 'octane-anything') fs.rmSync(dir, { recursive: true, force: true });
}

function withTimeout(u: Unit, timeout?: number): Unit {
  return timeout === undefined ? u : { ...u, config: { ...u.config, timeoutMs: timeout } };
}

type Outcome = { kind: 'killed'; by: KillKind; difference: string; first?: Difference } | { kind: 'survived' } | { kind: 'invalid'; reason: string };

function compare(u: Unit, expected: ScenarioResult[], got: SideRun, known: ReturnType<typeof readKnownDiffs>['list']): Difference | null {
  for (const e of expected) {
    const g = got.results.find((r) => r.name === e.name);
    if (!g) return { scenario: e.name, at: 'mount', where: 'run', expected: 'scenario present', got: 'not run' };
    const r = diffScenarioDetailed(e, g, { ignore: u.config.ignore ?? [], known, accept: acceptedDivergences(u) });
    if (r.first) return r.first;
  }
  if (got.blocked.length) return { scenario: expected[0]?.name ?? '', at: 'mount', where: 'run', expected: 'no source-framework imports', got: `blocked: ${got.blocked.join(', ')}` };
  return null;
}

function classify(d: Difference): KillKind {
  if (/timed out/.test(d.got)) return 'timeout';
  if (d.where === 'run') return 'crash';
  return 'difference';
}

async function runMutant(u: Unit, source: string, scenarios: Scenario[], expected: ScenarioResult[], known: ReturnType<typeof readKnownDiffs>['list'], tmpRoot: string, id: string, timeout?: number): Promise<Outcome> {
  let bundle;
  try {
    bundle = await bundleMutant(u, source, tmpRoot, id);
  } catch (e) {
    const err = e as { errors?: { text: string }[]; message: string };
    return { kind: 'invalid', reason: `bundle failed: ${err.errors?.map((x) => x.text).join('; ') ?? err.message}` };
  }
  try {
    const run = await runSide(withTimeout(u, timeout), 'port', scenarios, { bundle });
    const d = compare(u, expected, run, known);
    return d ? { kind: 'killed', by: classify(d), difference: formatDifference(d), first: d } : { kind: 'survived' };
  } catch (e) {
    const m = (e as Error).message;
    return { kind: 'killed', by: /exit null/.test(m) ? 'timeout' : 'crash', difference: m.split('\n')[0]! };
  } finally {
    cleanBundle(bundle.file);
    fs.rmSync(path.join(tmpRoot, id), { recursive: true, force: true });
  }
}

// ---- sampling ----------------------------------------------------------------

/** Pick `max` items evenly across operators, then across positions, reproducibly from `seed`. */
export function sample<T extends { operator: string; start: number }>(items: T[], max: number, seed: number): T[] {
  if (items.length <= max) return items;
  const r = rng(seed);
  const groups = new Map<string, T[]>();
  for (const it of items) (groups.get(it.operator) ?? groups.set(it.operator, []).get(it.operator)!).push(it);
  // Within an operator: a seeded shuffle, so repeats of a site pattern are spread out.
  const pools = [...groups.values()].map((g) => {
    const a = [...g];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [a[i], a[j]] = [a[j]!, a[i]!];
    }
    return a;
  });
  const chosen = new Set<T>();
  for (let round = 0; chosen.size < max; round++) {
    let any = false;
    for (const p of pools) {
      const x = p[round];
      if (x === undefined) continue;
      any = true;
      chosen.add(x);
      if (chosen.size >= max) break;
    }
    if (!any) break;
  }
  return items.filter((x) => chosen.has(x));
}

async function pool<T, R>(items: T[], jobs: number, fn: (x: T, i: number) => Promise<R>, tick?: () => void): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length || failed) return;
      try {
        out[i] = await fn(items[i]!, i);
        tick?.();
      } catch (e) {
        failed = true; // no new mutants are started once one worker fails
        throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, items.length)) }, worker));
  return out;
}

const lineOf = (src: string, offset: number): { text: string; start: number; end: number } => {
  const start = src.lastIndexOf('\n', offset - 1) + 1;
  const e = src.indexOf('\n', offset);
  return { text: src.slice(start, e < 0 ? src.length : e), start, end: e < 0 ? src.length : e };
};

const squash = (s: string) => {
  const t = s.trim().replace(/\s+/g, ' ');
  return t.length > 140 ? t.slice(0, 137) + '...' : t;
};

// ---- the run -----------------------------------------------------------------

export async function confidenceUnit(u: Unit, opts: ConfidenceOptions = {}): Promise<ConfidenceReport> {
  const t0 = Date.now();
  const max = opts.max ?? DEFAULT_MAX;
  const seed = opts.seed ?? 1;
  const jobs = Math.max(1, opts.jobs ?? Math.max(1, Math.floor(os.cpus().length / 2)));
  const operators = [...selectOperators(opts.only, opts.skip), ...(opts.extraOperators ?? [])];
  const rec = readRecording(u);
  if (!rec) throw new UsageError(`no recording for ${u.config.name}; run: octane-anything record ${u.dir}`);
  const file = portPath(u);
  if (!fs.existsSync(file)) throw new UsageError(`port file not found: ${file}`);
  if (!/\.tsrx$/.test(file)) throw new UsageError(`confidence mutates .tsrx ports; ${file} is not one`);
  const before = sha256(fs.readFileSync(file));
  const source = fs.readFileSync(file, 'utf8');
  const scenarios = readScenarios(u).list.filter((s) => rec.results.some((r) => r.name === s.name));
  const known = readKnownDiffs(u).list;
  const ctx = bundleContext(u, 'port');
  const compiler = await loadOctaneCompiler(ctx.projectRoot);
  const base = compileSource(compiler, source, file);
  if (!base.ok) throw new UsageError(`the port does not compile: ${base.reason}`);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-confidence-'));
  try {
    // The unmutated port must match the recording, or every kill would be meaningless.
    const baseline = await runMutant(u, source, scenarios, rec.results, known, tmpRoot, 'baseline', opts.timeout);
    if (baseline.kind !== 'survived') {
      throw new UsageError(
        baseline.kind === 'killed'
          ? `the unmutated port already differs from the recording (${baseline.difference}). Run \`octane-anything diff ${u.config.name}\` to see every difference, fix the port, then run confidence again`
          : `the unmutated port could not be bundled: ${baseline.reason}`,
      );
    }

    // Enumerate, then validate every candidate by compiling it.
    const all = enumerate(source, operators);
    const stats: Record<string, OperatorStats> = {};
    for (const op of operators) stats[op.name] = { generated: 0, invalid: 0, identical: 0, run: 0, killed: 0, killedByFuzz: 0, survived: 0 };
    const seenSource = new Set<string>([source]);
    const valid: (Candidate & { mutatedSource: string })[] = [];
    let invalid = 0;
    let identical = 0;
    let duplicate = 0;
    for (const c of all) {
      const st = stats[c.operator]!;
      st.generated++;
      const mutated = applySite(source, c);
      if (seenSource.has(mutated)) {
        // The same text by another route: counted once.
        duplicate++;
        st.generated--;
        continue;
      }
      seenSource.add(mutated);
      const r = compileSource(compiler, mutated, file);
      if (!r.ok) {
        invalid++;
        st.invalid++;
        continue;
      }
      if (r.code === base.code) {
        identical++;
        st.identical++;
        continue;
      }
      valid.push({ ...c, mutatedSource: mutated });
    }
    const picked = sample(valid, max, seed);

    let done = 0;
    const total = picked.length;
    const outcomes = await pool(
      picked,
      jobs,
      async (c, i) => {
        const t = Date.now();
        const o = await runMutant(u, c.mutatedSource, scenarios, rec.results, known, tmpRoot, String(i), opts.timeout);
        return { o, ms: Date.now() - t };
      },
      () => {
        done++;
        opts.progress?.(done, total);
      },
    );

    const mutants: MutantResult[] = [];
    picked.forEach((c, i) => {
      const { o, ms } = outcomes[i]!;
      const st = stats[c.operator]!;
      if (o.kind === 'invalid') {
        // Failed only at bundle time: also invalid, not run.
        invalid++;
        st.invalid++;
        return;
      }
      const { line, col } = lineCol(source, c.start);
      const orig = squash(source.slice(lineOf(source, c.start).start, lineOf(source, Math.max(c.end - 1, c.start)).end));
      const mutEnd = Math.max(c.start + c.replacement.length - 1, c.start);
      const mut = squash(c.mutatedSource.slice(lineOf(c.mutatedSource, c.start).start, lineOf(c.mutatedSource, mutEnd).end));
      const r: MutantResult = {
        id: i,
        operator: c.operator,
        line,
        col,
        file: path.relative(u.repo, file).split(path.sep).join('/'),
        original: orig,
        mutated: mut,
        description: c.description,
        suggestion: c.suggestion,
        status: o.kind === 'killed' ? 'killed' : 'survived',
        ms,
      };
      if (o.kind === 'killed') {
        r.killedBy = o.by;
        r.difference = o.difference;
        if (o.first) r.first = { scenario: o.first.scenario, at: o.first.at, where: o.first.where, expected: o.first.expected, got: o.first.got };
        st.killed++;
      } else st.survived++;
      st.run++;
      mutants.push(r);
    });

    // Optional: survivors through held-out fuzz with a fixed seed.
    if (opts.fuzz) {
      const survivors = mutants.filter((m) => m.status === 'survived');
      if (survivors.length) await fuzzSurvivors(u, survivors, picked, scenarios, rec.results, known, tmpRoot, { seed, fresh: opts.fuzzFresh ?? 25, perturbed: opts.fuzzPerturbed ?? 25, jobs, timeout: opts.timeout });
      for (const m of survivors) {
        if (m.status === 'killed-by-fuzz') {
          const st = stats[m.operator]!;
          st.survived--;
          st.killedByFuzz++;
        }
      }
    }

    const killed = mutants.filter((m) => m.status === 'killed').length;
    const killedByFuzz = mutants.filter((m) => m.status === 'killed-by-fuzz').length;
    const survived = mutants.filter((m) => m.status === 'survived').length;
    const run = mutants.length;
    const weight = new Map(operators.map((o) => [o.name, o.weight]));
    const survivors = mutants
      .filter((m) => m.status === 'survived')
      .sort((a, b) => (weight.get(b.operator) ?? 0) - (weight.get(a.operator) ?? 0) || a.line - b.line || a.col - b.col || a.id - b.id);
    const kinds = { difference: 0, crash: 0, timeout: 0 };
    for (const m of mutants) if (m.status === 'killed' && m.killedBy && m.killedBy !== 'fuzz') kinds[m.killedBy]++;
    const report: ConfidenceReport = {
      unit: u.config.name,
      port: path.relative(u.repo, file).split(path.sep).join('/'),
      portSha256: before,
      seed,
      max,
      fuzz: !!opts.fuzz,
      stale: staleness(u),
      counts: { candidates: all.length - duplicate, invalid, identical, duplicate, valid: valid.length, run, killed, killedByFuzz, survived },
      killKinds: kinds,
      score: run ? killed / (killed + killedByFuzz + survived) : null,
      scoreWithFuzz: opts.fuzz && run ? (killed + killedByFuzz) / run : null,
      byOperator: stats,
      survivors,
      mutants,
      scope: SCOPE,
      caveats: CAVEATS,
      durationMs: Date.now() - t0,
    };
    return report;
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    const after = sha256(fs.readFileSync(file));
    if (after !== before) throw new Error(`BUG: the port file changed during confidence (${file}); this tool never writes it`);
  }
}

async function fuzzSurvivors(
  u: Unit,
  survivors: MutantResult[],
  picked: (Candidate & { mutatedSource: string })[],
  scenarios: Scenario[],
  recorded: ScenarioResult[],
  known: ReturnType<typeof readKnownDiffs>['list'],
  tmpRoot: string,
  o: { seed: number; fresh: number; perturbed: number; jobs: number; timeout: number | undefined },
): Promise<void> {
  // Cases come from the original (as fuzzUnit does); each survivor is then run through them.
  const r = rng(o.seed);
  const probeRun = await runSide(u, 'original', scenarios.length ? scenarios : [{ name: 'probe', props: {}, steps: [] }], { probe: true });
  const probe = probeRun.probe ?? { elements: [] };
  const words = harvestWords(recorded.length ? recorded : probeRun.results);
  const cases: Scenario[] = [];
  const fake = u.config.clock === 'fake';
  for (let i = 0; i < o.fresh; i++) cases.push(freshScenario(r, scenarios, probe, words, `fuzz-${o.seed}-fresh-${i}`, fake));
  const withProps = scenarios.filter((s) => Object.keys(s.props).length || s.steps.some((st) => st.do === 'rerender'));
  for (let i = 0, tries = 0; i < o.perturbed && withProps.length && tries < o.perturbed * 4; tries++) {
    const from = withProps[Math.floor(r() * withProps.length)]!;
    const sc = perturbedScenario(r, from, `fuzz-${o.seed}-perturbed-${i}`, (p) => freshSteps(r, p, probe, words, fake), fake);
    if (JSON.stringify(sc.props) === JSON.stringify(from.props) && JSON.stringify(sc.steps.slice(0, from.steps.length)) === JSON.stringify(from.steps)) continue;
    cases.push(sc);
    i++;
  }
  if (!cases.length) return;
  const [a, b] = await Promise.all([runSide(u, 'original', cases, { bundle: probeRun.bundle }), runSide(u, 'original', cases, { bundle: probeRun.bundle })]);
  const usable = cases.map((_, i) => i).filter((i) => !diffScenario(a.results[i]!, b.results[i]!));
  await pool(survivors, o.jobs, async (m) => {
    const c = picked[m.id]!;
    let bundle;
    try {
      bundle = await bundleMutant(u, c.mutatedSource, tmpRoot, `fz${m.id}`);
      const run = await runSide(withTimeout(u, o.timeout), 'port', cases, { bundle });
      for (const i of usable) {
        const d = diffScenarioDetailed(a.results[i]!, run.results[i]!, { ignore: u.config.ignore ?? [], known, anyScenario: true, accept: acceptedDivergences(u) }).first;
        if (d) {
          m.status = 'killed-by-fuzz';
          m.killedBy = 'fuzz';
          m.difference = formatDifference(d);
          m.first = { scenario: d.scenario, at: d.at, where: d.where, expected: d.expected, got: d.got };
          return;
        }
      }
    } catch (e) {
      m.status = 'killed-by-fuzz';
      m.killedBy = 'fuzz';
      m.difference = (e as Error).message.split('\n')[0]!;
    } finally {
      if (bundle) cleanBundle(bundle.file);
      fs.rmSync(path.join(tmpRoot, `fz${m.id}`), { recursive: true, force: true });
    }
  });
}

// ---- output ------------------------------------------------------------------

export const pct = (x: number | null): string => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);

/** The part of a report that does not depend on timing or on where the repo sits. */
export function stableView(r: ConfidenceReport): unknown {
  const { durationMs: _d, mutants, survivors, ...rest } = r;
  const strip = (m: MutantResult) => {
    const { ms: _m, ...x } = m;
    return x;
  };
  return { ...rest, mutants: mutants.map(strip), survivors: survivors.map(strip) };
}

export function formatReport(r: ConfidenceReport, topSurvivors = 25): string {
  const c = r.counts;
  const L: string[] = [];
  L.push(`confidence ${r.unit}: ${r.port} (seed ${r.seed})`);
  L.push(`score: ${pct(r.score)}  (${c.killed} killed / ${c.killed + c.killedByFuzz + c.survived} valid mutants run${r.fuzz ? '; scenarios only' : ''})`);
  L.push(`  killed ${c.killed} (differences ${r.killKinds.difference}, crash ${r.killKinds.crash}, timeout ${r.killKinds.timeout}), survived ${c.survived}${r.fuzz ? `, killed only by fuzz ${c.killedByFuzz}` : ''}`);
  if (r.fuzz) L.push(`  with held-out fuzz (not committed evidence): ${pct(r.scoreWithFuzz)}`);
  L.push(`  invalid (did not compile or bundle, discarded, not counted): ${c.invalid}; identical compiled output (discarded): ${c.identical}`);
  L.push(`  ${c.candidates} candidate site(s), ${c.valid} valid, ${c.run} run${c.run < c.valid ? ` (sampled from ${c.valid} with --max ${r.max})` : ''}`);
  L.push('');
  L.push('by operator (run / killed / survived / invalid):');
  for (const [name, s] of Object.entries(r.byOperator)) {
    if (!s.generated) continue;
    L.push(`  ${name.padEnd(22)} ${String(s.run).padStart(3)} ${String(s.killed + s.killedByFuzz).padStart(3)} ${String(s.survived).padStart(3)} ${String(s.invalid).padStart(3)}`);
  }
  if (r.survivors.length) {
    L.push('');
    L.push(`${r.survivors.length} surviving mutant(s), most important first (nothing in the scenarios notices these bugs):`);
    r.survivors.slice(0, topSurvivors).forEach((m, i) => {
      L.push(`${i + 1}. [${m.operator}] ${m.file}:${m.line}:${m.col}  ${m.description}`);
      L.push(`     was:  ${m.original}`);
      L.push(`     now:  ${m.mutated}`);
      L.push(`     to kill it: ${m.suggestion}`);
    });
    if (r.survivors.length > topSurvivors) L.push(`... and ${r.survivors.length - topSurvivors} more (see report/confidence.json)`);
  } else if (c.run) L.push('', 'No mutant survived.');
  if (r.stale.length) {
    L.push('');
    for (const s of r.stale) L.push(`warning: ${s}`);
  }
  L.push('');
  L.push(`Scope: ${r.scope}.`);
  for (const k of r.caveats) L.push(`Note: ${k}`);
  L.push(`${(r.durationMs / 1000).toFixed(1)}s`);
  return L.join('\n');
}

export function writeReport(u: Unit, r: ConfidenceReport): string {
  const dir = path.join(u.dir, 'report');
  const f = path.join(dir, 'confidence.json');
  safeWrite(u.repo, f, JSON.stringify(r, null, 2) + '\n');
  return f;
}
