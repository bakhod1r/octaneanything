// report --html: write <unit>/report/report.html, one self-contained file.
// The gate verdict comes from disk (as report does). The port's observations come
// from re-running the port now (as diff does); nothing stored is shown as current
// port output. If the port cannot run, the page says so and shows no port column.
import fs from 'node:fs';
import { safeWrite } from '../fsafe.js';
import path from 'node:path';
import type { Command } from './index.js';
import type { CheckResult, DomNode, KnownDiff, Observation, Scenario, ScenarioResult } from '../types.js';
import { allDivergences, DIVERGENCES, diffObservationAll, diffScenarioDetailed, isKnown, type DivergenceName } from '../diff.js';
import { runSide } from '../runner/run.js';
import { buildReport } from './report.js';
import { reportPath } from './next.js';
import { acceptedDivergences, locateUnit, readKnownDiffs, readRecording, readScenarios, UsageError, type Unit } from '../unit.js';
import { readUnitState, type UnitState } from './map.js';
import { verdictOf } from './report.js';
import { esc, page } from '../html/page.js';
import { renderTreePair } from '../html/tree.js';

export type HtmlVerdict = 'pass' | 'fail' | 'not-verified' | 'stale' | 'ungated';

/** Every channel this page knows how to lay out; anything else is shown generically. */
const KNOWN_KEYS = new Set(['at', 'step', 'dom', 'controls', 'focus', 'spies', 'console', 'errors', 'title', 'missingTarget', 'matches', 'candidates', 'outside', 'head', 'submitPrevented']);

export function htmlVerdict(s: UnitState): HtmlVerdict {
  const v = verdictOf(s);
  if (v === 'passed') return 'pass';
  if (v === 'passed-outdated') return 'stale';
  if (v === 'failed') return 'fail';
  return v === 'not-verified' ? 'not-verified' : 'ungated';
}

export const VERDICT_TEXT: Record<HtmlVerdict, { title: string; cls: string; line: string }> = {
  pass: { title: 'GATE PASSED', cls: 'v-pass', line: 'The last gate passed and no input it depended on has changed since.' },
  fail: { title: 'GATE FAILED', cls: 'v-fail', line: 'This port is not done. The failing checks of the last gate are listed below. A gate can fail on its held-out (fresh and perturbed) cases while every recorded scenario matches, so a recorded-scenario match count shown beside this verdict does not contradict it.' },
  'not-verified': { title: 'NOT VERIFIED', cls: 'v-notverified', line: 'The last gate ran without its held-out check, or with too few held-out cases. This is not a pass.' },
  stale: { title: 'STALE: NOT A CURRENT PASS', cls: 'v-stale', line: 'The last gate passed, but the port, scenarios, recording or known differences changed after it. Run gate again before relying on this port.' },
  ungated: { title: 'NOT GATED', cls: 'v-ungated', line: 'No gate has been run for this unit, so nothing here shows the port is done.' },
};

export interface PortRun {
  results: ScenarioResult[] | null;
  /** Why the port could not be run, when results is null. */
  error?: string;
  blocked?: string[];
}

export interface HtmlReportOptions {
  now?: Date;
  /** Port results to use instead of running the port (tests). */
  port?: PortRun;
}

const at = (a: Observation['at']) => (a === 'mount' ? 'mount' : `step ${a}`);
const json = (v: unknown) => (v === undefined ? '(none)' : JSON.stringify(v, null, 1));
const pre = (v: unknown) => `<pre>${esc(typeof v === 'string' ? v : json(v))}</pre>`;

function kvRow(name: string, a: unknown, b: unknown, havePort: boolean): string {
  const differs = havePort && JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
  return `<tr><td>${esc(name)}${differs ? ' <span class="pill p-bad">differs</span>' : ''}</td><td class="${differs ? 'diffc' : ''}">${pre(a)}</td><td class="${differs ? 'diffc' : ''}">${havePort ? pre(b) : '<em>port not run</em>'}</td></tr>`;
}

