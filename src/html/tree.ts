// Structural diff of two normalized DOM trees, rendered as side-by-side rows.
// Recorded DOM is untrusted: it is only ever emitted as escaped text, never as markup.
import type { DomNode } from '../types.js';
import { esc } from './page.js';

/** Identical subtrees larger than this are summarized, not listed (keeps 10k-node DOMs usable). */
export const ELIDE_IDENTICAL_OVER = 40;
/** Hard cap on rendered rows per tree pair; the rest is summarized. */
export const MAX_ROWS = 4000;

type Pair = { a?: DomNode; b?: DomNode };

export function countNodes(n: DomNode | DomNode[]): number {
  if (Array.isArray(n)) return n.reduce((s, x) => s + countNodes(x), 0);
  return typeof n === 'string' ? 1 : 1 + countNodes(n.children);
}

export function sameNode(a: DomNode, b: DomNode): boolean {
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  if (a.tag !== b.tag || a.children.length !== b.children.length) return false;
  const ka = Object.keys(a.attrs);
  if (ka.length !== Object.keys(b.attrs).length) return false;
  for (const k of ka) if (a.attrs[k] !== b.attrs[k]) return false;
  for (let i = 0; i < a.children.length; i++) if (!sameNode(a.children[i]!, b.children[i]!)) return false;
  return true;
}

export function sameList(a: DomNode[], b: DomNode[]): boolean {
  return a.length === b.length && a.every((x, i) => sameNode(x, b[i]!));
}

const sig = (n: DomNode) => (typeof n === 'string' ? '#text' : n.tag + (n.attrs.id ? '#' + n.attrs.id : ''));

/** Align two child lists: LCS on tag (and id) signatures; positional when the lists are too long. */
export function align(a: DomNode[], b: DomNode[]): Pair[] {
  const n = a.length;
  const m = b.length;
  if (n * m > 250_000) {
    const out: Pair[] = [];
    for (let i = 0; i < Math.max(n, m); i++) {
      const p: Pair = {};
      if (i < n) p.a = a[i]!;
      if (i < m) p.b = b[i]!;
      out.push(p);
    }
    return out;
  }
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i]![j] = sig(a[i]!) === sig(b[j]!) ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
    }
  }
  const out: Pair[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (sig(a[i]!) === sig(b[j]!)) out.push({ a: a[i++]!, b: b[j++]! });
    else if (L[i + 1]![j]! >= L[i]![j + 1]!) {
      // A text node replaced by a text node reads better as one changed row.
      if (typeof a[i] === 'string' && typeof b[j] === 'string') out.push({ a: a[i++]!, b: b[j++]! });
      else out.push({ a: a[i++]! });
    } else out.push({ b: b[j++]! });
  }
  while (i < n) out.push({ a: a[i++]! });
  while (j < m) out.push({ b: b[j++]! });
  return out;
}

function openTag(n: DomNode & object, other: (DomNode & object) | undefined): string {
  let s = `<span class="t">&lt;${esc(n.tag)}</span>`;
  for (const [k, v] of Object.entries(n.attrs).sort(([x], [y]) => (x < y ? -1 : 1))) {
    const changed = other !== undefined && other.attrs[k] !== v;
    const attr = ` <span class="an">${esc(k)}</span>=<span class="av">"${esc(v)}"</span>`;
    s += changed ? `<mark class="d" title="attribute differs">${attr}</mark>` : attr;
  }
  if (other) {
    const gone = Object.keys(other.attrs).filter((k) => !(k in n.attrs));
    if (gone.length) s += ` <mark class="d" title="attributes only on the other side">(no ${esc(gone.join(', '))})</mark>`;
  }
  return s + '<span class="t">&gt;</span>';
}

function text(n: string): string {
  return `<span class="tx">${esc(JSON.stringify(n))}</span>`;
}

interface Ctx {
  rows: number;
  elided: number;
}

