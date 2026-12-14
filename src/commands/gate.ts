// gate: the port is done only when every check passes AND the held-out check
// actually ran with enough cases. Three outcomes: pass, fail, not-verified.
import fs from 'node:fs';
import path from 'node:path';
import type { CheckResult, KnownDiff, Scenario, ScenarioResult } from '../types.js';
import { countDivergences, diffScenarioDetailed, divergenceHint, divergenceLine, formatDifference, type DivergenceName } from '../diff.js';
import { fuzzUnit, readsChildren } from '../fuzz.js';
import { confidenceGateCheck } from './confidence.js';
import { runSide, bundleUnitSide } from '../runner/run.js';
import { compileOctane } from '../adapters/octane.js';
import { LEFTOVER_IMPORTS } from '../adapters/index.js';
import { findProjectRoot, sha256 } from '../project.js';
import { acceptsRestProps, declaredPropsResolved } from '../props.js';
import { codemodMarkerIn } from '../codemod.js';
import { combinedKnownSha, readSsrKnown, ssrConfig, ssrGateChecks, ssrNotVerified } from '../ssr/index.js';
export { combinedKnownSha };
import { acceptedDivergences, appendJsonl, hashFiles, originalPath, PORT_DIR, readKnownDiffs, readRecording, readScenarios, saveStatus, type Unit, portPath, unitFile } from '../unit.js';
import { staleness } from './core.js';
import { STUB_MARKER } from './map.js';
import { TOOL_VERSION } from '../version.js';
import { realClockWarning } from '../timers.js';
import { BLOCK_PREFIX } from '../runner/block-loader.js';

/** Below this many held-out cases that ran, gate cannot pass ("not verified"). */
export const MIN_FRESH = 20;
export const MIN_PERTURBED = 20;

export type GateVerdict = 'pass' | 'fail' | 'not-verified';

export interface GateOptions {
  fresh?: number;
  perturbed?: number;
  seed?: number;
  /** sha256 prefix (>= 8 hex chars) of known-diffs.jsonl, printed by a failing gate. */
  acceptKnownDiffs?: string;
  allowCompat?: boolean;
  noFuzz?: boolean;
  /** Run the SSR checks (also when unit.json has "ssr"). */
  ssr?: boolean;
  /** false: do not server-render the original (--no-original). */
  ssrOriginal?: boolean;
  /** Minimum mutation score (percent, 0 to 100); runs the confidence check after the others. */
  minConfidence?: number;
}

