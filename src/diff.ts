// Compare an expected (recorded) run with an actual (port) run and report the
// first difference per scenario, with a path into the DOM. Accepted (known)
// differences are skipped and comparison continues after them.
import type { ControlState, Difference, DomNode, IgnoreChannel, KnownDiff, Observation, ScenarioResult } from './types.js';
import { renderNode } from './normalize.js';

export interface DiffOptions {
  ignore?: IgnoreChannel[];
  /**
   * Accepted differences. A difference is accepted when an entry has the same
   * scenario, step and exact path. With `anyScenario` (fuzz cases, which have no
   * recorded names), the path alone must match.
   */
  known?: KnownDiff[];
  anyScenario?: boolean;
  /** Channels switched off (selftest's mutation check uses this; not a user option). */
  disable?: Channel[];
  /** Named accepted divergences (unit.json "acceptDivergences"), see DIVERGENCES. */
  accept?: readonly DivergenceName[];
  /** Internal: do not compute `coveredBy`. */
  noHint?: boolean;
}

/**
 * Named accepted divergences: precise built-in matchers for real, understood framework
 * differences that a unit may opt in to (unit.json "acceptDivergences"). Off by default.
 */
export const DIVERGENCES = {
  'textarea-initial-caret': {
    decision: 'docs/decisions.md #12',
    summary: 'a controlled <textarea value> with initial text: React puts the caret at 0, Octane at the end',
  },
} as const;
export type DivergenceName = keyof typeof DIVERGENCES;
export const DIVERGENCE_NAMES = Object.keys(DIVERGENCES) as DivergenceName[];

export const divergenceLine = (name: DivergenceName, n: number): string => `accepted divergence ${name}: ${n} difference(s) (${DIVERGENCES[name].decision})`;
export const divergenceHint = (names: readonly DivergenceName[]): string =>
  `hint: every difference above is one the named divergence ${names.join(', ')} accepts (${DIVERGENCES[names[0]!].decision}: ${DIVERGENCES[names[0]!].summary}). If that is acceptable for this unit, add "acceptDivergences": [${names.map((n) => JSON.stringify(n)).join(', ')}] to unit.json, review it, and pass the new --accept-known-diffs hash gate prints.`;

/** Count differences per divergence name. */
export function countDivergences(list: Difference[]): Partial<Record<DivergenceName, number>> {
  const out: Partial<Record<DivergenceName, number>> = {};
  for (const d of list) out[d.divergence as DivergenceName] = (out[d.divergence as DivergenceName] ?? 0) + 1;
  return out;
}

/** type/paste of the empty string enters nothing and moves no caret, so it does not count as typing. */
const TOUCHING_STEP = /^(?!(?:type|paste) "" )(type|paste|clear|click|dblclick)\b/;

function controlAt(o: Observation | undefined, path: string): ControlState | undefined {
  return o?.controls.find((c) => c.path === path);
}

/**
 * textarea-initial-caret. Matches only a `selection` difference on a <textarea> at observation i where:
 * the original's caret is [0,0], the port's is [n,n] with n the port textarea's value length, both
 * values are equal, and the textarea was not typed into, pasted into, cleared, clicked or had its value
 * changed (other than by a rerender; typing the empty string enters nothing) in any step up to and including i. "Touched" is judged from what was
 * observed: a type/paste/clear/click step (not aimed by role at something other than a textbox) that left that textarea focused on either side, or any step
 * after which its value on either side differs from the step before.
 */
export function textareaInitialCaret(eo: Observation[], go: Observation[], i: number, where: string): boolean {
  if (!where.endsWith(': selection')) return false;
  const path = where.slice(0, -': selection'.length);
  const last = path.split(' > ').pop() ?? '';
  if (!/^textarea(?![\w-])/.test(last)) return false;
  const x = controlAt(eo[i], path);
  const y = controlAt(go[i], path);
  if (!x || !y || x.value === undefined || x.value !== y.value || !x.selection || !y.selection) return false;
  if (x.selection[0] !== 0 || x.selection[1] !== 0) return false;
  const n = y.value!.length;
  if (y.selection[0] !== n || y.selection[1] !== n) return false;
  for (let j = 0; j <= i; j++) {
    const e = eo[j];
    const g = go[j];
    if (!e || !g) return false;
    const label = e.step ?? '';
    // A step aimed (by role) at something that is not a textbox, such as a button, did not touch the textarea even if it kept focus.
    const role = /^\S+ (?:"(?:[^"\\]|\\.)*" (?:into|to) )?role=(\S+)/.exec(label)?.[1];
    if (TOUCHING_STEP.test(label) && (e.focus === path || g.focus === path) && (role === undefined || role === 'textbox')) return false;
    if (j > 0 && !label.startsWith('rerender')) {
      for (const [a, b] of [[eo[j - 1], e], [go[j - 1], g]] as const) {
        const before = controlAt(a, path)?.value;
        const after = controlAt(b, path)?.value;
        if (before !== after) return false;
      }
    }
  }
  return true;
}