function cell(n: DomNode | undefined, other: DomNode | undefined, cls: string, depth: number): string {
  const pad = `style="--d:${Math.min(depth, 40)}"`;
  if (n === undefined) return `<span class="c gap" ${pad} aria-label="absent on this side">&nbsp;</span>`;
  const body = typeof n === 'string' ? text(n) : openTag(n, other !== undefined && typeof other !== 'string' && other.tag === n.tag ? other : undefined);
  return `<span class="c ${cls}" ${pad}>${body}</span>`;
}

function rowsFor(p: Pair, depth: number, ctx: Ctx): string {
  if (ctx.rows >= MAX_ROWS) {
    ctx.elided += countNodes([p.a, p.b].filter((x): x is DomNode => x !== undefined));
    return '';
  }
  ctx.rows++;
  const { a, b } = p;
  if (a !== undefined && b !== undefined && sameNode(a, b)) {
    const size = countNodes(a);
    const line = `<div class="row same">${cell(a, b, 'eq', depth)}${cell(b, a, 'eq', depth)}</div>`;
    if (typeof a === 'string' || !a.children.length) return line;
    if (size > ELIDE_IDENTICAL_OVER) {
      return `<div class="row same">${cell(a, b, 'eq', depth)}${cell(b, a, 'eq', depth)}</div><div class="row same note"><span class="c" style="--d:${Math.min(depth + 1, 40)}">… ${size - 1} identical node(s) inside, not listed</span><span class="c" style="--d:${Math.min(depth + 1, 40)}">… identical</span></div>`;
    }
    const kids = a.children.map((c) => rowsFor({ a: c, b: c }, depth + 1, ctx)).join('');
    return `<details class="sub"><summary class="row same">${cell(a, b, 'eq', depth)}${cell(b, a, 'eq', depth)}</summary>${kids}</details>`;
  }
  const kind = a === undefined ? 'only-port' : b === undefined ? 'only-orig' : 'changed';
  const lc = a === undefined ? 'gap' : b === undefined ? 'del' : 'chg';
  const rc = b === undefined ? 'gap' : a === undefined ? 'add' : 'chg';
  const sameTag = a !== undefined && b !== undefined && typeof a !== 'string' && typeof b !== 'string' && a.tag === b.tag;
  const label = kind === 'only-port' ? 'only in the port' : kind === 'only-orig' ? 'only in the original' : 'differs';
  const head = `<div class="row diff ${kind}" title="${label}">${cell(a, b, lc, depth)}${cell(b, a, rc, depth)}<span class="sr">${label}</span></div>`;
  if (sameTag) {
    const ea = a as DomNode & object;
    const eb = b as DomNode & object;
    const kids = align(ea.children, eb.children).map((q) => rowsFor(q, depth + 1, ctx)).join('');
    return `<details class="sub" open><summary class="row diff ${kind}" title="${label}">${cell(a, b, lc, depth)}${cell(b, a, rc, depth)}<span class="sr">${label}</span></summary>${kids}</details>`;
  }
  // Different node kinds: show each side's subtree on its own side.
  let out = head;
  for (const side of ['a', 'b'] as const) {
    const n = p[side];
    if (n === undefined || typeof n === 'string') continue;
    for (const c of n.children) out += rowsFor(side === 'a' ? { a: c } : { b: c }, depth + 1, ctx);
  }
  return out;
}

/** Side-by-side rows for two node lists; `null` side means "not available". */
export function renderTreePair(a: DomNode[] | null, b: DomNode[] | null): { html: string; identical: boolean } {
  const ctx: Ctx = { rows: 0, elided: 0 };
  const identical = a !== null && b !== null && sameList(a, b);
  const pairs = align(a ?? [], b ?? []);
  let html = pairs.map((p) => rowsFor(p, 0, ctx)).join('');
  if (!pairs.length) html = '<div class="row same note"><span class="c">(renders nothing)</span><span class="c">(renders nothing)</span></div>';
  if (ctx.elided) html += `<div class="row note"><span class="c">… ${ctx.elided} more node(s) not shown (row limit ${MAX_ROWS})</span><span class="c"></span></div>`;
  return { html, identical };
}