function controlsRows(a: Observation['controls'], b: Observation['controls'] | undefined, havePort: boolean): string {
  const paths = [...new Set([...(a ?? []).map((c) => c.path), ...(b ?? []).map((c) => c.path)])];
  return paths
    .map((p) => {
      const x = (a ?? []).find((c) => c.path === p);
      const y = (b ?? []).find((c) => c.path === p);
      const strip = (c: typeof x) => (c ? Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'path')) : undefined);
      return kvRow(`control ${p}`, strip(x), strip(y), havePort);
    })
    .join('');
}

function treeBlock(label: string, a: DomNode[], b: DomNode[] | null): string {
  const { html, identical } = renderTreePair(a, b);
  const tag = b === null ? '<span class="pill p-warn">port not run</span>' : identical ? '<span class="pill p-ok">identical</span>' : '<span class="pill p-bad">differs</span>';
  return `<h4>${esc(label)} ${tag}</h4><div class="cols" role="group" aria-label="${esc(label)}: original left, port right"><div class="hd">original (recorded)</div><div class="hd">port (run now)</div><div class="tree">${html}</div></div>`;
}

function stepSection(sc: string, e: Observation | undefined, g: Observation | undefined, known: KnownDiff[], ignore: NonNullable<Unit['config']['ignore']>, havePort: boolean, divergent: Map<string, string> = new Map()): { html: string; differs: boolean; accepted: number } {
  const o = (e ?? g)!;
  const label = `${at(o.at)}${o.step ? `: ${o.step}` : ''}`;
  let diffs: { where: string; expected: string; got: string; accepted: boolean; reason?: string }[] = [];
  if (e && g) {
    diffs = diffObservationAll(e, g, { ignore }).map((d) => {
      const dv = divergent.get(`${e.at}|${d.where}|${d.expected}|${d.got}`);
      if (dv) return { ...d, accepted: true, reason: `accepted divergence ${dv} (${DIVERGENCES[dv as DivergenceName].decision})` };
      const k = known.find((k) => isKnown({ scenario: sc, at: e.at, where: d.where, expected: d.expected, got: d.got }, [k]));
      return k ? { ...d, accepted: true, reason: `known-diffs.jsonl: ${k.reason}` } : { ...d, accepted: false };
    });
  } else if (havePort) diffs = [{ where: 'run', expected: e ? 'an observation' : 'run ended', got: g ? 'an observation' : 'run ended', accepted: false }];
  const open = diffs.filter((d) => !d.accepted);
  const accepted = diffs.length - open.length;
  const pill = !havePort
    ? '<span class="pill p-warn">port not run</span>'
    : open.length
      ? `<span class="pill p-bad">${open.length} difference(s)</span>`
      : accepted
        ? `<span class="pill p-acc">matches with ${accepted} accepted known difference(s)</span>`
        : '<span class="pill p-ok">matches</span>';
  const parts: string[] = [];
  if (diffs.length) {
    parts.push('<ul class="difflist">' + diffs.map((d) => `<li>${d.accepted ? `<span class="acc">accepted (${esc(d.reason)})</span> ` : ''}<code>${esc(d.where)}</code>: expected <code>${esc(d.expected)}</code>, got <code>${esc(d.got)}</code></li>`).join('') + '</ul>');
  }
  if (e) {
    parts.push(treeBlock('DOM', e.dom ?? [], g ? g.dom ?? [] : havePort ? [] : null));
    if ((e.outside?.length ?? 0) || (g?.outside?.length ?? 0)) parts.push(treeBlock('Outside the component (portals)', e.outside ?? [], g ? g.outside ?? [] : null));
    if ((e.head?.length ?? 0) || (g?.head?.length ?? 0)) parts.push(treeBlock('Document head', e.head ?? [], g ? g.head ?? [] : null));
    const rows: string[] = [];
    rows.push(controlsRows(e.controls, g?.controls, havePort));
    rows.push(kvRow('focus', e.focus, g?.focus, havePort));
    rows.push(kvRow('spy calls', e.spies, g?.spies, havePort));
    rows.push(kvRow('console', e.console, g?.console, havePort));
    rows.push(kvRow('errors', e.errors, g?.errors, havePort));
    if (e.title !== undefined || g?.title !== undefined) rows.push(kvRow('document.title', e.title, g?.title, havePort));
    if (e.submitPrevented !== undefined || g?.submitPrevented !== undefined) rows.push(kvRow('submit default prevented', e.submitPrevented, g?.submitPrevented, havePort));
    if (e.missingTarget !== undefined || g?.missingTarget !== undefined) rows.push(kvRow('target not found', e.missingTarget, g?.missingTarget, havePort));
    // Channels this page has no layout for are shown as JSON, never dropped.
    const extra = [...new Set([...Object.keys(e), ...Object.keys(g ?? {})])].filter((k) => !KNOWN_KEYS.has(k)).sort();
    for (const k of extra) rows.push(kvRow(`${k} (channel)`, (e as unknown as Record<string, unknown>)[k], (g as unknown as Record<string, unknown> | undefined)?.[k], havePort));
    parts.push(`<table class="kv"><thead><tr><th>channel</th><th>original (recorded)</th><th>port (run now)</th></tr></thead><tbody>${rows.join('')}</tbody></table>`);
  }
  const differs = open.length > 0;
  return {
    html: `<details class="step ${differs ? 'diff' : 'same'}"${differs ? ' open' : ''}><summary>${esc(label)} ${pill}</summary><div class="body">${parts.join('')}</div></details>`,
    differs,
    accepted,
  };
}

