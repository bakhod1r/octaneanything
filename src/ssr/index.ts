// SSR and hydration check (opt-in): (a) server HTML of the original vs the Octane port,
// (b) the port hydrates its own server HTML cleanly, (c) after hydration the port behaves as on a client mount.
import fs from 'node:fs';
import { safeMkdir, safeWrite } from '../fsafe.js';
import path from 'node:path';
import type { CheckResult, Scenario, ScenarioResult, SourceKind } from '../types.js';
import { diffScenarioDetailed, formatDifference } from '../diff.js';
import { usesAdvance } from '../scenario.js';
import { bundleContext, portPropMap } from '../runner/run.js';
import { acceptedDivergences, readKnownDiffs, readScenarios, UsageError, unitFile, type Unit } from '../unit.js';
import { packageVersion, sha256 } from '../project.js';
import { bundlePortClient, bundleServer, childScript, runChild } from './build.js';
import { blockedIn, portBlockPatterns } from './sandbox.js';
import { SERVER_RENDER_TIMEOUT_MS } from './constants.js';
import { originalServerResidue, portServerResidue } from './residue.js';
import { octaneServer, originalServerSource, SSR_SOURCES } from './sources/index.js';
import type { HydrateScenarioOut, HydrateJob } from './hydrate-child.js';
import type { ServerJob, ServerResult } from './server-child.js';
import type { SsrItem, SsrOptions, SsrResult, SsrScenarioResult, SsrVerdict } from './types.js';
import { diffViews, serverViews, type ViewDiff, type ViewName } from './views.js';

export { SSR_SOURCES } from './sources/index.js';
export type { SsrOptions, SsrResult } from './types.js';

export const NETWORK_MOCK_MESSAGE = 'not verified: component fetches during render; needs the network-mock feature';
const MAX_DIFFS = 8;

/**
 * The one value `gate` and `ssr` print and accept for --accept-known-diffs: sha256 of the two file
 * hashes (known-diffs.jsonl, ssr-known-diffs.jsonl; an absent file counts as the empty-file hash)
 * joined by a newline. Changing either file changes it.
 */
export function combinedKnownSha(u: Unit): string {
  const base = `${readKnownDiffs(u).sha}\n${readSsrKnown(u).sha}`;
  // Opting in to a named divergence needs the same review as a known-diffs entry: it is part of the hash (absent = unchanged hash).
  const names = acceptedDivergences(u);
  return sha256(names.length ? `${base}\ndivergences:${names.join(',')}` : base);
}

export interface SsrKnownDiff {
  scenario: string;
  /** The difference's key as printed by --json ("ssr state value: section > select"). */
  path: string;
  reason: string;
  expected?: string;
  got?: string;
}

/** <unit>/ssr-known-diffs.jsonl: {"scenario","path","reason"[,"expected","got"]} per line; "//" lines are comments. */
export function readSsrKnown(u: Unit): { list: SsrKnownDiff[]; sha: string; problems: string[] } {
  const f = unitFile(u, 'ssr-known-diffs.jsonl');
  if (!fs.existsSync(f)) return { list: [], sha: sha256(''), problems: [] };
  const text = fs.readFileSync(f, 'utf8');
  const list: SsrKnownDiff[] = [];
  const problems: string[] = [];
  text.split('\n').forEach((l, i) => {
    if (!l.trim() || l.trim().startsWith('//')) return;
    try {
      const k = JSON.parse(l) as SsrKnownDiff;
      if (typeof k.scenario !== 'string' || typeof k.path !== 'string' || !k.path.startsWith('ssr ') || typeof k.reason !== 'string' || !k.reason) problems.push(`ssr-known-diffs.jsonl:${i + 1}: needs "scenario", "path" (as printed, starting "ssr ") and a non-empty "reason"`);
      else list.push(k);
    } catch {
      problems.push(`ssr-known-diffs.jsonl:${i + 1}: invalid JSON`);
    }
  });
  return { list, sha: sha256(text), problems };
}

/** unit.json "ssr": true, or { "original": false } to skip rendering the original. */
export function ssrConfig(u: Unit): { enabled: boolean; original: boolean } {
  const v = (u.config as unknown as { ssr?: unknown }).ssr;
  if (v === true) return { enabled: true, original: true };
  if (v && typeof v === 'object') return { enabled: true, original: (v as { original?: unknown }).original !== false };
  return { enabled: false, original: true };
}