/** Name of the accepted divergence that covers this difference, if one is on and matches. */
export function divergenceFor(accept: readonly DivergenceName[] | undefined, eo: Observation[], go: Observation[], i: number, where: string): DivergenceName | null {
  if (accept?.includes('textarea-initial-caret') && textareaInitialCaret(eo, go, i, where)) return 'textarea-initial-caret';
  return null;
}

/** Every difference in a scenario covered by an accepted divergence (comparison does not stop at a failure). */
export function allDivergences(expected: ScenarioResult, got: ScenarioResult, accept: readonly DivergenceName[], opts: DiffOptions = {}): Difference[] {
  const out: Difference[] = [];
  const n = Math.min(expected.observations.length, got.observations.length);
  for (let i = 0; i < n; i++) {
    const e = expected.observations[i]!;
    for (const { channel: _c, ...d } of diffObservationAll(e, got.observations[i]!, opts)) {
      const name = divergenceFor(accept, expected.observations, got.observations, i, d.where);
      if (name) out.push({ scenario: expected.name, at: e.at, ...d, divergence: name });
    }
  }
  return out;
}

/** What part of an observation a difference is in. */
export type Channel = 'target' | 'errors' | 'dom' | 'host' | 'outside' | 'head' | 'controls' | 'focus' | 'spies' | 'console' | 'title' | 'submit' | 'timers' | 'run';
export const CHANNELS: Channel[] = ['target', 'errors', 'dom', 'host', 'outside', 'head', 'controls', 'focus', 'spies', 'console', 'title', 'submit', 'timers'];

type Raw = { where: string; expected: string; got: string; channel?: Channel };

const show = (v: unknown) => (v === undefined ? '(none)' : JSON.stringify(v));
const LIMIT = 200;

function seg(n: DomNode & object, siblings: DomNode[]): string {
  const cls = n.attrs.class ? '.' + n.attrs.class.split(' ').slice(0, 2).join('.') : '';
  const id = n.attrs.id ? '#' + n.attrs.id : '';
  const same = siblings.filter((s) => typeof s !== 'string' && s.tag === n.tag);
  const nth = same.length > 1 ? `:nth(${same.indexOf(n)})` : '';
  return n.tag + id + cls + nth;
}

function textOf(nodes: DomNode[]): string {
  return nodes.map((n) => (typeof n === 'string' ? n : textOf(n.children))).join('');
}

function short(s: string, max = 160): string {
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function describe(n: DomNode): string {
  return typeof n === 'string' ? `text ${JSON.stringify(n)}` : short(renderNode(n), 120);
}

/** Every difference between two node lists (in document order, bounded). */
export function diffDomAll(a: DomNode[], b: DomNode[], path = '', out: Raw[] = []): Raw[] {
  const here = path || '(root)';
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n && out.length < LIMIT; i++) {
    const x = a[i];
    const y = b[i];
    if (x === undefined) {
      out.push({ where: here, expected: 'no more children', got: `extra ${describe(y!)}` });
      return out;
    }
    if (y === undefined) {
      out.push({ where: here, expected: describe(x), got: 'missing' });
      return out;
    }
    if (typeof x === 'string' || typeof y === 'string') {
      if (typeof x === 'string' && typeof y === 'string') {
        if (x !== y) out.push({ where: `${here}: text`, expected: JSON.stringify(x), got: JSON.stringify(y) });
        continue;
      }
      // Text versus element: structure differs from here on; one message for the level.
      if (textOf(a) !== textOf(b)) out.push({ where: `${here}: text`, expected: JSON.stringify(textOf(a)), got: JSON.stringify(textOf(b)) });
      else out.push({ where: here, expected: describe(x), got: describe(y) });
      return out;
    }
    const p = (path ? path + ' > ' : '') + seg(x, a);
    // A changed tag is one difference; attributes and children are still compared, so
    // accepting it (known-diffs) never hides anything inside the element.
    if (x.tag !== y.tag) out.push({ where: p, expected: `<${x.tag}>`, got: `<${y.tag}>` });
    const keys = [...new Set([...Object.keys(x.attrs), ...Object.keys(y.attrs)])].sort();
    for (const k of keys) {
      if (x.attrs[k] !== y.attrs[k]) out.push({ where: `${p}: attribute ${k}`, expected: show(x.attrs[k]), got: show(y.attrs[k]) });
    }
    diffDomAll(x.children, y.children, p, out);
  }
  return out;
}

