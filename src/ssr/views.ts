// Server HTML -> three views, built on the project normalizer and its per-source residue rules.
//   structure  DOM ignoring control value/checked/selected attributes and textarea content
//   state      what form controls show before hydration, read from live DOM properties of the parsed HTML
//   markup     attributes as written (control attributes included), minus the explicit allow-list below
// Structure and state must match between original and port. Markup must match except for the allow-list.
import { JSDOM } from 'jsdom';
import type { ControlState, DomNode } from '../types.js';
import { controlStates, normalizeChildren, setResidue } from '../normalize.js';
import { diffDomAll } from '../diff.js';
import { useSharedStyleDocument } from '../style-doc.js';
import type { ServerResidue } from './residue.js';

export interface ServerViews {
  structure: DomNode[];
  state: ControlState[];
  markup: DomNode[];
}

/** Attributes the markup view moves under data-oa-* names so the structure normalizer keeps them. */
const CONTROL_ATTRS: Record<string, string[]> = {
  input: ['value', 'checked'],
  select: ['value'],
  textarea: ['value'],
  option: ['selected'],
};
const MOVED = 'data-oa-attr-';
const TEXT = 'data-oa-text';

/**
 * Markup differences between a source's server HTML and Octane's that are NOT user-visible and that
 * the HTML parser does not already erase. Narrow on purpose: (source, side, tag, attribute) and a reason.
 * Anything user-visible about the same attribute is caught by the state view, not hidden here.
 */
export interface MarkupAllowance {
  /** Original's source; the attribute is ignored on BOTH sides of that source's comparison. */
  source: string;
  tag: string;
  /** Attribute name, or "text" for a textarea's content. */
  attr: string;
  reason: string;
}
const OPTION_REASON = 'Octane (like React and Svelte) marks the chosen <option selected>; {S} writes the value on the <select> instead. The visible effect (a chosen option that is not the first) is compared by the state view, so the attribute itself is not compared.';
export const MARKUP_ALLOWANCES: MarkupAllowance[] = [
  { source: 'vue', tag: 'select', attr: 'value', reason: 'Vue writes <select :value="plan"> as value="pro" on the <select>; browsers ignore the attribute. What the user sees before hydration is compared by the state view.' },
  { source: 'vue', tag: 'option', attr: 'selected', reason: OPTION_REASON.replace('{S}', 'Vue') },
  { source: 'solid', tag: 'select', attr: 'value', reason: 'Solid writes <select value={plan}> as an attribute on the <select>; browsers ignore it. The state view reports what the user sees.' },
  { source: 'solid', tag: 'option', attr: 'selected', reason: OPTION_REASON.replace('{S}', 'Solid') },
  { source: 'solid', tag: 'textarea', attr: 'value', reason: 'Solid writes <textarea value={x}> as an attribute and leaves the element empty; browsers ignore the attribute. The state view reports the empty text area.' },
  { source: 'solid', tag: 'textarea', attr: 'text', reason: 'Solid leaves <textarea value={x}> empty, Octane writes the text as content. The state view reports what the user sees.' },
];

/**
 * Serialization differences the HTML parser erases before any view is built, so they need no
 * allow-list entry (each is pinned by a test in tests/ssr/views.test.ts):
 *  - boolean attribute spelling:  checked="" vs checked
 *  - void element spelling:       <input/> vs <input>
 *  - quote and entity escaping:   &quot; / &gt; / &amp; in text and attribute values
 *  - style spacing and order:     handled by the project normalizer's canonicalStyle
 */
export const PARSER_ERASED = ['checked="" vs checked', '<input/> vs <input>', 'quote and > escaping in text', 'style spacing'] as const;

export interface ViewOptions {
  /** Source of the original: selects the markup allow-list entries (applied to both sides of that comparison). */
  allowSource?: string;
}

function parse(html: string): { root: Element; close(): void } {
  const dom = new JSDOM(`<!doctype html><html><head></head><body><div id="root">${html}</div></body></html>`);
  return { root: dom.window.document.getElementById('root')!, close: () => dom.window.close() };
}