const pass = (reason: string, data?: Record<string, number>): SsrItem => ({ status: 'pass', reason, ...(data ? { data } : {}) });
const fail = (reason: string, differences?: string[]): SsrItem => ({ status: 'fail', reason, ...(differences?.length ? { differences } : {}) });
const skip = (reason: string, kind: 'requested' | 'no-ssr' | 'unverified'): SsrItem => ({ status: 'skip', skip: kind, reason });

async function renderSide(u: Unit, side: 'original' | 'port', scenarios: Scenario[]): Promise<{ results: Map<string, ServerResult>; error?: string; blocked?: string[] }> {
  const ctx = bundleContext(u, side);
  const spec = side === 'port' ? octaneServer : originalServerSource(u.config.source)!;
  let built;
  try {
    built = await bundleServer(ctx, spec, side);
  } catch (e) {
    const err = e as { errors?: { text: string }[]; message: string };
    return { results: new Map(), error: `could not build the ${side} for the server: ${err.errors?.map((x) => x.text).join('; ') ?? err.message}` };
  }
  const job: Omit<ServerJob, 'out'> = {
    bundle: built.file,
    scenarios: scenarios.map((s) => ({ name: s.name, props: s.props })),
    side,
    timeoutMs: SERVER_RENDER_TIMEOUT_MS,
    ...(side === 'port' && portPropMap(u) ? { propMap: portPropMap(u)! } : {}),
    ...(side === 'port' ? { block: portBlockPatterns() } : {}),
    ...(u.config.random === 'seeded' ? { random: 'seeded' as const, userFiles: [built.file, ...built.inputs] } : {}),
  };
  const sandbox = side === 'port' ? { projectRoot: ctx.projectRoot, bundle: built.file, inputs: built.inputs } : undefined;
  const r = await runChild(await childScript('server-child'), job, ctx.projectRoot, SERVER_RENDER_TIMEOUT_MS * (scenarios.length + 1) + 20_000, sandbox);
  const out = r.out as { results?: ServerResult[]; crash?: string; blocked?: string[] } | null;
  if (!out) return { results: new Map(), error: `the ${side} server render produced no result (exit ${r.code}). ${r.stderr.slice(-600)}` };
  if (out.crash) return { results: new Map(), error: `the ${side} could not be loaded on the server: ${out.crash}`, ...(out.blocked?.length ? { blocked: out.blocked } : {}) };
  return { results: new Map((out.results ?? []).map((x) => [x.name, x])), ...(out.blocked?.length ? { blocked: out.blocked } : {}) };
}

const slug = (s: string) => s.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80) || 'scenario';

function summarize(diffs: ViewDiff[]): string[] {
  const lines = diffs.slice(0, MAX_DIFFS).map((d) => d.text);
  if (diffs.length > MAX_DIFFS) lines.push(`(${diffs.length - MAX_DIFFS} more)`);
  return lines;
}

/** Compare the three views of both sides. Known differences (keyed "ssr <view>: <where>") are skipped. */
export function compareServerHtml(originalHtml: string, portHtml: string, source: SourceKind, known: SsrKnownDiff[] = [], scenario = ''): { diffs: ViewDiff[]; accepted: ViewDiff[] } {
  const o = serverViews(originalHtml, originalServerResidue(source), { allowSource: source });
  const p = serverViews(portHtml, portServerResidue(), { allowSource: source });
  const all: ViewDiff[] = [...diffViews('structure', o, p), ...diffViews('state', o, p), ...diffViews('markup', o, p)];
  const accepted: ViewDiff[] = [];
  const diffs: ViewDiff[] = [];
  for (const d of all) {
    if (known.some((k) => k.scenario === scenario && k.path === d.key && (k.expected === undefined || k.expected === d.expected) && (k.got === undefined || k.got === d.got))) accepted.push(d);
    else diffs.push(d);
  }
  return { diffs, accepted };
}

