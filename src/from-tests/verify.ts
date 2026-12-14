// Self-verification: a generated scenario, recorded by the tool, must reproduce what the
// test's own DOM looked like at the same moments. Anything else is rejected.
import { JSDOM } from 'jsdom';
import { sourceAdapter } from '../adapters/index.js';
import { normalizeChildren, render, setResidue } from '../normalize.js';
import { useSharedStyleDocument } from '../style-doc.js';
import type { ControlState, ScenarioResult, SourceKind } from '../types.js';
import type { Candidate, Check } from './types.js';

export interface Mismatch {
  at: 'mount' | number;
  kind: 'dom' | 'controls' | 'spy' | 'focus' | 'incomplete';
  detail: string;
  expected?: string;
  got?: string;
}

export interface Verification {
  compared: number;
  /** Rejecting differences. */
  mismatches: Mismatch[];
  /** Focus differs after fireEvent/trigger/setValue, which never move focus: expected, counted. */
  focusExpected: number;
  /** Only the caret/selection differs. */
  selectionOnly: number;
}

/** Normalized text of the DOM a test saw (container.innerHTML) under the source's residue rules. */
export function canonicalHtml(html: string, source: SourceKind): string {
  const dom = new JSDOM(`<div id="r">${html}</div>`);
  useSharedStyleDocument();
  setResidue(sourceAdapter(source).residue);
  try {
    return render(normalizeChildren(dom.window.document.getElementById('r')!));
  } finally {
    setResidue(undefined);
  }
}

const stripSelection = (cs: ControlState[]) => JSON.stringify(cs.map(({ selection: _s, ...c }) => c));

function short(s: string): string {
  return s.length > 300 ? s.slice(0, 300) + '...' : s;
}

export function verifyCandidate(result: ScenarioResult, cand: Candidate, source: SourceKind): Verification {
  const v: Verification = { compared: 0, mismatches: [], focusExpected: 0, selectionOnly: 0 };
  if (result.fatal) {
    v.mismatches.push({ at: 'mount', kind: 'incomplete', detail: `the tool's replay did not complete: ${result.fatal}` });
    return v;
  }
  for (const chk of cand.checks) compareOne(result, chk, source, v);
  return v;
}

function compareOne(result: ScenarioResult, chk: Check, source: SourceKind, v: Verification): void {
  if (chk.dom === undefined) return;
  const obs = result.observations.find((o) => o.at === chk.at);
  if (!obs) {
    v.mismatches.push({ at: chk.at, kind: 'incomplete', detail: `no observation at ${chk.at}` });
    return;
  }
  v.compared++;
  const want = canonicalHtml(chk.dom, source);
  const got = render(obs.dom);
  if (got !== want) v.mismatches.push({ at: chk.at, kind: 'dom', detail: 'DOM differs', expected: short(want), got: short(got) });
  if (chk.state) {
    if (stripSelection(obs.controls) !== stripSelection(chk.state.controls)) {
      v.mismatches.push({ at: chk.at, kind: 'controls', detail: 'control values differ', expected: short(stripSelection(chk.state.controls)), got: short(stripSelection(obs.controls)) });
    } else if (JSON.stringify(obs.controls) !== JSON.stringify(chk.state.controls)) v.selectionOnly++;
    if ((obs.focus ?? null) !== (chk.state.focus ?? null)) {
      if (chk.rawEvents) v.focusExpected++;
      else v.mismatches.push({ at: chk.at, kind: 'focus', detail: 'focus differs', expected: String(chk.state.focus), got: String(obs.focus) });
    }
  }
  if (chk.spy) {
    const upto = result.observations.filter((o) => o.at === 'mount' || (typeof o.at === 'number' && chk.at !== 'mount' && o.at <= chk.at));
    for (const [name, n] of Object.entries(chk.spy)) {
      const rec = upto.reduce((s, o) => s + o.spies.filter((c) => c.name === name).length, 0);
      if (rec !== n) v.mismatches.push({ at: chk.at, kind: 'spy', detail: `spy ${name} called ${rec} time(s) in the tool, ${n} in the test`, expected: String(n), got: String(rec) });
    }
  }
}

/** First mismatch as one line (for the rejected file and text output). */
export function describeMismatch(m: Mismatch): string {
  return `${m.kind} differs at ${m.at}${m.expected !== undefined ? ` (test: ${m.expected} / tool: ${m.got})` : m.detail ? ` (${m.detail})` : ''}`;
}
