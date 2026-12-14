// Turns a live DOM subtree into a framework-neutral JSON tree.
// Runs inside the child process (against jsdom) and in unit tests.
import type { ControlState, DomElement, DomNode } from './types.js';

/**
 * Framework residue: markup a framework adds for its own bookkeeping. Residue
 * rules are per source and apply to the ORIGINAL side only; the port side gets
 * Octane's (comment anchors only, which are never compared). Found by running
 * each framework under jsdom (see docs/decisions.md).
 */
export interface Residue {
  /** Attribute names to drop (regex sources). */
  attrs?: string[];
  /** Class tokens to drop (regex sources). */
  classes?: string[];
  /** Drop whitespace-only text between sibling elements (template formatting). */
  interElementWhitespace?: boolean;
  /**
   * Regex sources of the ids this framework generates itself (React useId and the like).
   * Matches inside id and id-reference attributes become stable tokens by first appearance
   * (see `scanIds`), so only the id reference structure is compared, not the generated text.
   * Author-written ids never match and stay literal.
   */
  generatedIds?: string[];
}

export const NO_RESIDUE: Residue = {};

interface CompiledResidue {
  attrs: RegExp[];
  classes: RegExp[];
  interElementWhitespace: boolean;
  ids: RegExp | null;
}

function compile(r: Residue = NO_RESIDUE): CompiledResidue {
  return {
    attrs: (r.attrs ?? []).map((x) => new RegExp(x)),
    classes: (r.classes ?? []).map((x) => new RegExp(x)),
    interElementWhitespace: r.interElementWhitespace === true,
    ids: r.generatedIds?.length ? new RegExp(r.generatedIds.map((x) => `(?:${x})`).join('|'), 'g') : null,
  };
}

let active: CompiledResidue = compile();

/** Set the residue rules for subsequent normalization (the child sets this once per side). */
export function setResidue(r: Residue | undefined): void {
  active = compile(r);
  idTokens = new Map();
}

/** Attributes whose value is an id or a list of ids (or, for href, a "#id" fragment). */
const ID_ATTRS = new Set([
  'id', 'for', 'form', 'list', 'headers', 'popovertarget', 'commandfor', 'anchor', 'usemap',
  'aria-activedescendant', 'aria-controls', 'aria-describedby', 'aria-details', 'aria-errormessage', 'aria-flowto', 'aria-labelledby', 'aria-owns',
]);
const isIdAttr = (name: string, value: string) => ID_ATTRS.has(name) || ((name === 'href' || name === 'xlink:href') && value.startsWith('#'));

/** Generated id text -> token, numbered by first appearance within one observation. */
let idTokens = new Map<string, string>();
const tokenFor = (text: string): string => {
  let t = idTokens.get(text);
  if (!t) idTokens.set(text, (t = `\u2039id${idTokens.size + 1}\u203a`));
  return t;
};

/** Replace every framework-generated id inside `value` by its token. */
export function tokenizeIds(value: string): string {
  const re = active.ids;
  if (!re) return value;
  re.lastIndex = 0;
  return value.replace(re, (m) => tokenFor(m));
}