/** First difference between two normalized node lists, or null. */
export function diffDom(a: DomNode[], b: DomNode[], path = ''): Raw | null {
  return diffDomAll(a, b, path)[0] ?? null;
}

const CONTROL_KEYS: (keyof ControlState)[] = ['value', 'checked', 'indeterminate', 'selected', 'disabled', 'readOnly', 'required', 'multiple', 'selection', 'open'];

/** Every difference between two observations, in comparison order. */
export function diffObservationAll(e: Observation, g: Observation, opts: DiffOptions = {}): Raw[] {
  const out: Raw[] = [];
  const tag = (from: number, channel: Channel) => {
    for (let i = from; i < out.length; i++) out[i]!.channel ??= channel;
  };
  let mark = 0;
  const next = (channel: Channel) => {
    tag(mark, channel);
    mark = out.length;
  };
  if ((e.missingTarget ?? null) !== (g.missingTarget ?? null)) {
    out.push({ where: 'target', expected: e.missingTarget ? `not found: ${e.missingTarget}` : 'found', got: g.missingTarget ? `not found: ${g.missingTarget}` : 'found' });
  }
  if ((e.waitTimedOut ?? null) !== (g.waitTimedOut ?? null)) {
    out.push({ where: 'waitFor', expected: e.waitTimedOut ? 'timed out' : 'condition met', got: g.waitTimedOut ? 'timed out' : 'condition met' });
  }
  const ee = e.errors ?? [];
  const ge = g.errors ?? [];
  next('target');
  if (JSON.stringify(ee) !== JSON.stringify(ge)) out.push({ where: 'errors', expected: show(ee), got: show(ge) });
  next('errors');
  diffDomAll(e.dom, g.dom, '', out);
  next('dom');
  if (JSON.stringify(e.host ?? {}) !== JSON.stringify(g.host ?? {})) {
    out.push({
      where: '(host element attributes)',
      expected: show(e.host ?? {}),
      got: g.host ? show(g.host) : `${show({})} (the port has no host element to put them on; use "host": "keep" in unit.json and give the port one root element)`,
    });
  }
  next('host');
  diffDomAll(e.outside ?? [], g.outside ?? [], '(outside the component)', out);
  next('outside');
  diffDomAll(e.head ?? [], g.head ?? [], '(document head)', out);
  next('head');
  const ec = e.controls ?? [];
  const gc = g.controls ?? [];
  for (let i = 0; i < Math.max(ec.length, gc.length); i++) {
    const x = ec[i];
    const y = gc[i];
    if (!x || !y) {
      out.push({ where: 'controls', expected: show(x), got: show(y) });
      break;
    }
    for (const k of CONTROL_KEYS) {
      if (JSON.stringify(x[k]) !== JSON.stringify(y[k])) out.push({ where: `${x.path}: ${k}`, expected: show(x[k]), got: show(y[k]) });
    }
  }
  next('controls');
  const ig = new Set(opts.ignore ?? []);
  if (!ig.has('focus') && e.focus !== g.focus) out.push({ where: 'focus', expected: show(e.focus), got: show(g.focus) });
  next('focus');
  const a = e.spies ?? [];
  const b = g.spies ?? [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) {
      out.push({
        where: `spy call ${i}`,
        expected: a[i] ? `${a[i]!.name}(${short(JSON.stringify(a[i]!.args).slice(1, -1))})` : 'no call',
        got: b[i] ? `${b[i]!.name}(${short(JSON.stringify(b[i]!.args).slice(1, -1))})` : 'no call',
      });
      break;
    }
  }
  next('spies');
  if (!ig.has('console') && JSON.stringify(e.console ?? []) !== JSON.stringify(g.console ?? [])) out.push({ where: 'console', expected: show(e.console), got: show(g.console) });
  next('console');
  if (!ig.has('title') && (e.title ?? null) !== (g.title ?? null)) out.push({ where: 'document.title', expected: show(e.title), got: show(g.title) });
  next('title');
  if (e.submitPrevented !== g.submitPrevented) out.push({ where: 'submit default prevented', expected: show(e.submitPrevented), got: show(g.submitPrevented) });
  next('submit');
  const off = new Set(opts.disable ?? []);
  return off.size ? out.filter((d) => !off.has(d.channel!)) : out;
}