function serverHtmlItem(
  u: Unit,
  scenario: string,
  orig: ServerResult | undefined,
  port: ServerResult | undefined,
  known: SsrKnownDiff[],
): SsrItem {
  if (!orig) return skip('original not rendered', 'no-ssr');
  if (orig.timedOut) return skip(NETWORK_MOCK_MESSAGE + ' (the original)', 'unverified');
  if (orig.error) return skip(`the original has no usable server rendering (${orig.error})`, 'no-ssr');
  if (!port) return skip('port not rendered on the server', 'unverified');
  if (port.timedOut) return skip(NETWORK_MOCK_MESSAGE + ' (the port)', 'unverified');
  if (port.error) return fail(`the port failed to render on the server: ${port.error}`);
  const { diffs, accepted } = compareServerHtml(orig.html!, port.html!, u.config.source, known, scenario);
  if (!diffs.length) return pass(`structure, state and markup match${accepted.length ? ` (${accepted.length} accepted known difference(s))` : ''}`, { known: accepted.length });
  const state = diffs.filter((d) => d.view === 'state');
  const rest = diffs.filter((d) => d.view !== 'state');
  const lines = [...state.map((d) => `original differs from port before hydration: ${d.text}  [ssr-known-diffs key: ${d.key}]`), ...rest.map((d) => `server HTML differs (${d.view}): ${d.text}  [ssr-known-diffs key: ${d.key}]`)];
  return fail(`${diffs.length} difference(s) in the server HTML`, lines.slice(0, MAX_DIFFS).concat(lines.length > MAX_DIFFS ? [`(${lines.length - MAX_DIFFS} more)`] : []));
}

function hydrationItems(sc: Scenario, port: ServerResult | undefined, h: HydrateScenarioOut | undefined, ignore: NonNullable<Unit['config']['ignore']>): { hydration: SsrItem; behavior: SsrItem } {
  if (!port || port.timedOut) return { hydration: skip(NETWORK_MOCK_MESSAGE + ' (the port)', 'unverified'), behavior: skip('no server HTML to hydrate', 'unverified') };
  if (port.error) {
    const m = `the port failed to render on the server: ${port.error}`;
    return { hydration: fail(m), behavior: skip('no server HTML to hydrate', 'unverified') };
  }
  if (!h || !h.hydrated) return { hydration: skip('hydration did not run', 'unverified'), behavior: skip('hydration did not run', 'unverified') };
  const hy = h.hydration;
  const reuse = hy.reuse;
  const problems: string[] = [];
  if (hy.error) problems.push(`hydration threw: ${hy.error}`);
  for (const l of hy.logs) problems.push(`console during hydration: ${l}`);
  for (const r of hy.recoverable) problems.push(`recoverable error: ${r}`);
  if (reuse.kept < reuse.serverElements) problems.push(`${reuse.serverElements - reuse.kept} of ${reuse.serverElements} server element(s) were replaced`);
  if (reuse.created > 0) problems.push(`${reuse.created} element(s) were created that the server did not render`);
  const hydration = problems.length
    ? fail(`the port did not hydrate cleanly (${reuse.kept}/${reuse.serverElements} server elements kept, ${reuse.created} created)`, problems.slice(0, MAX_DIFFS))
    : pass(`hydrated cleanly: ${reuse.kept}/${reuse.serverElements} server elements reused, no logs, no recoverable errors`, { serverElements: reuse.serverElements, kept: reuse.kept, created: reuse.created });
  let behavior: SsrItem;
  if (h.mounted.fatal) behavior = skip(`the client mount itself failed (${h.mounted.fatal}); nothing to compare against`, 'unverified');
  else {
    const d = diffScenarioDetailed(withoutUntouchedSelection(h.mounted), withoutUntouchedSelection(h.hydrated), { ignore });
    if (d.first) behavior = fail('after hydration the port behaves differently from a client mount', [`${formatDifference(d.first)} (expected = client mount, got = hydrated)`]);
    else behavior = pass(`${sc.steps.length} step(s): every observation after hydration equals the client mount`, { steps: sc.steps.length });
  }
  return { hydration, behavior };
}

/**
 * A field's caret in untouched fields differs by origin: the HTML parser leaves it at 0, a client mount
 * that sets the value from script puts it at the end (a DOM artifact, not behavior). The caret is dropped
 * for a control whose value still equals its value in the observation right after mount; once a step
 * changes the value, both sides are compared with it.
 */