function scenarioSection(sc: Scenario | undefined, exp: ScenarioResult, got: ScenarioResult | undefined, u: Unit, known: KnownDiff[], havePort: boolean): { html: string; ok: boolean } {
  const ignore = u.config.ignore ?? [];
  const accept = acceptedDivergences(u);
  const divergent = new Map<string, string>();
  if (got && accept.length) for (const d of allDivergences(exp, got, accept, { ignore })) divergent.set(`${d.at}|${d.where}|${d.expected}|${d.got}`, d.divergence!);
  const steps: string[] = [];
  let bad = 0;
  const n = Math.max(exp.observations.length, got?.observations.length ?? 0);
  for (let i = 0; i < n; i++) {
    const r = stepSection(exp.name, exp.observations[i], got?.observations[i], known, ignore, havePort && !!got, divergent);
    if (r.differs) bad++;
    steps.push(r.html);
  }
  const first = got ? diffScenarioDetailed(exp, got, { ignore, known, accept }).first : null;
  const ok = havePort && !!got && first === null;
  const extra: string[] = [];
  if (havePort && !got) extra.push('<p class="st-fail">The port run has no result for this scenario.</p>');
  if (got?.fatal || exp.fatal) extra.push(`<table class="kv"><tbody>${kvRow('fatal', exp.fatal, got?.fatal, havePort)}</tbody></table>`);
  if ((exp.pendingTimers ?? 0) || (got?.pendingTimers ?? 0)) extra.push(`<table class="kv"><tbody>${kvRow('timers pending after unmount', exp.pendingTimers ?? 0, got?.pendingTimers ?? 0, havePort)}</tbody></table>`);
  if (first && !bad) extra.push(`<p class="st-fail">First difference: <code>${esc(first.where)}</code>: expected <code>${esc(first.expected)}</code>, got <code>${esc(first.got)}</code></p>`);
  const pill = !havePort ? '<span class="pill p-warn">port not run</span>' : ok ? '<span class="pill p-ok">matches</span>' : '<span class="pill p-bad">differs</span>';
  const props = sc ? `<p>props <code>${esc(JSON.stringify(sc.props))}</code>, ${sc.steps.length} step(s)</p>` : '';
  return {
    html: `<details class="scenario"${ok ? '' : ' open'}><summary><strong>${esc(exp.name)}</strong> ${pill}</summary><div class="body">${props}${extra.join('')}${steps.join('')}</div></details>`,
    ok,
  };
}