const ENV_PATTERNS: [string, RegExp][] = [
  ['process', /\bprocess\s*[.[]/],
  ['require', /\brequire\s*\(/],
  ['createRequire', /\bcreateRequire\b/],
  ['getBuiltinModule', /\bgetBuiltinModule\b/],
  ['node: specifier', /['"]node:[a-z_/]+['"]/],
  ['navigator.userAgent', /navigator\s*\.\s*userAgent/],
  ['runner globals (globalThis.__*)', /globalThis\s*(?:as\s+any\s*\)?\s*)?\.\s*__|\bIS_REACT_ACT_ENVIRONMENT\b/],
  ['recording or unit files', /recording\.jsonl|scenarios\.jsonl|octane-port\//],
];

export interface GateOutcome {
  ok: boolean;
  outcome: GateVerdict;
  checks: CheckResult[];
  seed: number | null;
  text: string;
  /** Codemod version when the port still carries the unreviewed codemod marker. */
  codemodUnreviewed?: string;
}

const INTERACTIVE_STEPS = new Set(['click', 'dblclick', 'focus', 'blur', 'hover', 'unhover', 'clear', 'check', 'uncheck', 'submit', 'type', 'select', 'keydown', 'keyup', 'tab', 'paste', 'upload']);

/** Interacting steps whose target was found on the original, from the recording. */
export function effectiveInteractions(scenarios: Scenario[], results: ScenarioResult[]): number {
  let n = 0;
  for (const r of results) {
    const sc = scenarios.find((s) => s.name === r.name);
    if (!sc) continue;
    for (const o of r.observations) {
      if (typeof o.at !== 'number') continue;
      const step = sc.steps[o.at];
      if (step && INTERACTIVE_STEPS.has(step.do) && !o.missingTarget) n++;
    }
  }
  return n;
}

/** Non-callback props the original declares that no scenario (props or rerender) ever sets. */
export function unsetProps(u: Unit, scenarios: Scenario[]): string[] {
  let src = '';
  try {
    src = fs.readFileSync(originalPath(u), 'utf8');
  } catch {
    return [];
  }
  const declared = declaredPropsResolved(src, u.config.source, u.config.original.export, originalPath(u)).props.filter((p) => !p.callback);
  const set = new Set<string>();
  for (const s of scenarios) {
    for (const k of Object.keys(s.props)) set.add(k);
    for (const st of s.steps) if (st.do === 'rerender') for (const k of Object.keys(st.props)) set.add(k);
  }
  return declared.map((p) => p.name).filter((n) => !set.has(n));
}

/** Whether the original's props could be determined at all (an empty list is a real answer). */
function acceptMatches(accept: string | undefined, sha: string): boolean {
  return !!accept && accept.length >= 8 && sha.startsWith(accept);
}

export function propsKnown(u: Unit): boolean {
  try {
    const src = fs.readFileSync(originalPath(u), 'utf8');
    return declaredPropsResolved(src, u.config.source, u.config.original.export, originalPath(u)).known;
  } catch {
    return false;
  }
}

export async function gateUnit(u: Unit, opts: GateOptions = {}): Promise<GateOutcome> {
  const checks: CheckResult[] = [];
  const fuzzing = !opts.noFuzz;
  const seed = fuzzing ? (opts.seed ?? (Date.now() ^ (process.pid << 8)) >>> 0) : null;
  const add = (name: string, status: CheckResult['status'], reason: string, data?: Record<string, number>, details?: Record<string, unknown>) => {
    const c: CheckResult = { name, status, reason };
    if (data) c.data = data;
    if (details) c.details = details;
    checks.push(c);
  };
  let notVerified: string | null = null;
  const fuzzDivergences: Record<string, number> = {};

  // recording is fresh and untampered
  const rec = readRecording(u);
  const { list: scenarios } = readScenarios(u);
  const stale = staleness(u);
  if (!rec) add('recording', 'fail', 'no recording.jsonl; run record');
  else if (stale.length) add('recording', 'fail', stale.join('; '));
  else add('recording', 'pass', `hashes match ${scenarios.length} scenario(s), the original and the ${Object.keys(rec.meta.originalInputs ?? {}).length} file(s) it bundles`);

  // the port is a port, not the bridge stub
  const portFile = portPath(u);
  if (fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').includes(STUB_MARKER)) {
    add('port', 'fail', `${u.config.port.file} still carries the "${STUB_MARKER}" marker: it is the unported stub bridge wrote. Port it and remove the marker line.`);
  }

  // a non-React interface map must be confirmed by a person
  if (u.config.interface && u.config.interface.confirmed !== true) {
    add('interface', 'fail', 'unit.json "interface" is not confirmed; review the prop/event map and set "confirmed": true');
  }

  // compile with zero Octane errors; no leftover framework imports
  let portBundle: Awaited<ReturnType<typeof bundleUnitSide>> | null = null;
  try {
    portBundle = await bundleUnitSide(u, 'port');
  } catch (e) {
    add('compile', 'fail', (e as Error).message.split('\n').slice(0, 6).join('\n'));
  }
  if (portBundle) {
    const root = findProjectRoot(portFile);
    let errors = 0;
    const messages: { file: string; code: string; severity: string; line?: number; message: string }[] = [];
    const files = portBundle.inputs.filter((f) => /\.(tsrx|tsx|jsx)$/.test(f));
    for (const f of files) {
      const r = await compileOctane(root, f);
      for (const d of r.diagnostics) {
        if (d.severity === 'error') errors++;
        const m: (typeof messages)[number] = { file: path.relative(u.repo, f), code: d.code, severity: d.severity, message: d.message };
        if (d.start?.line !== undefined) m.line = d.start.line;
        messages.push(m);
      }
    }
    const warnings = messages.length - errors;
    const shown = messages.slice(0, 5).map((m) => `${m.severity} ${m.file}${m.line ? ':' + m.line : ''} ${m.code}: ${m.message.replace(/^\[[A-Z_]+\]\s*/, '').slice(0, 200)}`);
    const cdata = { files: files.length, errors, warnings };
    const body = shown.length ? '\n' + shown.join('\n') + (messages.length > 5 ? `\n(${messages.length - 5} more in --json)` : '') : '';
    if (errors) add('compile', 'fail', `${errors} Octane compiler error(s)${body}`, cdata, { diagnostics: messages });
    else add('compile', 'pass', `${files.length} file(s) compiled, 0 errors${warnings ? `, ${warnings} warning(s)` : ''}${body}`, cdata, { diagnostics: messages });

    // Threat model: the port runs in a Node process with full access; a port can detect
    // the checker or read the recording. That is not prevented. What is cheap to see is
    // reported: local port code that inspects its environment.
    const envHits: string[] = [];
    for (const f of portBundle.inputs.filter((x) => !/[\\/]node_modules[\\/]/.test(x) && /\.(tsrx|tsx|jsx|ts|js|mjs|cjs)$/.test(x))) {
      let text = '';
      try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
      for (const [what, re] of ENV_PATTERNS) if (re.test(text)) envHits.push(`${path.relative(u.repo, f)}: ${what}`);
    }
    if (envHits.length) add('environment', 'warn', `the port inspects its environment (it can tell it is being checked; review it):\n${envHits.join('\n')}`, { hits: envHits.length });
    const leftovers = portBundle.importers.filter((i) => LEFTOVER_IMPORTS.some((l) => l.re.test(i.spec)));
    const compat = portBundle.importers.filter((i) => i.spec === 'octane/react' || i.spec.startsWith('octane/react/'));
    const idata = { leftover: leftovers.length, reactCompat: compat.length };
    const where = (xs: typeof leftovers) => xs.map((i) => `${i.spec} from ${i.chain.join(' -> ')}`).join('\n');
    if (leftovers.length) {
      const unported = leftovers.filter((i) => !/\.tsrx$/.test(i.file));
      add('imports', 'fail', `port still imports a source framework:\n${where(leftovers)}` +
        (unported.length ? `\n${unported.map((i) => i.file).join(', ')} is not ported yet: port it first (a React child can only run under Octane through ReactCompat, octane/react)` : ''), idata, { importers: leftovers });
    } else if (compat.length && !opts.allowCompat) add('imports', 'fail', `port uses ReactCompat (octane/react): a fallback, not a port. Pass --allow-compat to accept.\n${where(compat)}`, idata, { importers: compat });
    else add('imports', 'pass', compat.length ? `no source-framework imports; ${compat.length} ReactCompat fallback import(s) accepted by --allow-compat` : 'no source-framework imports', idata);
  }

  // which file each local import of the port resolved to; warn where an app bundler may pick the other
  if (portBundle) {
    const res = portBundle.resolutions;
    const ambiguous = res.filter((r) => {
      if (!/\.tsrx$/.test(r.file) || /\.tsrx$/.test(r.spec)) return false;
      const base = path.resolve(findProjectRoot(portFile), r.file).replace(/\.tsrx$/, '');
      return ['.tsx', '.ts', '.jsx', '.js'].some((x) => fs.existsSync(base + x));
    });
    const lines = res.map((r) => `${r.from}: ${r.spec} -> ${r.file}`);
    const warn = ambiguous.map((r) => `warning: ${r.from} imports ${r.spec}, resolved here to ${r.file}; an original with the same name sits beside it, and a bundler that does not try .tsrx first (Vite by default) will load the original instead. Import the port with its extension, or check your bundler's resolve order.`);
    add('resolution', 'pass', res.length ? [...warn, ...lines].join('\n') : 'the port has no local imports', { imports: res.length, ambiguous: ambiguous.length }, { resolutions: res, ambiguous });
  }

  // recorded scenarios match (known differences pinned by hash)
  const known = readKnownDiffs(u);
  const combined = combinedKnownSha(u);
  const accepted = acceptMatches(opts.acceptKnownDiffs, combined);
  const optedIn = acceptedDivergences(u);
  const knownOk = (known.list.length === 0 && optedIn.length === 0) || accepted;
  const reviewed = [...(known.list.length ? [`${known.list.length} known-diffs.jsonl entr${known.list.length === 1 ? 'y' : 'ies'}`] : []), ...(optedIn.length ? [`acceptDivergences ${optedIn.join(', ')}`] : [])].join(' and ');
  if (known.problems.length) add('known-diffs', 'fail', known.problems.join('\n'));
  else if ((known.list.length || optedIn.length) && !knownOk) {
    add('known-diffs', 'fail', `${reviewed}; after reviewing ${known.list.length + optedIn.length === 1 ? 'it' : 'them'} pass --accept-known-diffs ${combined.slice(0, 12)} (combined sha256 of known-diffs.jsonl, ssr-known-diffs.jsonl and the acceptDivergences names)`);
  } else if (known.list.length || optedIn.length) add('known-diffs', 'pass', `${reviewed} accepted (sha256 ${combined.slice(0, 12)})`);
  const acceptable = knownOk && !known.problems.length ? known.list : [];
  const accept: DivergenceName[] = knownOk && !known.problems.length ? optedIn : [];
  const scenarioDivergences: Awaited<ReturnType<typeof diffScenarioDetailed>>['divergences'] = [];
  /** Failing checks whose every difference a not-yet-opted-in named divergence would accept. */
  const covered = new Set<DivergenceName>();
  let uncoveredFailure = false;
  let blocked: string[] = [];
  /** For fuzz: each accepted entry pinned to the exact difference it accepted in the recorded scenarios (path + expected/got). */
  const pinned: KnownDiff[] = [];
  if (!rec) add('scenarios', 'skip', 'no recording');
  else if (!portBundle) add('scenarios', 'skip', 'port does not bundle');
  else {
    const runList = scenarios.filter((s) => rec.results.some((r) => r.name === s.name));
    let port: Awaited<ReturnType<typeof runSide>>;
    try {
      port = await runSide(u, 'port', runList, { bundle: portBundle, allowCompat: opts.allowCompat === true });
    } catch (e) {
      // The port could not even load (for example a refused framework import at module level).
      const msg = (e as Error).message;
      port = { results: [], bundle: portBundle, blocked: msg.includes(BLOCK_PREFIX) ? [msg.slice(msg.indexOf(BLOCK_PREFIX)).split('\n')[0]!] : [], ownTimers: 0 };
      add('port-load', 'fail', msg.split('\n').slice(0, 3).join('\n'));
    }
    blocked = port.blocked;
    let matched = 0;
    let knownHits = 0;
    const diffs: string[] = [];

    for (const e of rec.results) {
      const g = port.results.find((r) => r.name === e.name);
      if (!g) {
        diffs.push(`- ${e.name}: not run`);
        uncoveredFailure = true;
        continue;
      }
      const d = diffScenarioDetailed(e, g, { ignore: u.config.ignore ?? [], known: acceptable, accept });
      knownHits += d.accepted.length;
      scenarioDivergences.push(...d.divergences);
      if (d.first) {
        if (d.coveredBy?.length) d.coveredBy.forEach((n) => covered.add(n));
        else uncoveredFailure = true;
      }
      for (const a of d.accepted) {
        const k = acceptable.find((x) => x.path === a.where && x.scenario === a.scenario && x.at === a.at);
        if (k) pinned.push({ ...k, expected: a.expected, got: a.got });
      }
      if (d.first) diffs.push(formatDifference(d.first));
      else matched++;
    }
    const total = rec.results.length;
    const sdata = { matched, total, knownAccepted: knownHits };
    if (diffs.length) add('scenarios', 'fail', `${matched}/${total} match\n${diffs.join('\n')}`, sdata);
    else add('scenarios', 'pass', `${matched}/${total} match${knownHits ? ` (${knownHits} accepted known difference(s) skipped)` : ''}`, sdata);
    saveStatus(u, { diffAt: new Date().toISOString(), diff: `${matched}/${total}`, diffOk: diffs.length === 0 });
  }
  if (blocked.length) add('runtime-imports', 'fail', `the port tried to load a source framework at run time:\n${blocked.join('\n')}`, { attempts: blocked.length }, { blocked });

  // held-out fuzz
  const fresh = opts.fresh ?? 50;
  const perturbed = opts.perturbed ?? 50;
  let probeCount = -1;
  const declared = unsetProps(u, []);
  const declaredNames = declared;
  const propsUnknown = !propsKnown(u);
  const needsPerturbed = declared.length > 0;
  if (!fuzzing) {
    add('held-out', 'skip', '--no-fuzz given: no held-out case ran');
    notVerified = 'the held-out check was skipped (--no-fuzz)';
  } else if (!rec || !portBundle) add('held-out', 'skip', 'needs a recording and a bundling port');
  else {
    let f: Awaited<ReturnType<typeof fuzzUnit>>;
    try {
      f = await fuzzUnit(u, scenarios, rec.results, { seed: seed!, fresh, perturbed, known: pinned, accept });
    } catch (e) {
      f = { seed: seed!, fresh: { run: 0, matched: 0 }, perturbed: { run: 0, matched: 0 }, perturbedIdentical: 0, skippedNondeterministic: 0, acceptedKnown: 0, failures: [], probeElements: 0 };
      add('held-out', 'fail', `held-out cases could not run: ${(e as Error).message.split('\n')[0]}`);
    }
    if (checks.some((c) => c.name === 'held-out')) {
      // already reported
    } else {
    probeCount = f.probeElements;
    Object.assign(fuzzDivergences, f.divergences ?? {});
    const run = f.fresh.run + f.perturbed.run;
    const matched = f.fresh.matched + f.perturbed.matched;
    const hdata = {
      freshMatched: f.fresh.matched,
      freshRun: f.fresh.run,
      perturbedMatched: f.perturbed.matched,
      perturbedRun: f.perturbed.run,
      perturbedIdentical: f.perturbedIdentical,
      skipped: f.skippedNondeterministic,
      acceptedKnown: f.acceptedKnown,
      seed: seed!,
    };
    const extras: string[] = [];
    if (f.skippedNondeterministic) extras.push(`${f.skippedNondeterministic} skipped as non-deterministic on the original`);
    if (f.perturbedIdentical) extras.push(`${f.perturbedIdentical} perturbation(s) changed nothing and were not counted`);
    if (f.acceptedKnown) extras.push(`${f.acceptedKnown} case(s) matched only through an accepted known difference`);
    if (f.unreached) extras.push(`${f.unreached} case(s) reached no element and were not counted`);
    if (f.perturbable === false) extras.push('nothing to perturb (the recorded scenarios have no data props, spy returns, rerenders or advances): no perturbed case ran, fresh cases carry the check');
    const detail = `${f.fresh.matched}/${f.fresh.run} fresh and ${f.perturbed.matched}/${f.perturbed.run} perturbed inputs match (seed ${seed})` + (extras.length ? '; ' + extras.join('; ') : '');
    if (f.timedOut) {
      uncoveredFailure = true;
      const t = f.timedOut;
      add('held-out', 'fail', `${detail}\n${t.stalled ? `stalled (${t.stalled}) in case ${t.case}` : `timed out (possible infinite loop) in case ${t.case}`} with props ${JSON.stringify(t.props)} on the ${t.side}; the fuzz phase stopped there\n  case: ${JSON.stringify(t.scenario)}\n  reproduce: octane-anything fuzz ${u.config.name} --seed ${seed} --fresh ${fresh} --perturbed ${perturbed}`, { ...hdata, timedOut: 1 });
    } else if (matched < run) {
      if (f.failures.every((x) => x.coveredBy?.length)) f.failures.forEach((x) => x.coveredBy!.forEach((n) => covered.add(n)));
      else uncoveredFailure = true;
      // Up to 3 failing cases with distinct first-difference paths, then the totals, so a new failure can be told from a known one.
      const byPath = new Map<string, (typeof f.failures)[number]>();
      for (const x of f.failures) if (!byPath.has(x.difference.where)) byPath.set(x.difference.where, x);
      const shown = [...byPath.values()].slice(0, 3);
      const more = byPath.size > shown.length ? ` (${byPath.size - shown.length} more not shown)` : '';
      const tail = `${f.failures.length} failing case(s), ${byPath.size} distinct first-difference path(s)${more}`;
      add('held-out', 'fail', `${detail}\n${shown.map((x) => formatDifference(x.difference)).join('\n')}\n${tail}\n  reproduce: octane-anything fuzz ${u.config.name} --seed ${seed} --fresh ${fresh} --perturbed ${perturbed} --keep`, { ...hdata, failingCases: f.failures.length, distinctPaths: byPath.size });
    } else {
      const short: string[] = [];
      if (f.fresh.run < MIN_FRESH) short.push(`${f.fresh.run} fresh case(s) ran, at least ${MIN_FRESH} are needed`);
      if (needsPerturbed && f.perturbed.run < MIN_PERTURBED) short.push(`${f.perturbed.run} perturbed case(s) ran, at least ${MIN_PERTURBED} are needed (the original declares props)`);
      else if (!needsPerturbed && propsUnknown && f.perturbed.run < MIN_PERTURBED) short.push(`could not determine the original's props and only ${f.perturbed.run} perturbed case(s) ran`);
      if (f.perturbable !== false && f.perturbedIdentical > 0 && f.perturbed.run === 0) short.push(`${f.perturbedIdentical} perturbation(s) changed nothing and none was effective`);
      const fixed = declaredNames.filter((n) => f.propValues && f.propValues[n] !== undefined && f.propValues[n]! < 2);
      if (fixed.length) short.push(`props that only ever took one value across scenarios and perturbations: ${fixed.join(', ')}`);
      if (short.length) {
        add('held-out', 'skip', `${detail}\n${short.join('; ')}`, hdata);
        notVerified = `too few held-out cases: ${short.join('; ')}`;
      } else add('held-out', 'pass', detail, hdata);
    }
  }

  }
  {
    const per = countDivergences(scenarioDivergences);
    const names = [...new Set([...Object.keys(per), ...Object.keys(fuzzDivergences)])].sort() as DivergenceName[];
    if (names.length) {
      const lines2 = names.map((n) => `${divergenceLine(n, (per[n] ?? 0) + (fuzzDivergences[n] ?? 0))} [recorded scenarios: ${per[n] ?? 0}, held-out: ${fuzzDivergences[n] ?? 0}]`);
      add('divergences', 'pass', lines2.join('\n'), Object.fromEntries(names.map((n) => [n, (per[n] ?? 0) + (fuzzDivergences[n] ?? 0)])));
    }
  }
  if (u.config.ignore?.length) add('loosened', 'pass', `not compared for this unit (unit.json "ignore"): ${u.config.ignore.join(', ')}`);

  // scenario quality floor
  if (probeCount < 0 && rec && portBundle) {
    const p = await runSide(u, 'original', scenarios.slice(0, 5), { probe: true });
    probeCount = p.probe?.elements.length ?? 0;
  }
  const interactions = rec ? effectiveInteractions(scenarios, rec.results) : 0;
  const neverSet = unsetProps(u, scenarios);
  const qproblems: string[] = [];
  if (probeCount > 0 && interactions === 0) qproblems.push(`the original has ${probeCount} interactive element(s) but no scenario step reaches one (steps whose target was missing do not count)`);
  if (neverSet.length) qproblems.push(`props the original declares that no scenario sets: ${neverSet.join(', ')}`);
  const withProps = scenarios.filter((s) => Object.keys(s.props).length);
  if (withProps.length && probeCount > 0 && withProps.every((s) => !s.steps.some((st) => !['rerender', 'wait', 'waitFor', 'advance', 'unmount'].includes(st.do)))) {
    qproblems.push('every scenario that sets props has no interaction steps: props are never exercised together with input');
  }
  // A component that forwards unknown props to an element: some recorded scenario should pass one.
  const qwarn: string[] = [];
  try {
    const src = fs.readFileSync(originalPath(u), 'utf8');
    const rest = acceptsRestProps(src, u.config.source, u.config.original.export);
    if (rest.rest) {
      const known = new Set(declaredPropsResolved(src, u.config.source, u.config.original.export, originalPath(u)).props.map((p) => p.name));
      const passes = scenarios.some((sc) => [sc.props, ...sc.steps.flatMap((st) => (st.do === 'rerender' ? [st.props] : []))].some((pr) => Object.keys(pr).some((k) => !known.has(k))));
      if (!passes) qwarn.push(`the original accepts rest props (${rest.why}) but no recorded scenario passes one (onClick, disabled, aria-label, data-*, title, id, className): a port that drops the forwarding is only caught by held-out cases`);
    }
    if (readsChildren(src, u.config.source) && !scenarios.some((sc) => [sc.props, ...sc.steps.flatMap((st) => (st.do === 'rerender' ? [st.props] : []))].some((pr) => 'children' in pr))) {
      qwarn.push('the original reads `children` but no recorded scenario sets it ("children": "text" in props): a port that ignores children is only caught by held-out cases');
    }
  } catch {
    // source unreadable: nothing to warn about
  }
  if (probeCount < 0) add('quality', 'skip', 'could not probe the original');
  else if (qproblems.length) add('quality', 'fail', [...qproblems, ...qwarn.map((w) => `warning: ${w}`)].join('\n'), { interactions });
  else if (qwarn.length) add('quality', 'warn', `${scenarios.length} scenario(s), ${interactions} interacting step(s) that found their target; ${probeCount} interactive element(s) in the original\nwarning: ${qwarn.join('\n')}`, { interactions });
  else add('quality', 'pass', `${scenarios.length} scenario(s), ${interactions} interacting step(s) that found their target; ${probeCount} interactive element(s) in the original`, { interactions });

  if (opts.ssr || ssrConfig(u).enabled) {
    // SSR known differences live in ssr-known-diffs.jsonl with their own hash; the same
    // --accept-known-diffs value is offered to it (it applies when it names that file's hash).
    const sopts: Parameters<typeof ssrGateChecks>[1] = {};
    if (opts.ssrOriginal === false) sopts.original = false;
    // Same combined hash in both commands: the ssr checks accept and print it themselves.
    if (accepted) sopts.acceptKnownDiffs = opts.acceptKnownDiffs!;
    const ssrChecks = await ssrGateChecks(u, sopts);
    checks.push(...ssrChecks);
    const nv = ssrNotVerified(checks);
    if (nv && !notVerified) notVerified = nv;
  }
  if (opts.minConfidence !== undefined) {
    const cc = await confidenceGateCheck(u, { min: opts.minConfidence, seed: seed ?? opts.seed ?? 1 });
    checks.push(cc);
    if (cc.status === 'skip' && !notVerified) notVerified = `the confidence check could not measure anything: ${cc.reason}`;
  }
  const failed = checks.some((c) => c.status === 'fail');
  // Names already listed in unit.json but not yet reviewed (no hash) get the known-diffs message, not this hint.
  optedIn.forEach((n) => covered.delete(n));
  if (failed && covered.size && !uncoveredFailure) {
    const others = checks.filter((c) => c.status === 'fail' && c.name !== 'scenarios' && c.name !== 'held-out');
    if (!others.length) {
      const hint = divergenceHint([...covered]);
      checks.find((c) => c.status === 'fail')!.reason += `\n${hint}`;
    }
  }
  const outcome: GateVerdict = failed ? 'fail' : notVerified ? 'not-verified' : 'pass';
  const ok = outcome === 'pass';
  const lines = checks.map((c) => `${c.status.padEnd(4)}  ${c.name.padEnd(12)} ${c.reason.split('\n').join('\n                   ')}`);
  const skipped = checks.filter((c) => c.status === 'skip');
  if (skipped.length) lines.push(`SKIPPED: ${skipped.map((c) => c.name).join(', ')}. A skipped check verified nothing.`);
  if (outcome === 'pass') lines.push('Gate passed.');
  else if (outcome === 'fail') lines.push('Gate failed.');
  else lines.push(`Not verified: ${notVerified}. The other checks passed, but this is not a pass.`);
  const clockWarning = realClockWarning(u, rec?.meta);
  if (clockWarning) lines.push(clockWarning);
  const codemod = fs.existsSync(portFile) ? codemodMarkerIn(fs.readFileSync(portFile, 'utf8')) : null;
  if (outcome === 'pass' && codemod) lines.push('Note: codemod output, unreviewed (delete the marker line after review; enable refuses until then).');

  // What the verdict depends on, so map/next/report can tell when it is out of date.
  const inputs = hashFiles(u.repo, [
    ...(portBundle?.inputs ?? [portFile]),
    unitFile(u, 'unit.json'),
    unitFile(u, 'scenarios.jsonl'),
    unitFile(u, 'recording.jsonl'),
    ...(fs.existsSync(unitFile(u, 'known-diffs.jsonl')) ? [unitFile(u, 'known-diffs.jsonl')] : []),
    ...(fs.existsSync(unitFile(u, 'ssr-known-diffs.jsonl')) ? [unitFile(u, 'ssr-known-diffs.jsonl')] : []),
  ]);
  const audit = {
    kind: 'gate',
    at: new Date().toISOString(),
    tool: TOOL_VERSION,
    unit: u.config.name,
    source: u.config.source,
    ok,
    outcome,
    seed,
    fresh: fuzzing ? fresh : 0,
    perturbed: fuzzing ? perturbed : 0,
    knownDiffs: known.list.length,
    knownDiffsSha256: known.sha,
    knownDiffsCombinedSha256: combined,
    scenariosSha256: sha256(JSON.stringify(scenarios)),
    inputs,
    checks,
  };
  appendJsonl(path.join(u.repo, PORT_DIR, 'audit.jsonl'), audit, u.repo);
  saveStatus(u, { gateAt: audit.at, gateOk: ok, gateOutcome: outcome, gateSeed: seed, gateChecks: checks.map((c) => `${c.name}:${c.status}`), gateInputs: inputs });
  return { ok, outcome, checks, seed, text: lines.join('\n'), ...(codemod ? { codemodUnreviewed: codemod } : {}) };
}