export function withoutUntouchedSelection(r: ScenarioResult): ScenarioResult {
  const first = r.observations.find((o) => o.at === 'mount');
  const initial = new Map((first?.controls ?? []).map((c) => [c.path, c.value]));
  return { ...r, observations: r.observations.map((o) => ({ ...o, controls: o.controls.map((c) => (initial.has(c.path) && initial.get(c.path) === c.value ? (({ selection: _s, ...rest }) => rest)(c) : c)) })) };
}

export async function ssrCheck(u: Unit, options: SsrOptions = {}): Promise<SsrResult> {
  const { list: scenarios } = readScenarios(u);
  if (!scenarios.length) throw new UsageError(`unit "${u.config.name}" has no scenarios.jsonl; run record first`);
  const source = u.config.source;
  if (u.config.clock !== 'fake') {
    const bad = scenarios.find(usesAdvance);
    if (bad) throw new UsageError(`scenario "${bad.name}" has an "advance" step, which needs a fake clock: add "clock": "fake" to ${u.dir}/unit.json`);
  }
  const cfg = ssrConfig(u);
  const origSpec = originalServerSource(source);
  const wantOriginal = options.original !== false && cfg.original;
  const notes: string[] = [];
  const reasonNoOriginal = !origSpec
    ? { text: `SSR check not supported for source ${source} (supported: ${SSR_SOURCES.join(', ')})`, kind: 'no-ssr' as const }
    : !wantOriginal
      ? { text: 'original not rendered on the server (--no-original)', kind: 'requested' as const }
      : null;
  if (!origSpec) notes.push(`SSR check not supported for source ${source}: (a) is skipped; (b) and (c) run on the port alone`);

  // Known differences (ssr-known-diffs.jsonl): applied only when the file's hash was accepted, as gate does for known-diffs.jsonl.
  const kd = readSsrKnown(u);
  const combined = combinedKnownSha(u);
  const knownOk = kd.list.length > 0 && !kd.problems.length && !!options.acceptKnownDiffs && options.acceptKnownDiffs.length >= 8 && combined.startsWith(options.acceptKnownDiffs);
  const known = knownOk ? kd.list : [];
  for (const p of kd.problems) notes.push(p);
  if (kd.list.length && !knownOk && !kd.problems.length) notes.push(`ssr-known-diffs.jsonl has ${kd.list.length} entr${kd.list.length === 1 ? 'y' : 'ies'} that are not applied: after reviewing them pass --accept-known-diffs ${combined.slice(0, 12)} (combined sha256 of known-diffs.jsonl and ssr-known-diffs.jsonl)`);

  // server renders
  const port = await renderSide(u, 'port', scenarios);
  const orig = reasonNoOriginal ? { results: new Map<string, ServerResult>() } : await renderSide(u, 'original', scenarios);
  const origBuildError = !reasonNoOriginal ? (orig as { error?: string }).error : undefined;
  if (origBuildError) notes.push(`the original could not be rendered on the server: ${origBuildError}`);

  // hydrate the port
  let hydrateOut: Map<string, HydrateScenarioOut> = new Map();
  let hydrateError: string | undefined;
  const blocked = new Set<string>(port.blocked ?? []);
  const doHydrate = options.hydration !== false;
  if (!port.error && doHydrate) {
    try {
      const ctx = bundleContext(u, 'port');
      const client = await bundlePortClient(ctx);
      const html: Record<string, string | null> = {};
      for (const s of scenarios) {
        const r = port.results.get(s.name);
        html[s.name] = r && r.html !== undefined ? r.html : null;
      }
      const timeoutMs = u.config.timeoutMs ?? 10_000;
      const job: Omit<HydrateJob, 'out'> = { bundle: client.file, scenarios, html, timeoutMs, block: portBlockPatterns(), userFiles: client.inputs, ...(u.config.random === 'seeded' ? { random: 'seeded' as const } : {}), ...(u.config.clock === 'fake' ? { clock: 'fake' as const } : {}), ...(portPropMap(u) ? { propMap: portPropMap(u)! } : {}), ...(u.config.host ? { hostMode: u.config.host } : {}) };
      const r = await runChild(await childScript('hydrate-child'), job, ctx.projectRoot, (timeoutMs + 8_000) * (scenarios.length * 2 + 1), { projectRoot: ctx.projectRoot, bundle: client.file, inputs: client.inputs });
      const out = r.out as { results?: HydrateScenarioOut[]; crash?: string; blocked?: string[] } | null;
      for (const b of out?.blocked ?? []) blocked.add(b);
      if (!out) hydrateError = `the hydration run produced no result (exit ${r.code}). ${r.stderr.slice(-600)}`;
      else if (out.crash) hydrateError = `the hydration run crashed: ${out.crash}`;
      else hydrateOut = new Map((out.results ?? []).map((x) => [x.name, x]));
    } catch (e) {
      const err = e as { errors?: { text: string }[]; message: string };
      hydrateError = `could not build the port for the client: ${err.errors?.map((x) => x.text).join('; ') ?? err.message}`;
    }
  }
  if (port.error) notes.push(port.error);
  if (hydrateError) notes.push(hydrateError);
  for (const b of port.results.values()) { const m = b.error && blockedIn(b.error); if (m) blocked.add(m); }
  for (const b of blocked) notes.push(`blocked import: ${b}. A port must not import the source framework.`);

  const ignore = u.config.ignore ?? [];
  const results: SsrScenarioResult[] = scenarios.map((sc) => {
    const p = port.results.get(sc.name);
    const o = orig.results.get(sc.name);
    let serverHtml: SsrItem;
    if (reasonNoOriginal) serverHtml = skip(reasonNoOriginal.text, reasonNoOriginal.kind);
    else if (origBuildError) serverHtml = skip(`the original has no usable server rendering (${origBuildError})`, 'no-ssr');
    else if (port.error) serverHtml = fail(port.error);
    else serverHtml = serverHtmlItem(u, sc.name, o, p, known);
    if (!doHydrate) return { scenario: sc.name, serverHtml, hydration: skip('hydration not run', 'requested'), behavior: skip('hydration not run', 'requested') };
    let { hydration, behavior } = hydrationItems(sc, port.error ? { name: sc.name, error: port.error } : p, hydrateOut.get(sc.name), ignore);
    if (hydrateError && !port.error) {
      hydration = fail(hydrateError);
      behavior = skip('hydration did not run', 'unverified');
    }
    if (blocked.size) {
      const why = `the port tried to import a blocked package (${[...blocked].join('; ')})`;
      if (serverHtml.status !== 'fail') serverHtml = fail(why);
      if (hydration.status !== 'fail') hydration = fail(why);
    }
    return { scenario: sc.name, serverHtml, hydration, behavior };
  });

  // raw server HTML for inspection
  let reportDir: string | null = null;
  try {
    reportDir = path.join(unitFile(u, 'report'), 'ssr');
    safeMkdir(u.repo, reportDir);
    for (const sc of scenarios) {
      const o = orig.results.get(sc.name);
      const p = port.results.get(sc.name);
      if (o?.html !== undefined) safeWrite(u.repo, path.join(reportDir, `${slug(sc.name)}.original.html`), o.html);
      if (p?.html !== undefined) safeWrite(u.repo, path.join(reportDir, `${slug(sc.name)}.port.html`), p.html);
    }
  } catch {
    reportDir = null;
  }

  const items = results.flatMap((r) => [r.serverHtml, r.hydration, r.behavior]);
  const verdict: SsrVerdict = items.some((i) => i.status === 'fail') ? 'fail' : items.some((i) => i.status === 'skip' && i.skip !== 'requested') ? 'not-verified' : 'pass';
  const versions = ['octane', ...(origSpec?.packages ?? [])].map((n) => `${n} ${packageVersion(bundleContext(u, 'port').projectRoot, n) ?? '?'}`);
  const res: SsrResult = { ok: verdict === 'pass', verdict, source, originalSupported: !!origSpec, scenarios: results, notes, reportDir, text: '' };
  res.text = formatSsr(u, res, versions);
  if (reportDir) {
    try {
      safeWrite(u.repo, path.join(reportDir, 'ssr.json'), JSON.stringify({ ...res, text: undefined, versions }, null, 2) + '\n');
    } catch {
      /* report is best effort */
    }
  }
  return res;
}