/** `url(#id)` references (clip-path, mask, filter, fill, stroke, marker-*, and the same inside a style attribute). */
const URL_REF = /url\(\s*(["']?)#([^)"'\s]+)\1\s*\)/g;

/** Replace generated ids only where they are referenced as `url(#id)`; other text of the value stays. */
export function tokenizeUrlRefs(value: string): string {
  if (!active.ids || !value.includes('url(')) return value;
  return value.replace(URL_REF, (m, q: string, id: string) => `url(${q}#${tokenizeIds(id)}${q})`);
}

/** Tokenize the generated ids of one attribute: whole value for id/idref attributes, `url(#id)` parts anywhere else. */
function tokenizeAttrIds(name: string, value: string): string {
  return isIdAttr(name, value) ? tokenizeIds(value) : tokenizeUrlRefs(value);
}

/**
 * Start a fresh numbering for one observation and number the generated ids found in
 * `roots` in document order (elements in order, attributes sorted by name), so that
 * a token means "the Nth generated id of this snapshot" on both sides.
 */
export function scanIds(roots: ArrayLike<{ querySelectorAll?: (s: string) => ArrayLike<ElementLike>; attributes?: ArrayLike<{ name: string; value: string }> }>): void {
  idTokens = new Map();
  const re = active.ids;
  if (!re) return;
  const visit = (el: ElementLike) => {
    for (const a of Array.from(el.attributes).sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))) {
      tokenizeAttrIds(a.name, a.value);
    }
  };
  for (const r of Array.from(roots)) {
    if (r.attributes) visit(r as unknown as ElementLike);
    for (const el of Array.from(r.querySelectorAll?.('*') ?? [])) visit(el);
  }
}

/** Elements laid out inline by default: whitespace between them renders as a space. */
const INLINE = new Set(
  'a abbr b bdi bdo br button cite code data dfn em i img input kbd label mark meter output progress q ruby s samp select small span strong sub sup svg textarea time u var wbr'.split(' '),
);
/** Elements whose text keeps its whitespace as written. */
const PRESERVE = new Set(['pre', 'textarea', 'listing', 'plaintext', 'script', 'style']);

/** Marks an element an adapter inserted; the normalizer replaces it by its children. */
export const UNWRAP_ATTR = 'data-octane-anything-unwrap';

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const COMMENT_NODE = 8;

interface NodeLike {
  nodeType: number;
  nodeValue: string | null;
  childNodes: ArrayLike<NodeLike>;
}
interface ElementLike extends NodeLike {
  tagName: string;
  attributes: ArrayLike<{ name: string; value: string }>;
  getAttribute(name: string): string | null;
}

export function isResidueAttr(name: string): boolean {
  return active.attrs.some((re) => re.test(name));
}

/** class="b  a a" -> "a b" */
export function canonicalClass(value: string): string {
  const tokens = value.split(/\s+/).filter((t) => t && !active.classes.some((re) => re.test(t)));
  return [...new Set(tokens)].sort().join(' ');
}

interface StyleDecl {
  cssText: string;
  length: number;
  item(i: number): string;
  getPropertyValue(p: string): string;
  getPropertyPriority(p: string): string;
}
let styleDoc: { createElement(tag: string): { style: StyleDecl } } | undefined;
/**
 * Give the normalizer a DOM so inline styles are compared as CSSOM declarations. Raw text is not
 * comparable: React writes `style.outline = 'none'` through jsdom's CSSOM, which reads back as
 * "outline: medium" (a shorthand whose longhands are all initial serializes as its first value),
 * while a static `style="outline:none"` stays as written. Parsing both through the same CSSOM and
 * listing the longhands makes them equal and keeps real differences (see canonicalStyle).
 */
export function useStyleDocument(doc: typeof styleDoc): void {
  styleDoc = doc;
}

/**
 * style="color:red; margin: 0 ;" -> "color: red; margin: 0" (sorted by property). With a style
 * document (useStyleDocument): parsed by the CSSOM and listed as sorted longhand declarations, so
 * `margin:0` equals the four margin-* longhands, `outline:none` equals `outline: medium`, and
 * `outline:none` differs from `outline:1px solid`. Declarations the CSSOM drops (unknown
 * properties) are kept as written.
 */
export function canonicalStyle(value: string): string {
  const raw = rawStyle(value);
  if (!styleDoc) return raw.join('; ');
  const parse = (css: string): string[] => {
    const st = styleDoc!.createElement('div').style;
    st.cssText = css;
    const out: string[] = [];
    for (let i = 0; i < st.length; i++) {
      const p = st.item(i);
      out.push(`${p}: ${st.getPropertyValue(p)}${st.getPropertyPriority(p) ? ' !important' : ''}`);
    }
    return out;
  };
  const decls = parse(value);
  for (const r of raw) if (parse(r).length === 0) decls.push(r);
  return decls.sort().join('; ');
}

function rawStyle(value: string): string[] {
  const decls: string[] = [];
  for (const part of splitDeclarations(value)) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const prop = part.slice(0, i).trim().toLowerCase();
    const val = part.slice(i + 1).trim().replace(/\s+/g, ' ');
    if (!prop || !val) continue;
    decls.push(`${prop}: ${val}`);
  }
  return decls.sort();
}