function dropResidueElements(root: Element, residue: ServerResidue): void {
  for (const sel of residue.dropElements ?? []) for (const el of Array.from(root.querySelectorAll(sel))) el.remove();
  const res = (residue.dropScriptText ?? []).map((s) => new RegExp(s));
  if (res.length) {
    for (const el of Array.from(root.querySelectorAll('script'))) if (res.some((re) => re.test(el.textContent ?? ''))) el.remove();
  }
}

export function serverViews(html: string, residue: ServerResidue, opts: ViewOptions = {}): ServerViews {
  const { root, close } = parse(html);
  try {
    dropResidueElements(root, residue);
    useSharedStyleDocument();
    setResidue(residue);
    const structure = normalizeChildren(root);
    // select/textarea `value` attributes are control state in every view but markup (the normalizer only drops input's).
    const stripValue = (nodes: DomNode[]) => {
      for (const n of nodes) {
        if (typeof n === 'string') continue;
        if (n.tag === 'select' || n.tag === 'textarea') delete n.attrs.value;
        stripValue(n.children);
      }
    };
    stripValue(structure);
    const state = controlStates(root).map(({ selection: _selection, ...rest }) => rest);
    // markup: move control attributes (and textarea text) to data-oa-* so they survive normalization
    for (const el of Array.from(root.querySelectorAll('input, select, textarea, option'))) {
      const tag = el.tagName.toLowerCase();
      const allowed = (a: string) => MARKUP_ALLOWANCES.some((m) => m.source === opts.allowSource && m.tag === tag && m.attr === a);
      for (const a of CONTROL_ATTRS[tag] ?? []) {
        if (!el.hasAttribute(a)) continue;
        const v = el.getAttribute(a)!;
        el.removeAttribute(a);
        if (!allowed(a)) el.setAttribute(MOVED + a, v);
      }
      if (tag === 'textarea' && !allowed('text')) el.setAttribute(TEXT, el.textContent ?? '');
    }
    const markup = normalizeChildren(root);
    return { structure, state, markup };
  } finally {
    setResidue(undefined);
    close();
  }
}

const show = (v: unknown) => JSON.stringify(v);

export type ViewName = 'structure' | 'state' | 'markup';
export interface ViewDiff {
  view: ViewName;
  /** Location (path-style). With the view, the key a known difference matches: "ssr <view>: <where>". */
  where: string;
  /** Full message, original (expected) vs port (got). */
  text: string;
  /** What a known difference's "path" must equal: "ssr <view>[ <field>]: <where>". */
  key: string;
  expected?: string;
  got?: string;
}

/** Path-style differences of one view, original (expected) vs port (got). */
export function diffViews(view: ViewName, original: ServerViews, port: ServerViews): ViewDiff[] {
  if (view === 'state') return diffState(original.state, port.state);
  return diffDomAll(original[view], port[view]).map((d) => ({
    view,
    where: d.where,
    text: `${d.where}: ${view === 'markup' ? 'markup ' : ''}expected ${d.expected}, got ${d.got}`,
    key: `ssr ${view}: ${d.where}`,
    expected: d.expected,
    got: d.got,
  }));
}

function diffState(a: ControlState[], b: ControlState[]): ViewDiff[] {
  if (a.length !== b.length) return [{ view: 'state', where: '(controls)', key: 'ssr state: (controls)', text: `form controls: expected ${a.length} control(s), got ${b.length}` }];
  const out: ViewDiff[] = [];
  a.forEach((x, i) => {
    const y = b[i]!;
    for (const k of ['value', 'checked', 'selected', 'disabled', 'indeterminate', 'readOnly', 'required', 'multiple', 'open'] as const) {
      if (x[k] !== y[k]) out.push({ view: 'state', where: x.path, key: `ssr state ${k}: ${x.path}`, expected: show(x[k]), got: show(y[k]), text: `${x.path}: state ${k}: expected ${show(x[k])}, got ${show(y[k])}` });
    }
  });
  return out;
}