function formatSsr(u: Unit, r: SsrResult, versions: string[]): string {
  const lines = [`ssr ${u.config.name} (${r.source}; ${versions.join(', ')})`];
  const label: [keyof Pick<SsrScenarioResult, 'serverHtml' | 'hydration' | 'behavior'>, string][] = [
    ['serverHtml', '(a) server HTML'],
    ['hydration', '(b) hydration'],
    ['behavior', '(c) behavior'],
  ];
  for (const s of r.scenarios) {
    lines.push(`scenario ${JSON.stringify(s.scenario)}`);
    for (const [k, name] of label) {
      const it = s[k];
      lines.push(`  ${it.status.padEnd(4)}  ${name}: ${it.reason}`);
      for (const d of it.differences ?? []) lines.push(`          ${d}`);
    }
  }
  for (const n of r.notes) lines.push(`note: ${n}`);
  if (r.reportDir) lines.push(`server HTML saved in ${r.reportDir}`);
  const skipped = r.scenarios.flatMap((s) => [s.serverHtml, s.hydration, s.behavior]).filter((i) => i.status === 'skip' && i.skip !== 'requested');
  if (skipped.length) lines.push(`${skipped.length} check(s) skipped: a skipped check verified nothing.`);
  lines.push(r.verdict === 'pass' ? 'SSR check passed.' : r.verdict === 'fail' ? 'SSR check failed.' : 'SSR check not verified: some checks could not run.');
  return lines.join('\n');
}