function checksTable(s: UnitState): string {
  if (!s.lastGate) return '<p>No gate run.</p>';
  const checks: CheckResult[] | null = s.lastGate.checks;
  const head = `<p>Last gate: <strong>${esc(s.lastGate.outcome === 'not-verified' ? 'not verified' : s.lastGate.outcome)}</strong> at ${esc(s.lastGate.at)}, seed ${esc(s.lastGate.seed ?? 'unknown')}.</p>`;
  if (!checks) {
    return head + '<p>Only check statuses are on disk (status.json); no audit line with reasons was found.</p><ul>' + s.lastGate.checkSummary.map((c) => `<li>${esc(c)}</li>`).join('') + '</ul>';
  }
  const rows = checks.map((c) => `<tr><td>${esc(c.name)}</td><td class="st st-${esc(c.status)}">${esc(c.status === 'pass' ? 'pass' : c.status === 'fail' ? 'FAIL' : 'skipped')}</td><td><pre>${esc(c.reason)}</pre></td></tr>`);
  let held = '';
  const repro = checks.flatMap((c) => [...c.reason.matchAll(/reproduce:\s*(.+)/g)].map((m) => ({ check: c.name, cmd: m[1]!.trim() })));
  if (repro.length) held = '<h3>Held-out failures</h3><ul>' + repro.map((r) => `<li>${esc(r.check)}: reproduce with <code>${esc(r.cmd)}</code></li>`).join('') + '</ul>';
  return `${head}<table><thead><tr><th>check</th><th>status</th><th>reason</th></tr></thead><tbody>${rows.join('')}</tbody></table>${held}`;
}

export async function runPortNow(u: Unit, scenarios: Scenario[]): Promise<PortRun> {
  try {
    const r = await runSide(u, 'port', scenarios);
    return { results: r.results, blocked: r.blocked };
  } catch (e) {
    return { results: null, error: (e as Error).message };
  }
}