/** First difference between two observations, or null. */
export function diffObservation(e: Observation, g: Observation, opts: DiffOptions = {}): Raw | null {
  const first = diffObservationAll(e, g, opts)[0];
  if (!first) return null;
  const { channel: _c, ...rest } = first;
  return rest;
}

export function isKnown(d: Difference, known: KnownDiff[], anyScenario = false): boolean {
  return known.some((k) => {
    if (k.path === undefined || k.path !== d.where) return false;
    // Fuzz cases have no recorded names: there an entry applies only to the very same
    // difference it accepted in the recorded scenarios (path + expected + got).
    if (anyScenario) return k.expected !== undefined && k.got !== undefined && k.expected === d.expected && k.got === d.got;
    if (k.scenario !== d.scenario || k.at !== d.at) return false;
    return (k.expected === undefined || k.expected === d.expected) && (k.got === undefined || k.got === d.got);
  });
}

export interface ScenarioDiff {
  /** First difference not covered by an accepted known difference. */
  first: Difference | null;
  /** Accepted differences that were skipped. */
  accepted: Difference[];
  /** Differences covered by an opted-in named divergence (unit.json "acceptDivergences"). */
  divergences: Difference[];
  /** Not opted in, but every non-known difference of the scenario is one a named divergence would cover. */
  coveredBy?: DivergenceName[];
}

export function diffScenarioDetailed(expected: ScenarioResult, got: ScenarioResult, opts: DiffOptions = {}): ScenarioDiff {
  const base = { scenario: expected.name };
  const accepted: Difference[] = [];
  const known = opts.known ?? [];
  const divergences: Difference[] = [];
  const accept = opts.accept ?? [];
  const done = (first: Difference | null): ScenarioDiff => {
    const r: ScenarioDiff = { first, accepted, divergences };
    // Hint support: would opting in to the missing divergences make this scenario match?
    const missing = DIVERGENCE_NAMES.filter((x) => !accept.includes(x));
    if (first && missing.length && !opts.noHint) {
      const all = diffScenarioDetailed(expected, got, { ...opts, accept: DIVERGENCE_NAMES, noHint: true });
      if (!all.first) r.coveredBy = [...new Set(all.divergences.map((d) => d.divergence as DivergenceName).filter((x) => missing.includes(x)))];
    }
    return r;
  };
  if (got.fatal && !expected.fatal) return done({ ...base, at: 'mount', where: 'run', expected: 'completed', got: got.fatal });
  const n = Math.max(expected.observations.length, got.observations.length);
  for (let i = 0; i < n; i++) {
    const e = expected.observations[i];
    const g = got.observations[i];
    if (!e || !g) {
      return done({ ...base, at: (e ?? g)!.at, where: 'run', expected: e ? 'an observation' : 'run ended', got: g ? 'an observation' : got.fatal ?? 'run ended' });
    }
    for (const { channel: _c, ...d } of diffObservationAll(e, g, opts)) {
      const out: Difference = { ...base, at: e.at, ...d };
      if (e.step) out.step = e.step;
      const named = divergenceFor(accept, expected.observations, got.observations, i, d.where);
      if (named) {
        divergences.push({ ...out, divergence: named });
        continue;
      }
      if (isKnown(out, known, opts.anyScenario)) {
        accepted.push(out);
        continue;
      }
      return done(out);
    }
  }
  if (expected.fatal && !got.fatal) return done({ ...base, at: 'mount', where: 'run', expected: expected.fatal, got: 'completed' });
  if (!(opts.disable ?? []).includes('timers') && (expected.pendingTimers ?? 0) !== (got.pendingTimers ?? 0)) {
    const last = expected.observations[expected.observations.length - 1];
    return done({ ...base, at: last?.at ?? 'mount', where: 'timers pending after unmount', expected: String(expected.pendingTimers ?? 0), got: String(got.pendingTimers ?? 0) });
  }
  return done(null);
}

export function diffScenario(expected: ScenarioResult, got: ScenarioResult, opts: DiffOptions = {}): Difference | null {
  return diffScenarioDetailed(expected, got, opts).first;
}

export function formatDifference(d: Difference): string {
  const at = d.at === 'mount' ? 'after mount' : `after step ${d.at}${d.step ? ` (${d.step})` : ''}`;
  return `- ${d.scenario}, ${at}\n  ${d.where}: expected ${d.expected}, got ${d.got}`;
}