/** Aggregate one check across scenarios: fail wins, then skip when nothing ran, else pass. */
function aggregate(name: string, items: SsrItem[]): CheckResult {
  const failed = items.map((i, n) => ({ i, n })).filter((x) => x.i.status === 'fail');
  const ran = items.filter((i) => i.status === 'pass');
  const skipped = items.filter((i) => i.status === 'skip');
  const data = { scenarios: items.length, passed: ran.length, failed: failed.length, skipped: skipped.length };
  // details.unverified: a skip the user did not ask for (the gate should report "not verified", not a pass).
  const details = { unverified: skipped.some((i) => i.skip !== 'requested') };
  if (failed.length) return { name, status: 'fail', reason: failed.slice(0, 3).map((x) => `${x.i.reason}\n${(x.i.differences ?? []).join('\n')}`.trim()).join('\n'), data, details };
  if (!ran.length) return { name, status: 'skip', reason: items[0]?.reason ?? 'no scenarios', data, details };
  return { name, status: 'pass', reason: `${ran.length}/${items.length} scenario(s) passed${skipped.length ? `; ${skipped.length} skipped: ${skipped[0]!.reason}` : ''}`, data, details };
}

/** Gate checks in the gate's shape. Wire as: if (ssrConfig(u).enabled || opts.ssr) checks.push(...(await ssrGateChecks(u, ...))). */
export async function ssrGateChecks(u: Unit, opts: SsrOptions = {}): Promise<CheckResult[]> {
  let r: SsrResult;
  try {
    r = await ssrCheck(u, opts);
  } catch (e) {
    return [{ name: 'ssr', status: 'fail', reason: `the SSR check could not run: ${(e as Error).message.split('\n')[0]}` }];
  }
  const checks = [
    aggregate('ssr-html', r.scenarios.map((s) => s.serverHtml)),
    aggregate('ssr-hydration', r.scenarios.map((s) => s.hydration)),
    aggregate('ssr-behavior', r.scenarios.map((s) => s.behavior)),
  ];
  for (const n of r.notes) checks[0]!.reason += `\nnote: ${n}`;
  return checks;
}

/** Why the gate should report "not verified" for these checks (a skipped or partly skipped SSR check that was not asked for), or null. */
export function ssrNotVerified(checks: CheckResult[]): string | null {
  const bad = checks.find((c) => c.name.startsWith('ssr') && c.status !== 'fail' && (c.details as { unverified?: boolean } | undefined)?.unverified);
  return bad ? `SSR check incomplete (${bad.name}): ${bad.reason.split('\n')[0]}` : null;
}