export async function buildHtmlReport(u: Unit, opts: HtmlReportOptions = {}): Promise<{ html: string; verdict: HtmlVerdict; matched: number; total: number; portError: string | null }> {
  const now = opts.now ?? new Date();
  const s = readUnitState(u);
  const verdict = htmlVerdict(s);
  const V = VERDICT_TEXT[verdict];
  let rec: ReturnType<typeof readRecording> = null;
  try {
    rec = readRecording(u);
  } catch {
    rec = null;
  }
  let scenarios: Scenario[] = [];
  try {
    scenarios = readScenarios(u).list;
  } catch {
    scenarios = [];
  }
  let kd: KnownDiff[] = [];
  try {
    kd = readKnownDiffs(u).list;
  } catch {
    kd = [];
  }
  const recorded = rec?.results ?? [];
  const toRun = scenarios.filter((sc) => recorded.some((r) => r.name === sc.name));
  const port: PortRun = opts.port ?? (recorded.length ? await runPortNow(u, toRun) : { results: null, error: 'no recording to compare against' });
  const havePort = port.results !== null;

  const B: string[] = [];
  B.push(`<section class="banner ${V.cls}" role="status" aria-live="polite" data-verdict="${verdict}"><h1>${esc(V.title)}</h1><p>${esc(V.line)}</p>`);
  if (s.stale.length) B.push(`<p><strong>Recording is stale:</strong> ${esc(s.stale.join('; '))}</p>`);
  if (s.changedSinceGate.length && s.lastGate) B.push(`<p>Changed since the last gate: ${esc(s.changedSinceGate.join(', '))}</p>`);
  B.push(`<p>Unit <code>${esc(s.name)}</code>. Page written ${esc(now.toISOString())}. The verdict above is the last gate result on disk; the scenario comparison below re-ran the port when this page was written.</p></section>`);

  const sections: string[] = [];
  let matched = 0;
  for (const exp of recorded) {
    const got = port.results?.find((r) => r.name === exp.name);
    const r = scenarioSection(scenarios.find((x) => x.name === exp.name), exp, got, u, kd, havePort);
    if (r.ok) matched++;
    sections.push(r.html);
  }
  const total = recorded.length;

  B.push('<nav class="toolbar" aria-label="Report controls"><button type="button" id="expand">Expand all</button><button type="button" id="collapse">Collapse all</button><button type="button" id="onlydiff" aria-pressed="false">Hide matching steps</button></nav>');
  B.push('<h2>Unit</h2><dl class="facts">');
  const fact = (k: string, v: string) => B.push(`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`);
  fact('name', s.name);
  fact('source', s.source);
  fact('original', s.original + (s.originalExists ? '' : ' (missing)'));
  fact('port', s.port + (s.portExists ? (s.portStub ? ' (still the unported stub)' : '') : ' (missing)'));
  fact('scenarios', `${s.scenarios} in scenarios.jsonl, ${s.recorded} recorded (${s.observations} observations)`);
  fact('recorded at', rec ? `${rec.meta.recordedAt} by ${rec.meta.tool} (observer ${rec.meta.observer ?? 1})` : 'no recording');
  fact('last diff', s.lastDiff ? `${s.lastDiff.result} at ${s.lastDiff.at}${s.diffCurrent ? '' : ' (inputs changed after it)'}` : 'none');
  fact('known differences', `${kd.length} in known-diffs.jsonl`);
  const acc = acceptedDivergences(u);
  fact('accepted divergences', acc.length ? acc.map((n) => `${n} (${DIVERGENCES[n].decision})`).join(', ') : 'none');
  B.push('</dl>');

  B.push('<h2>Gate checks</h2>', checksTable(s));

  B.push('<h2>Scenarios</h2>');
  if (!havePort) B.push(`<p class="st-fail"><strong>The port was not run:</strong> ${esc(port.error ?? 'unknown reason')}. Only the original's recorded observations are shown; no port output is shown, stored or otherwise.</p>`);
  else B.push(`<p>Port re-run now: <strong>${matched}/${total}</strong> recorded scenario(s) match${kd.length ? ' (counting accepted known differences as matching)' : ''}. Left: the original as recorded; right: the port as run for this page. This is a diff result, not the gate verdict.</p>`);
  for (const b of port.blocked ?? []) B.push(`<p class="st-fail">blocked import: ${esc(b)}</p>`);
  if (!total) B.push('<p>No recording.</p>');
  B.push(...sections);

  B.push('<h2>What this does not show</h2><ul><li>Both sides ran in jsdom, which is not a browser: layout, paint, CSS and real event timing were not exercised.</li><li>Only the recorded scenarios (and, in the gate, the seeded held-out inputs) were compared.</li><li>Recorded markup is shown as escaped text; nothing from the component is rendered or executed in this page.</li></ul>');

  return { html: page(`${V.title}: ${s.name} (octane-anything)`, B.join('\n')), verdict, matched, total, portError: havePort ? null : port.error ?? 'unknown' };
}

export function htmlReportPath(dir: string): string {
  return path.join(dir, 'report', 'report.html');
}

/** `report <unit> --html`. Re-runs the port; reads the gate verdict and the recording from disk. */
export const reportHtml: Command = async (input) => {
  const arg = input.positional[0];
  if (!arg) throw new UsageError('missing <unit>');
  const u = locateUnit(arg);
  const r = await buildHtmlReport(u);
  const file = htmlReportPath(u.dir);
  safeWrite(u.repo, file, r.html);
  // REPORT.md is rewritten too, from the same state on disk: it must never keep an old "GATE PASSED" next to a fresh HTML page.
  const md = buildReport(u);
  const mdFile = reportPath(u.dir);
  safeWrite(u.repo, mdFile, md.markdown);
  const lines = [`wrote ${file}`, `wrote ${mdFile} (${md.data.verdict})`, `${VERDICT_TEXT[r.verdict].title} (last gate on disk)`];
  lines.push(r.portError ? `port not run: ${r.portError}` : `port re-run now: ${r.matched}/${r.total} recorded scenario(s) match${r.verdict === 'fail' ? ' (only the recorded scenarios are re-run here; the last gate failed on other checks, such as held-out cases. Run gate for the failing check)' : ''}`);
  return { ok: true, text: lines.join('\n'), data: { path: file, markdownPath: mdFile, markdownVerdict: md.data.verdict, verdict: r.verdict, rerunPort: true, matched: r.matched, total: r.total, portError: r.portError } };
};