function splitDeclarations(s: string): string[] {
  // Split on ';' that is not inside parentheses or quotes (url(...;...) is rare but legal).
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (const ch of s) {
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ';' && depth === 0) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

export function normalizeAttr(name: string, value: string): string | null {
  if (isResidueAttr(name)) return null;
  if (active.ids) value = tokenizeAttrIds(name, value);
  if (name === 'class') {
    // An empty class list is treated as no class attribute (see docs/decisions.md).
    const c = canonicalClass(value);
    return c === '' ? null : c;
  }
  if (name === 'style') {
    const s = canonicalStyle(value);
    return s === '' ? null : s;
  }
  return value;
}

/**
 * Normalize the children of `root` (the container itself is not included).
 * Text rule: whitespace runs collapse to one space (except inside pre/textarea);
 * a whitespace-only text node is kept as " " only when both of its neighbours
 * are inline content (text or an inline element), because only then does it
 * render; at the start or end of a parent, or next to a block element, it is
 * dropped. Comments are dropped and adjacent text is merged.
 */
export function normalizeChildren(root: NodeLike, preserve = false): DomNode[] {
  type Item = { node: DomNode; inline: boolean; space?: boolean };
  const items: Item[] = [];
  const pushText = (text: string) => {
    if (text === '') return;
    const last = items[items.length - 1];
    if (last && typeof last.node === 'string') {
      last.node = last.node + text;
      last.space = !preserve && WS_ONLY.test(last.node);
      if (!preserve) last.node = (last.node as string).replace(WS_RUN, ' ');
      return;
    }
    items.push({ node: text, inline: true, space: !preserve && WS_ONLY.test(text) });
  };
  const walk = (parent: NodeLike) => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === COMMENT_NODE) continue;
      if (child.nodeType === TEXT_NODE) {
        const raw = child.nodeValue ?? '';
        pushText(preserve ? raw : raw.replace(WS_RUN, ' '));
        continue;
      }
      if (child.nodeType === ELEMENT_NODE) {
        const el = child as ElementLike;
        // Wrapper an adapter had to add (e.g. Svelte raw snippets need one root element): splice its children.
        if (el.getAttribute(UNWRAP_ATTR) !== null) {
          walk(el);
          continue;
        }
        // Styling is not compared: <style> and stylesheet links in the body are skipped on both sides.
        const tag = el.tagName.toLowerCase();
        if (tag === 'style' || (tag === 'link' && /stylesheet/i.test(el.getAttribute('rel') ?? ''))) continue;
        const n = normalizeElement(el, preserve);
        items.push({ node: n, inline: INLINE.has(n.tag) });
      }
    }
  };
  walk(root);
  const out: DomNode[] = [];
  items.forEach((it, i) => {
    if (it.space) {
      if (active.interElementWhitespace) return;
      const prev = items[i - 1];
      const next = items[i + 1];
      if (!prev || !next || !prev.inline || !next.inline) return;
      out.push(' ');
      return;
    }
    out.push(it.node);
  });
  return out;
}

/**
 * CSS white-space processing collapses only document white space (space, tab, line
 * breaks), never U+00A0 or other Unicode spaces, which `\s` would also match.
 */
const WS_RUN = /[ \t\n\r\f]+/g;
const WS_ONLY = /^[ \t\n\r\f]*$/;

/**
 * Inline `white-space` on the element: true when it preserves spaces (pre, pre-wrap,
 * pre-line, break-spaces), false when it collapses (normal, nowrap), undefined when unset.
 * Stylesheet rules are not seen (jsdom computes no reliable style for them).
 */
function inlineWhiteSpace(el: ElementLike): boolean | undefined {
  const style = el.getAttribute('style');
  if (!style) return undefined;
  const m = /(?:^|;)\s*white-space\s*:\s*([a-z-]+)/i.exec(style);
  if (!m) return undefined;
  const v = m[1]!.toLowerCase();
  if (['pre', 'pre-wrap', 'pre-line', 'break-spaces'].includes(v)) return true;
  if (['normal', 'nowrap'].includes(v)) return false;
  return undefined;
}

export function normalizeElement(el: ElementLike, inheritedPreserve = false): DomElement {
  const attrs: Record<string, string> = {};
  const names = Array.from(el.attributes)
    .map((a) => a.name)
    .sort();
  for (const name of names) {
    const v = normalizeAttr(name, el.getAttribute(name) ?? '');
    if (v !== null) attrs[name] = v;
  }
  const tag = el.tagName.toLowerCase();
  // Form controls: the live state (value/checked/selected properties) is compared
  // in `controls`. The reflected default attributes differ by framework (React and
  // Octane mirror a controlled value into the attribute, Vue/Svelte/Solid do not)
  // and are not visible to a user, so they are dropped. Button-like and hidden
  // inputs keep `value`: there it is the label or the submitted data.
  if (tag === 'input') {
    const type = (el.getAttribute('type') ?? 'text').toLowerCase();
    if (!['button', 'submit', 'reset', 'image', 'hidden'].includes(type)) delete attrs.value;
    delete attrs.checked;
  } else if (tag === 'option') delete attrs.selected;
  // <textarea> content is its value; the live value is reported in controls.
  const preserve = PRESERVE.has(tag) || (inlineWhiteSpace(el) ?? inheritedPreserve);
  const children = tag === 'textarea' ? [] : normalizeChildren(el, preserve);
  return { tag, attrs, children };
}

/** A readable CSS-like path from root to el: "div.box > ul > li:nth(2)". */
export function pathOf(el: Element, root: Element): string {
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== root) {
    parts.unshift(segment(cur));
    cur = cur.parentElement;
  }
  return parts.join(' > ') || '(root)';
}

function segment(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const rawId = el.getAttribute('id');
  const id = rawId === null ? null : tokenizeIds(rawId);
  const cls = canonicalClass(el.getAttribute('class') ?? '')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2);
  let s = tag + (id ? `#${id}` : '') + cls.map((c) => '.' + c).join('');
  const parent = el.parentElement;
  if (parent) {
    const same = Array.from(parent.children).filter((c) => c.tagName === el.tagName);
    if (same.length > 1) s += `:nth(${same.indexOf(el)})`;
  }
  return s;
}

/** Live state of every form control (and details/dialog) below root, in document order. */
export function controlStates(root: Element): ControlState[] {
  const out: ControlState[] = [];
  for (const el of Array.from(root.querySelectorAll('input, textarea, select, option, button, details, dialog'))) {
    const tag = el.tagName.toLowerCase();
    const s: ControlState = { path: pathOf(el, root) };
    const anyEl = el as HTMLInputElement & HTMLOptionElement & HTMLSelectElement & HTMLDetailsElement;
    if (tag === 'details' || tag === 'dialog') {
      s.open = anyEl.open === true || el.hasAttribute('open');
      out.push(s);
      continue;
    }
    if (tag === 'input') {
      const type = (anyEl.type || 'text').toLowerCase();
      if (type === 'checkbox' || type === 'radio') {
        s.checked = anyEl.checked;
        if (anyEl.indeterminate) s.indeterminate = true;
      } else s.value = anyEl.value;
    } else if (tag === 'textarea' || tag === 'select') s.value = anyEl.value;
    else if (tag === 'option') s.selected = anyEl.selected;
    if (tag !== 'option') s.disabled = anyEl.disabled;
    if ((tag === 'input' || tag === 'textarea') && anyEl.readOnly) s.readOnly = true;
    if ((tag === 'input' || tag === 'textarea' || tag === 'select') && anyEl.required) s.required = true;
    if (tag === 'select' && anyEl.multiple) s.multiple = true;
    if (tag === 'input' || tag === 'textarea') {
      try {
        const a = anyEl.selectionStart;
        const b = anyEl.selectionEnd;
        // A caret is only observable to a user while the control has focus.
        if (typeof a === 'number' && typeof b === 'number' && el.ownerDocument.activeElement === el) s.selection = [a, b];
      } catch {
        // input types without a selection API
      }
    }
    out.push(s);
  }
  return out;
}

/** Serialize a normalized tree for display. */
export function render(nodes: DomNode[]): string {
  return nodes.map(renderNode).join('');
}

export function renderNode(n: DomNode): string {
  if (typeof n === 'string') return escapeText(n);
  const attrs = Object.entries(n.attrs)
    .map(([k, v]) => ` ${k}="${v.replace(/"/g, '&quot;')}"`)
    .join('');
  return `<${n.tag}${attrs}>${render(n.children)}</${n.tag}>`;
}

function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
}
