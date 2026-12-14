// Fresh inputs through both sides: seeded random step sequences over the
// interactive elements found in the original's DOM, and type-preserving
// perturbations of recorded props.
import type { Difference, DomNode, KnownDiff, Probe, Scenario, ScenarioResult, Step, Target } from './types.js';
import fs from 'node:fs';
import ts from 'typescript';
import { diffScenario, diffScenarioDetailed, type DivergenceName } from './diff.js';
import { acceptsRestProps } from './props.js';
import { runSide } from './runner/run.js';
import { originalPath, type Unit } from './unit.js';
import type { BundleResult } from './bundle.js';

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;

const BASE_WORDS = ['a', 'ab', 'Z', ' x ', '0', '42', '-1', 'hello world', '  ', 'ÄÖü', 'a@b.c', 'x'.repeat(20)];

/** Text tokens seen in recorded DOM, so typed text can hit real matches. */
export function harvestWords(results: ScenarioResult[]): string[] {
  const words = new Set<string>();
  const walk = (nodes: DomNode[]) => {
    for (const n of nodes) {
      if (typeof n === 'string') {
        for (const w of n.split(/[^\p{L}\p{N}]+/u)) if (w.length >= 2 && w.length <= 12) words.add(w);
      } else walk(n.children);
    }
  };
  for (const r of results) for (const o of r.observations.slice(0, 3)) walk(o.dom);
  return [...words].slice(0, 40);
}

/** Type-preserving mutation of a JSON-ish value. Spy markers and id/key fields are left alone. */
export function perturb(value: unknown, r: () => number, key = '', depth = 0): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value) && '$spy' in (value as object)) {
    // A spy's return value is input to the component too: vary it.
    const o = value as Record<string, unknown>;
    return 'returns' in o ? { ...o, returns: perturb(o.returns, r, 'returns', depth + 1) } : value;
  }
  // Item ids inside lists stay (they are keys; changing one makes duplicates). A
  // top-level id prop is an ordinary input.
  if ((key === 'id' || key === 'key') && depth > 1) return value;
  if (typeof value === 'number') {
    const int = Number.isInteger(value);
    const all = int ? [value + 1, value - 1, 0, value * 2, -value, value + 7, value + 2] : [value + 0.5, value / 2, 0, -value];
    // Only values that differ (0 * 2 and -0 change nothing).
    const options = all.filter((x) => JSON.stringify(x) !== JSON.stringify(value) && !Object.is(x, -0));
    return options.length ? pick(r, options) : value + 1;
  }
  if (typeof value === 'string') return pick(r, ['', value + 'x', value.toUpperCase(), value.slice(1), value.split('').reverse().join(''), ' ' + value + ' ']);
  if (typeof value === 'boolean') return !value;
  if (Array.isArray(value)) {
    if (!value.length) return value;
    const choice = r();
    if (choice < 0.3) {
      const i = Math.floor(r() * value.length);
      return value.filter((_, j) => j !== i);
    }
    if (choice < 0.5) return [...value].reverse();
    const i = Math.floor(r() * value.length);
    return value.map((x, j) => (j === i ? perturb(x, r, '', depth + 1) : x));
  }
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    const isSpy = (v: unknown) => !!v && typeof v === 'object' && '$spy' in (v as object);
    const keys = Object.keys(o).filter((k) => (!isSpy(o[k]) || 'returns' in (o[k] as object)) && (depth === 0 ? k !== 'key' : k !== 'id' && k !== 'key'));
    if (!keys.length) return value;
    const k = pick(r, keys);
    const out = { ...o, [k]: perturb(o[k], r, k, depth + 1) };
    // Top-level props: often change a second one too, so interacting props meet.
    if (depth === 0 && keys.length > 1 && r() < 0.5) {
      const k2 = pick(r, keys.filter((x) => x !== k));
      out[k2] = perturb(o[k2], r, k2, depth + 1);
    }
    return out;
  }
  return value;
}

/** True when `perturb` can change this value (a spy without `returns`, an empty list or object cannot be). */
export function valuePerturbable(value: unknown, depth = 0): boolean {
  if (value && typeof value === 'object' && !Array.isArray(value) && '$spy' in (value as object)) {
    const o = value as Record<string, unknown>;
    return 'returns' in o && valuePerturbable(o.returns, depth + 1);
  }
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return Object.entries(value).some(([k, v]) => (depth === 0 ? k !== 'key' : k !== 'id' && k !== 'key') && valuePerturbable(v, depth + 1));
  return typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean';
}

/** True when a perturbed case from this scenario can differ from it: data props, spy returns, rerender props or (fake clock) advance steps. */
export function scenarioPerturbable(sc: Scenario, fake = false): boolean {
  return valuePerturbable(sc.props) || sc.steps.some((st) => (st.do === 'rerender' && valuePerturbable(st.props)) || (fake && st.do === 'advance'));
}


// ---------------------------------------------------------------- boundaries

/** Numeric literals in a component's source (`7` in `max === 7`), for boundary cases. Reads the text, so strings and comments count too. */
export function numericLiterals(source: string): number[] {
  const out = new Set<number>();
  for (const m of source.matchAll(/(?<![\w$.])(\d+(?:\.\d+)?)(?![\w$])/g)) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n <= 100_000) out.add(n);
  }
  return [...out].slice(0, 40);
}

/**
 * Constants a regex over the source cannot see: `const MAX = 60 * 2` (120), `const A = MAX + 1`, `'ad' + 'min'`, and
 * arithmetic written inline (`n <= 60 * 2`). Folded from the TypeScript AST (literals, parentheses, unary - and +,
 * binary + - * / % **, template strings without substitutions, references to earlier folded `const`s); nothing is
 * evaluated as code. Numbers are the folded values (a plain literal is left to `numericLiterals`), strings the folded text.
 */
export function foldedConstants(source: string): { numbers: number[]; strings: string[] } {
  const text = /<script[\s>]/.test(source) ? [...source.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]!).join('\n') : source;
  let sf: ts.SourceFile;
  try {
    sf = ts.createSourceFile('original.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  } catch {
    return { numbers: [], strings: [] };
  }
  const env = new Map<string, number | string>();
  const fold = (e: ts.Node | undefined): number | string | undefined => {
    if (!e) return undefined;
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e)) return fold(e.expression);
    if (ts.isNumericLiteral(e)) return Number(e.text.replace(/_/g, ''));
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
    if (ts.isIdentifier(e)) return env.get(e.text);
    if (ts.isPrefixUnaryExpression(e)) {
      const v = fold(e.operand);
      if (typeof v !== 'number') return undefined;
      return e.operator === ts.SyntaxKind.MinusToken ? -v : e.operator === ts.SyntaxKind.PlusToken ? v : undefined;
    }
    if (ts.isTemplateExpression(e)) {
      let out = e.head.text;
      for (const sp of e.templateSpans) {
        const v = fold(sp.expression);
        if (v === undefined) return undefined;
        out += String(v) + sp.literal.text;
      }
      return out;
    }
    if (ts.isBinaryExpression(e)) {
      const a = fold(e.left);
      const b = fold(e.right);
      if (a === undefined || b === undefined) return undefined;
      const k = e.operatorToken.kind;
      if (k === ts.SyntaxKind.PlusToken) return typeof a === 'number' && typeof b === 'number' ? a + b : String(a) + String(b);
      if (typeof a !== 'number' || typeof b !== 'number') return undefined;
      if (k === ts.SyntaxKind.MinusToken) return a - b;
      if (k === ts.SyntaxKind.AsteriskToken) return a * b;
      if (k === ts.SyntaxKind.SlashToken) return b === 0 ? undefined : a / b;
      if (k === ts.SyntaxKind.PercentToken) return b === 0 ? undefined : a % b;
      if (k === ts.SyntaxKind.AsteriskAsteriskToken) return a ** b;
    }
    return undefined;
  };
  const numbers = new Set<number>();
  const strings = new Set<string>();
  const note = (v: number | string | undefined, plain: boolean) => {
    if (typeof v === 'number' && Number.isFinite(v) && !plain && v >= 0 && v <= 100_000) numbers.add(Math.round(v * 1000) / 1000);
    else if (typeof v === 'string' && v.length > 0 && v.length <= 40 && !plain) strings.add(v);
  };
  const visit = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isVariableDeclarationList(n.parent) && (n.parent.flags & ts.NodeFlags.Const) !== 0)) {
      const v = fold(n.initializer);
      if (v !== undefined) {
        env.set(n.name.text, v);
        note(v, ts.isNumericLiteral(n.initializer) || ts.isStringLiteral(n.initializer));
        return;
      }
    }
    if ((ts.isBinaryExpression(n) || ts.isPrefixUnaryExpression(n) || ts.isTemplateExpression(n)) && !(ts.isBinaryExpression(n) && [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.LessThanToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanEqualsToken].includes(n.operatorToken.kind))) {
      const v = fold(n);
      if (v !== undefined && !ts.isPrefixUnaryExpression(n)) {
        note(v, false);
        return;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { numbers: [...numbers].slice(0, 40), strings: [...strings].slice(0, 20) };
}

export interface BoundaryEntry {
  /** The recorded scenario whose props the case starts from. */
  from: Scenario;
  /** Numeric props set on top of them. */
  patch: Record<string, number>;
  /** 0: two props equal or one apart; 1: a prop at a literal/seen value (+-1); 2: a prop two off, or anywhere in a small range. */
  tier: 0 | 1 | 2;
}

/**
 * Boundary values for numeric props: every numeric prop equal to (and one above and below) every value
 * another numeric prop takes, and equal to (and one off) every numeric literal of the original and
 * every number seen in recorded props, rerender props and advance steps; plus a sweep of the small
 * range those values span. Deterministic given `r`; draws nothing when there is no numeric prop.
 */
export function boundaryEntries(r: () => number, base: Scenario[], literals: readonly number[]): BoundaryEntry[] {
  const pool = new Map<string, Set<number>>();
  const addPool = (props: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(props)) if (typeof v === 'number' && Number.isFinite(v)) (pool.get(k) ?? pool.set(k, new Set()).get(k)!).add(v);
  };
  const seen = new Set<number>(literals);
  for (const sc of base) {
    addPool(sc.props);
    for (const st of sc.steps) {
      if (st.do === 'rerender') addPool(st.props);
      else if (st.do === 'advance') seen.add(st.ms);
    }
  }
  if (!pool.size) return [];
  for (const vs of pool.values()) for (const v of vs) seen.add(v);
  const names = [...pool.keys()].sort();
  const values = [...seen].filter((v) => Number.isInteger(v)).sort((a, b) => a - b);
  const range: number[] = [];
  if (values.length) {
    const lo = Math.max(-3, values[0]! - 2);
    const hi = Math.min(values[values.length - 1]! + 2, lo + 14);
    for (let v = lo; v <= hi; v++) range.push(v);
  }
  const tiers: Map<string, BoundaryEntry>[] = [new Map(), new Map(), new Map()];
  const add = (sc: Scenario, patch: Record<string, number>, tier: 0 | 1 | 2) => {
    if (Object.entries(patch).every(([k, v]) => sc.props[k] === v)) return;
    for (const v of Object.values(patch)) if (!Number.isFinite(v)) return;
    tiers[tier]!.set(`${sc.name}|${JSON.stringify(patch)}`, { from: sc, patch, tier });
  };
  const withProps = base.filter((sc) => Object.keys(sc.props).length || pool.size);
  for (const sc of withProps) {
    for (const p of names) {
      for (const q of names) {
        if (q === p) continue;
        for (const qv of pool.get(q)!) for (const d of [0, -1, 1]) add(sc, { [p]: qv + d, [q]: qv }, 0);
      }
      for (const v of values) for (const d of [0, -1, 1]) add(sc, { [p]: v + d }, 1);
      for (const v of range) add(sc, { [p]: v }, 2);
      for (const v of values) for (const d of [-2, 2]) add(sc, { [p]: v + d }, 2);
    }
  }
  const lists = tiers.map((t) => {
    const l = [...t.values()];
    for (let i = l.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [l[i], l[j]] = [l[j]!, l[i]!];
    }
    return l;
  });
  const out: BoundaryEntry[] = [];
  const seenKeys = new Set<string>();
  for (let i = 0; lists.some((l) => i < l.length); i++) {
    for (const l of lists) {
      const e = l[i];
      if (!e) continue;
      const k = `${e.from.name}|${JSON.stringify(e.patch)}`;
      if (!seenKeys.has(k)) (seenKeys.add(k), out.push(e));
    }
  }
  return out;
}

/** Props a component that forwards unknown props to an element should pass through. */
export function passThroughProps(r: () => number): Record<string, unknown> {
  const all: [string, unknown][] = [
    ['onClick', { $spy: 'onClick' }],
    ['disabled', true],
    ['aria-label', 'Passed label'],
    ['data-x', 'x1'],
    ['title', 'Passed title'],
    ['id', 'passed-id'],
    ['className', 'passed-class'],
  ];
  const n = 1 + Math.floor(r() * 3);
  const out: Record<string, unknown> = {};
  for (let i = 0; i < n; i++) {
    const [k, v] = pick(r, all);
    out[k] = v;
  }
  return out;
}

/** Drive state across numeric thresholds: click one element many times, then others (twice as long), so a counter passes values near the boundary props. */
function saturate(r: () => number, props: Record<string, unknown>, probe: Probe): Step[] {
  const els = probe.elements.filter((e) => e.kind === 'button' || e.kind === 'other');
  if (!els.length) return [];
  const nums = Object.values(props).filter((v): v is number => typeof v === 'number' && Number.isFinite(v)).map((v) => Math.abs(Math.round(v)));
  const k = Math.min(Math.max(3, (nums.length ? Math.max(...nums) : 3) + 2), 12);
  const order = [...els].sort(() => r() - 0.5).slice(0, 3);
  const steps: Step[] = [];
  order.forEach((el, i) => {
    const t: Target = el.css ? { ...el.target, fallback: { css: el.css } } : el.target;
    for (let j = 0; j < (i === 0 ? k : 2 * k); j++) steps.push({ do: 'click', target: t });
  });
  return steps;
}

// ---------------------------------------------------------------- typed values

/** Most typed-value cases added on top of the fresh budget. */
export const MAX_TYPED_CASES = 240;

/** Edge strings for text typed into an input, relative to the text a recorded scenario typed there: empty, spaces only, leading and trailing space, very long. */
export function typedEdgeValues(orig: string): string[] {
  const long = 'x'.repeat(200);
  const out = ['', '   ', ' ' + (orig || 'x'), (orig || 'x') + ' ', long];
  return out.filter((v) => v !== orig);
}

/** Upper, lower and Title Case variants of a text that differ from it. Empty when the text has no letters. */
export function caseVariants(orig: string): string[] {
  if (!/\p{L}/u.test(orig)) return [];
  const title = orig.toLowerCase().replace(/(^|[^\p{L}\p{N}])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase());
  return [...new Set([orig.toLowerCase(), orig.toUpperCase(), title])].filter((v) => v !== orig);
}

/**
 * Deterministic string variants of a recorded text: long (11, 41, 81 and 201 characters built from it), Unicode (a composed
 * and a decomposed é, ß, Turkish İ and ı, an emoji joined with ZWJ, Hebrew and Arabic right-to-left text, the text with a
 * decomposed é appended) and mixed case (alternating, upper, lower, Title).
 */
export function stringVariants(orig: string): string[] {
  const seed = orig.trim() ? orig : 'x';
  const long = [11, 41, 81, 201].map((n) => seed.repeat(Math.ceil(n / [...seed].length)).slice(0, n));
  const unicode = ['\u00e9', 'e\u0301', orig + 'e\u0301', orig + '\u00e9', '\u00df', '\u0130', '\u0131', '\u{1F469}\u200D\u{1F469}\u200D\u{1F467}', '\u05e9\u05dc\u05d5\u05dd', '\u0645\u0631\u062d\u0628\u0627'];
  const alt = [...orig].map((c, i) => (i % 2 ? c.toLowerCase() : c.toUpperCase())).join('');
  const mixed = [alt, ...caseVariants(orig)];
  return [...new Set([...long, ...unicode, ...mixed])].filter((v) => v !== orig);
}

/** Characters a validator might wrongly allow or refuse: signs, separators, exponent letters, space, a letter, a non-ASCII letter, an emoji. */
export const PUNCTUATION = ['+', '-', '.', ',', 'e', 'E', ' ', 'a', 'é', '😀'] as const;

/**
 * Typed-value cases, deterministic (no random draw). Each recorded scenario that types text into an element is
 * replayed with that one text replaced by an edge string (empty, only spaces, leading / trailing space, 200
 * characters) and by every numeric literal of the original, one below, equal, one above (`a > 120` against
 * `a >= 120` needs "120" typed into the field). Text inputs no recorded scenario types into get the edge
 * strings, then one click on every button. Edge strings of every site come first, then literals, so a small
 * cap keeps the most basic ones.
 */
export function typedSweep(base: Scenario[], probe: Probe, literals: readonly number[], max = MAX_TYPED_CASES): { sc: Scenario; label: string }[] {
  interface Site { sc: Scenario; at: number; text: string; key: string }
  const sites: Site[] = [];
  const typedKeys = new Set<string>();
  for (const sc of base) {
    sc.steps.forEach((st, at) => {
      if (st.do === 'type' || st.do === 'paste') {
        const key = JSON.stringify(st.target);
        typedKeys.add(key);
        sites.push({ sc, at, text: st.text, key });
      }
    });
  }
  // One site per (target, text): the same input typed identically in many scenarios adds nothing.
  const seenSite = new Set<string>();
  const uniq = sites.filter((x) => {
    const k = `${x.sc.name}|${x.at}`;
    if (seenSite.has(k)) return false;
    seenSite.add(k);
    return true;
  });
  const nums = [...new Set(literals.flatMap((n) => [n, n - 1, n + 1]).filter((n) => n >= 0))];
  const litStrings = (orig: string) => nums.map(String).filter((v) => v !== orig);
  const out: { sc: Scenario; label: string }[] = [];
  const seen = new Set<string>();
  const add = (sc: Scenario, label: string) => {
    const k = JSON.stringify([sc.props, sc.steps]);
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ sc, label });
  };
  const replace = (x: Site, v: string): Scenario => ({
    name: `${x.sc.name}`,
    props: x.sc.props,
    steps: x.sc.steps.map((st, i) => (i === x.at && (st.do === 'type' || st.do === 'paste') ? { ...st, text: v } : st)),
  });
  const lbl = (v: string) => JSON.stringify(v.length > 12 ? v.slice(0, 6) + '...' : v);
  /** The type/paste step at the site, then the step that commits it (a click, submit or Enter), repeated with another text. */
  const twice = (x: Site, v: string): Scenario => {
    const st = x.sc.steps[x.at]!;
    const next = x.sc.steps[x.at + 1];
    const commit = next && (next.do === 'click' || next.do === 'submit' || (next.do === 'keydown' && next.key === 'Enter')) ? [next] : [];
    const again: Step[] = [{ ...(st as Extract<Step, { do: 'type' | 'paste' }>), text: v }, ...commit];
    return { name: x.sc.name, props: x.sc.props, steps: [...x.sc.steps.slice(0, x.at + 1 + commit.length), ...again, ...x.sc.steps.slice(x.at + 1 + commit.length)] };
  };
  // Tier 0: edge strings at every site. Then case variants (and the text typed twice with another case in one sequence), punctuation/sign/letter/Unicode characters added to the text. Tier 1: each literal itself. Tier 2: literals one off.
  for (const x of uniq) for (const v of typedEdgeValues(x.text)) add(replace(x, v), `typed ${lbl(v)} for ${x.key}`);
  for (const x of uniq) for (const v of caseVariants(x.text)) add(replace(x, v), `typed ${lbl(v)} (case) for ${x.key}`);
  for (const x of uniq) for (const v of caseVariants(x.text)) add(twice(x, v), `typed ${lbl(x.text)} then ${lbl(v)} for ${x.key}`);
  for (const x of uniq) for (const v of stringVariants(x.text)) add(replace(x, v), `typed ${lbl(v)} (long/unicode/case) for ${x.key}`);
  for (const x of uniq) for (const c of PUNCTUATION) for (const v of [x.text + c, c + x.text]) if (v !== x.text) add(replace(x, v), `typed ${lbl(v)} (punctuation) for ${x.key}`);
  for (const x of uniq) for (const v of litStrings(x.text).filter((v) => literals.includes(Number(v)))) add(replace(x, v), `typed ${v} for ${x.key}`);
  for (const x of uniq) for (const v of litStrings(x.text).filter((v) => !literals.includes(Number(v)))) add(replace(x, v), `typed ${v} for ${x.key}`);
  // Text inputs no recorded scenario types into: type, then click each button once.
  const buttons = probe.elements.filter((e) => e.kind === 'button' || e.kind === 'form');
  for (const el of probe.elements) {
    if (el.kind !== 'text' || typedKeys.has(JSON.stringify(el.target))) continue;
    const t: Target = el.css ? { ...el.target, fallback: { css: el.css } } : el.target;
    const click = buttons.map((b): Step => (b.kind === 'form' ? { do: 'submit', target: b.target } : { do: 'click', target: b.target }));
    for (const v of [...typedEdgeValues('x'), ...nums.map(String)]) {
      const props = base.length ? base[0]!.props : {};
      add({ name: 'typed', props, steps: [{ do: 'type', target: t, text: v }, ...click] }, `typed ${JSON.stringify(v.length > 12 ? v.slice(0, 6) + '...' : v)} for ${JSON.stringify(el.target)}`);
    }
  }
  return out.slice(0, max);
}

// ---------------------------------------------------------------- string props and children

/** Most string-prop / children cases added on top of the fresh budget. */
export const MAX_STRING_CASES = 80;

/**
 * Each recorded scenario with string props is replayed with that one prop replaced by long, Unicode and mixed-case
 * variants of its value; when the original reads `children`, the scenario is replayed with long, Unicode and mixed-case
 * `children` text. Deterministic, no random draw.
 */
export function stringSweep(base: Scenario[], kids: boolean, max = MAX_STRING_CASES): Scenario[] {
  const out: Scenario[] = [];
  const seen = new Set<string>();
  const add = (sc: Scenario, props: Record<string, unknown>) => {
    const c: Scenario = { name: sc.name, props, steps: sc.steps };
    const k = JSON.stringify([c.props, c.steps]);
    if (!seen.has(k)) (seen.add(k), out.push(c));
  };
  const per: { sc: Scenario; key: string; value: string }[] = [];
  const done = new Set<string>();
  for (const sc of base) {
    for (const [key, value] of Object.entries(sc.props)) {
      if (typeof value !== 'string' || done.has(`${key}|${value}`)) continue;
      done.add(`${key}|${value}`);
      per.push({ sc, key, value });
    }
  }
  const variantsOf = (v: string) => stringVariants(v);
  const maxVariants = Math.max(0, ...per.map((x) => variantsOf(x.value).length), kids ? stringVariants('kid').length : 0);
  // Round-robin over props so a small cap keeps a few variants of every prop.
  for (let i = 0; i < maxVariants; i++) {
    for (const x of per) {
      const v = variantsOf(x.value)[i];
      if (v !== undefined) add(x.sc, { ...x.sc.props, [x.key]: v });
    }
    if (kids) {
      const v = stringVariants('kid')[i];
      if (v !== undefined) for (const sc of base.slice(0, 2)) add(sc, { ...sc.props, children: v });
    }
  }
  return out.slice(0, max);
}

// ---------------------------------------------------------------- hover and leave

/**
 * Deterministic hover sequences: for every element a recorded scenario hovered, the scenario up to that hover
 * followed by (a) the element being left (`unhover`) and (b) the pointer moving to another element, so a port
 * that never resets on mouseleave shows in the observation after the leave.
 */
export function hoverSweep(base: Scenario[], probe: Probe, max = 24): Scenario[] {
  const out: Scenario[] = [];
  const seen = new Set<string>();
  const add = (sc: Scenario) => {
    const k = JSON.stringify([sc.props, sc.steps]);
    if (!seen.has(k)) (seen.add(k), out.push(sc));
  };
  for (const sc of base) {
    sc.steps.forEach((st, i) => {
      if (st.do !== 'hover') return;
      const head = sc.steps.slice(0, i + 1);
      add({ name: sc.name, props: sc.props, steps: [...head, { do: 'unhover', target: st.target }] });
      const here = JSON.stringify(st.target);
      const others = probe.elements.filter((e) => JSON.stringify(e.target) !== here && e.kind !== 'form' && e.kind !== 'file');
      for (const o of others.slice(0, 2)) add({ name: sc.name, props: sc.props, steps: [...head, { do: 'hover', target: o.css ? { ...o.target, fallback: { css: o.css } } : o.target }] });
    });
  }
  return out.slice(0, max);
}

// ---------------------------------------------------------------- list sequences

const LIST_WORDS = ['qa1', 'qb2', 'qc3'];

/** A recorded "add" gesture: text typed into a field followed by one click, submit or Enter, with non-blank text. */
export function findAddPattern(base: Scenario[]): { props: Record<string, unknown>; field: Target; commit: Step } | null {
  for (const sc of base) {
    for (let i = 0; i + 1 < sc.steps.length; i++) {
      const a = sc.steps[i]!;
      const b = sc.steps[i + 1]!;
      if (a.do !== 'type' || !a.text.trim()) continue;
      if (b.do === 'click' || b.do === 'submit' || (b.do === 'keydown' && b.key === 'Enter')) return { props: sc.props, field: a.target, commit: b };
    }
  }
  return null;
}

/**
 * Cases that add three items with new texts, then act on the first and the last one added (toggle, remove, ...):
 * a port that hands out an id twice (a counter that never advances) acts on both. Needs the elements of the added
 * items, found by running the adding steps once on the original.
 */
export async function listSequences(u: Unit, base: Scenario[], bundle: BundleResult): Promise<Scenario[]> {
  const pat = findAddPattern(base);
  if (!pat) return [];
  const adds: Step[] = LIST_WORDS.flatMap((w): Step[] => [{ do: 'type', target: pat.field, text: w }, pat.commit]);
  let elements: Probe['elements'] = [];
  try {
    const r = await runSide(u, 'original', [{ name: 'list-probe', props: pat.props, steps: adds }], { probe: true, bundle });
    elements = r.probe?.elements ?? [];
  } catch {
    return [];
  }
  const mine = (w: string) =>
    elements.filter((e) => (e.kind === 'checkbox' || e.kind === 'button' || e.kind === 'other' || e.kind === 'radio') && Object.values(e.target).some((v) => typeof v === 'string' && v.includes(w)));
  const tgt = (e: Probe['elements'][number]): Target => (e.css ? { ...e.target, fallback: { css: e.css } } : e.target);
  const act = (e: Probe['elements'][number]): Step => ({ do: 'click', target: tgt(e) });
  const first = mine(LIST_WORDS[0]!);
  const mid = mine(LIST_WORDS[1]!);
  const last = mine(LIST_WORDS[2]!);
  const out: Scenario[] = [];
  const push = (tail: Step[]) => out.push({ name: 'list', props: pat.props, steps: [...adds, ...tail] });
  for (const e of [...first, ...mid, ...last]) push([act(e)]);
  for (const f of first) for (const l of last) {
    push([act(f), act(l)]);
    push([act(l), act(f)]);
  }
  return out.slice(0, 24);
}

/** Scenarios whose list prop (an array of objects) gets a copy of its first item under a new id, so two rows carry the same text. */
export function duplicateItemProps(props: Record<string, unknown>): { props: Record<string, unknown>; key: string; text: string } | null {
  for (const [key, v] of Object.entries(props)) {
    if (!Array.isArray(v) || v.length === 0 || !v.every((x) => x && typeof x === 'object' && !Array.isArray(x))) continue;
    const first = v[0] as Record<string, unknown>;
    const field = Object.keys(first).find((k) => typeof first[k] === 'string' && k !== 'id' && k !== 'key' && (first[k] as string).trim());
    if (!field) continue;
    const copy: Record<string, unknown> = { ...first };
    for (const idKey of ['id', 'key']) {
      if (!(idKey in copy)) continue;
      const ids = v.map((x) => (x as Record<string, unknown>)[idKey]);
      copy[idKey] = ids.every((x) => typeof x === 'number') ? Math.max(...(ids as number[])) + 1 : `${String(first[idKey])}-dup`;
    }
    return { props: { ...props, [key]: [v[0], copy, ...v.slice(1)] }, key, text: first[field] as string };
  }
  return null;
}

/**
 * Cases with duplicate text: (1) a recorded list prop gets a copy of its first item (new id, same text) and the
 * buttons/checkboxes of the two rows with that text are acted on singly, in pairs and in both orders (a row
 * keyed by its text instead of its id acts on both); (2) the recorded "add" gesture is run with the same text twice.
 */
export async function dupSequences(u: Unit, base: Scenario[], bundle: BundleResult): Promise<Scenario[]> {
  const out: Scenario[] = [];
  const act = (e: Probe['elements'][number], nth: number): Step => ({ do: 'click', target: { ...e.target, nth } });
  const seenProps = new Set<string>();
  for (const sc of base.slice(0, 6)) {
    const dup = duplicateItemProps(sc.props);
    if (!dup) continue;
    const k = JSON.stringify(dup.props);
    if (seenProps.has(k)) continue;
    seenProps.add(k);
    let elements: Probe['elements'] = [];
    try {
      const r = await runSide(u, 'original', [{ name: 'dup-probe', props: dup.props, steps: [] }], { probe: true, bundle });
      const res = r.results[0];
      if (res?.fatal || res?.observations.some((o) => o.errors.length > 0)) continue;
      elements = r.probe?.elements ?? [];
    } catch {
      continue;
    }
    const mine = elements.filter((e) => ['checkbox', 'button', 'other', 'radio'].includes(e.kind) && Object.values(e.target).some((v) => typeof v === 'string' && v.includes(dup.text)));
    const push = (steps: Step[]) => out.push({ name: 'dup', props: dup.props, steps });
    for (const e of mine) {
      push([act(e, 0)]);
      push([act(e, 1)]);
    }
    for (const a of mine) for (const b of mine) {
      if (a === b) continue;
      push([act(a, 0), act(b, 1)]);
      push([act(a, 1), act(b, 0)]);
    }
  }
  const pat = findAddPattern(base);
  if (pat) {
    const adds: Step[] = ['qd1', 'qd1', 'qe2'].flatMap((w): Step[] => [{ do: 'type', target: pat.field, text: w }, pat.commit]);
    try {
      const r = await runSide(u, 'original', [{ name: 'dup-add-probe', props: pat.props, steps: adds }], { probe: true, bundle });
      // The original itself rejects duplicate text (e.g. a Svelte keyed each block throws in dev): duplicate
      // entries are not valid input for this component, so they say nothing about the port.
      const res = r.results[0];
      if (res?.fatal || res?.observations.some((o) => o.errors.length > 0)) return out.slice(0, 40);
      // Duplicate keys are undefined behavior in keyed lists (Svelte 4 silently drops the second row): only
      // keep these cases when the original really shows both rows.
      const last = res?.observations[res.observations.length - 1];
      if (!last || (JSON.stringify(last.dom).match(/qd1/g) ?? []).length < 2) return out.slice(0, 40);
      const mine = (r.probe?.elements ?? []).filter((e) => ['checkbox', 'button', 'other', 'radio'].includes(e.kind) && Object.values(e.target).some((v) => typeof v === 'string' && v.includes('qd1')));
      out.push({ name: 'dup-add', props: pat.props, steps: adds });
      for (const e of mine) for (const n of [0, 1]) out.push({ name: 'dup-add', props: pat.props, steps: [...adds, act(e, n)] });
    } catch {
      /* no probe */
    }
  }
  return out.slice(0, 40);
}

/** How a fresh or perturbed case is shaped beyond random props: a boundary entry and/or pass-through props. */
export interface CaseShape {
  boundary?: BoundaryEntry;
  passThrough?: boolean;
  /** Text passed as the `children` prop (the original reads `children`). */
  children?: string;
}

/** Sources whose components receive `children` as a prop; the original reading it means a port that ignores it must be caught. */
const CHILDREN_KINDS = new Set(['react', 'preact', 'solid', 'solid2']);
const CHILD_TEXTS = ['kid', 'Hello child', 'x y z', 'Ünï 7'];

/** True when the component's source reads `children`. */
export function readsChildren(source: string, kind: string): boolean {
  return CHILDREN_KINDS.has(kind) && /\bchildren\b/.test(source);
}

/** Times advance steps move the fake clock by: around common debounce/interval delays, just under and over. */
const ADVANCES = [1, 50, 99, 100, 101, 250, 299, 300, 301, 500, 1000, 1001, 2500, 5000] as const;

const KEYS = ['Enter', 'Escape', 'Tab', ' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Backspace', 'Delete'];

/**
 * Step count: most cases are short, about one in five is long (15 to 30 steps),
 * so state that only goes wrong after many interactions is reached.
 */
export function stepCount(r: () => number): number {
  if (r() < 0.2) return 15 + Math.floor(r() * 16);
  return 1 + Math.floor(r() * 8);
}

export function freshScenario(r: () => number, base: Scenario[], probe: Probe, words: string[], name: string, fake = false, shape: CaseShape = {}): Scenario {
  const baseSc = shape.boundary ? shape.boundary.from : base.length ? pick(r, base) : null;
  // About half of fresh cases start from perturbed props, so interaction meets other inputs.
  let props = baseSc ? (shape.boundary ? { ...baseSc.props, ...shape.boundary.patch } : Object.keys(baseSc.props).length && r() < 0.5 ? (perturb(baseSc.props, r) as Record<string, unknown>) : baseSc.props) : {};
  if (shape.passThrough && r() < 0.7) props = { ...props, ...passThroughProps(r) };
  if (shape.children !== undefined) props = { ...props, children: shape.children };
  const steps = freshSteps(r, props, probe, words, fake);
  if (shape.boundary) steps.push(...saturate(r, props, probe));
  return { name, props, steps };
}

/** Random interaction steps over the probed elements. */
/** `fake`: the unit has a fake clock, so `advance` steps are generated too (nothing extra is drawn from `r` otherwise). */
export function freshSteps(r: () => number, props: Record<string, unknown>, probe: Probe, words: string[], fake = false): Step[] {
  const steps: Step[] = [];
  const n = stepCount(r);
  const els = probe.elements;
  const vocab = [...BASE_WORDS, ...words];
  const text = () => {
    const w = pick(r, vocab);
    return r() < 0.3 ? w + ' ' + pick(r, vocab) : w;
  };
  // A key press: keydown, and for Space also keyup (Space activates on keyup).
  const press = (t: Probe['elements'][number]['target']) => {
    const k = pick(r, KEYS);
    steps.push({ do: 'keydown', target: t, key: k });
    if (k === ' ') steps.push({ do: 'keyup', target: t, key: k });
  };
  for (let i = 0; i < n && els.length; i++) {
    // Bursts: repeat the previous action a few times, so counters and lists are
    // pushed past small limits (a port that stops at 7 needs 8 clicks in a row).
    const prev = steps[steps.length - 1];
    if (prev && prev.do !== 'rerender' && prev.do !== 'wait' && r() < 0.35) {
      const times = 2 + Math.floor(r() * 9);
      for (let k = 0; k < times && i < n + 10; k++, i++) steps.push(prev);
      continue;
    }
    const roll = r();
    if (roll < 0.06 && Object.keys(props).length) {
      steps.push({ do: 'rerender', props: perturb(props, r) as Record<string, unknown> });
      continue;
    }
    if (roll < 0.09) {
      steps.push({ do: 'wait', ms: pick(r, [0, 5, 20, 50]) });
      continue;
    }
    if (fake && roll >= 0.12 && roll < 0.24) {
      steps.push({ do: 'advance', ms: pick(r, ADVANCES) });
      continue;
    }
    if (roll < 0.12) {
      steps.push(r() < 0.3 ? { do: 'tab', shift: true } : { do: 'tab' });
      continue;
    }
    const el = pick(r, els);
    const t: Target = el.css ? { ...el.target, fallback: { css: el.css } } : el.target;
    switch (el.kind) {
      case 'text': {
        const c = r();
        if (c < 0.45) steps.push({ do: 'type', target: t, text: text() });
        else if (c < 0.52) steps.push({ do: 'paste', target: t, text: text() });
        else if (c < 0.62) steps.push({ do: 'clear', target: t });
        else if (c < 0.74) steps.push({ do: 'blur', target: t });
        else press(t);
        break;
      }
      case 'checkbox':
      case 'radio':
        steps.push({ do: r() < 0.5 ? 'click' : r() < 0.5 ? 'check' : 'uncheck', target: t });
        break;
      case 'select':
        steps.push({ do: 'select', target: t, option: el.options?.length ? pick(r, el.options) : '' });
        break;
      case 'form':
        steps.push({ do: 'submit', target: t });
        break;
      case 'file':
        steps.push({ do: 'upload', target: t, files: r() < 0.2 ? [] : [{ name: pick(r, ['a.txt', 'photo.png', 'x.csv']), type: pick(r, ['text/plain', 'image/png', 'text/csv']), text: text() }] });
        break;
      default: {
        const c = r();
        if (c < 0.72) steps.push({ do: 'click', target: t });
        else if (c < 0.75) steps.push({ do: 'click', target: t, ...pick(r, [{ shift: true }, { ctrl: true }, { meta: true }, { alt: true }]) });
        else if (c < 0.85) press(t);
        else if (c < 0.92) steps.push({ do: 'dblclick', target: t });
        else if (c < 0.96) steps.push({ do: 'hover', target: t });
        else steps.push({ do: 'unhover', target: t });
      }
    }
  }
  if (steps.length && r() < 0.05) steps.push({ do: 'unmount' });
  return steps;
}

export function perturbedScenario(r: () => number, base: Scenario, name: string, extra?: (props: Record<string, unknown>) => Step[], fake = false, shape: CaseShape = {}, probe?: Probe): Scenario {
  let props = perturb(base.props, r) as Record<string, unknown>;
  if (shape.boundary) props = { ...props, ...shape.boundary.patch };
  if (shape.passThrough && r() < 0.7) props = { ...props, ...passThroughProps(r) };
  if (shape.children !== undefined) props = { ...props, children: shape.children };
  // Keys a boundary or pass-through patch added to the mount props stay in recorded rerenders that
  // do not mention them: an omitted prop means "default" in React and "unchanged" in Angular, and the
  // recorded scenario never meant to omit what the patch introduced.
  const added = Object.fromEntries(Object.entries(props).filter(([k]) => !(k in base.props)));
  const steps = base.steps.map((s) => {
    if (s.do === 'rerender') return { ...s, props: { ...added, ...(perturb(s.props, r) as Record<string, unknown>) } };
    // Fake clock: shift a recorded advance now and then, so a wrong delay is crossed from either side.
    if (fake && s.do === 'advance' && r() < 0.3) return { ...s, ms: pick(r, ADVANCES) };
    return s;
  });
  // Fresh interaction after the recorded steps: new props must also meet new input.
  // Fresh rerenders start from the props as they stand after the recorded steps, so a key a recorded
  // rerender set is not silently dropped again (Angular keeps an omitted input, React and Octane reset it to the default).
  const last = [...steps].reverse().find((st): st is Extract<Step, { do: 'rerender' }> => st.do === 'rerender');
  if (extra) steps.push(...extra(last ? last.props : props));
  if (shape.boundary && probe) steps.push(...saturate(r, props, probe));
  return { name, props, steps };
}

/** True when a perturbed case changes nothing (e.g. the only props are spies). */
export function samePerturbation(a: Scenario, b: Scenario): boolean {
  return JSON.stringify(a.props) === JSON.stringify(b.props) && JSON.stringify(a.steps) === JSON.stringify(b.steps);
}

export interface FuzzFailure {
  scenario: Scenario;
  difference: Difference;
  /** Opted out of, but the only differences in this case are ones these named divergences cover. */
  coveredBy?: DivergenceName[];
}

export interface FuzzOutcome {
  seed: number;
  fresh: { run: number; matched: number };
  perturbed: { run: number; matched: number };
  /** False when no recorded scenario has anything perturbable (only spies without `returns`, no rerender, no advance). */
  perturbable?: boolean;
  /** Perturbed cases dropped because the perturbation changed nothing. */
  perturbedIdentical: number;
  skippedNondeterministic: number;
  /** Cases that matched only because a known difference was accepted. */
  acceptedKnown: number;
  /** Differences accepted through opted-in named divergences, per name. */
  divergences?: Record<string, number>;
  failures: FuzzFailure[];
  /** A case that never returned control on one side (synchronous infinite loop): the fuzz phase stopped there. */
  timedOut?: { case: string; props: Record<string, unknown>; side: string; scenario: Scenario; /** Set when the case stalled (zero-delay timer cap, per-scenario timeout) rather than never returning control. */ stalled?: string };
  probeElements: number;
  /** Cases dropped because no interaction step found its element on the original. */
  unreached?: number;
  /** Distinct values each top-level prop took across recorded scenarios and the cases run. */
  propValues?: Record<string, number>;
}

export interface FuzzOptions {
  seed: number;
  fresh: number;
  perturbed: number;
  known?: KnownDiff[];
  /** Opted-in named divergences (unit.json "acceptDivergences", when reviewed). */
  accept?: readonly DivergenceName[];
  /** Reuse an already bundled port instead of bundling it again. */
  portBundle?: BundleResult;
}

export async function fuzzUnit(u: Unit, base: Scenario[], recorded: ScenarioResult[], opts: FuzzOptions): Promise<FuzzOutcome> {
  const r = rng(opts.seed);
  const probeRun = await runSide(u, 'original', base.length ? base : [{ name: 'probe', props: {}, steps: [] }], { probe: true });
  const probe = probeRun.probe ?? { elements: [] };
  const words = harvestWords(recorded.length ? recorded : probeRun.results);
  const cases: Scenario[] = [];
  const kinds: ('fresh' | 'perturbed')[] = [];
  const fake = u.config.clock === 'fake';
  let source = '';
  try {
    source = fs.readFileSync(originalPath(u), 'utf8');
  } catch {
    // source not readable: no literals, no rest-props analysis
  }
  const kids = source ? readsChildren(source, u.config.source) : false;
  const folded = source ? foldedConstants(source) : { numbers: [], strings: [] };
  const literals = [...new Set([...(source ? numericLiterals(source) : []), ...folded.numbers])];
  for (const str of folded.strings) if (!words.includes(str)) words.push(str);
  // Every other case carries text children (rotating through a few), so a port that ignores `children` shows.
  const childShape = (i: number): CaseShape => (kids && i % 2 === 0 ? { children: CHILD_TEXTS[(i / 2) % CHILD_TEXTS.length]! } : {});
  const rest = source ? acceptsRestProps(source, u.config.source, u.config.original.export).rest : false;
  // Half of each budget goes to boundary cases (numeric props equal to each other and to the original's literals, +-1).
  const entries = boundaryEntries(r, base, literals);
  const share = (n: number) => (entries.length ? Math.min(entries.length, Math.ceil(n * 0.5)) : 0);
  const nBoundFresh = share(opts.fresh);
  for (let i = 0; i < opts.fresh; i++) {
    const shape: CaseShape = { ...(i < nBoundFresh ? { boundary: entries[i]! } : {}), ...(rest ? { passThrough: true } : {}), ...childShape(i) };
    cases.push(freshScenario(r, base, probe, words, `fuzz-${opts.seed}-fresh-${i}`, fake, shape));
    kinds.push('fresh');
  }
  const withProps = base.filter((s) => scenarioPerturbable(s, fake) || rest || kids);
  let identical = 0;
  const boundOf = (i: number) => (entries.length && i < share(opts.perturbed) ? entries[(nBoundFresh + i) % entries.length]! : undefined);
  for (let i = 0, tries = 0; i < opts.perturbed && withProps.length && tries < opts.perturbed * 4; tries++) {
    const bound = boundOf(i);
    const from = bound && withProps.includes(bound.from) ? bound.from : pick(r, withProps);
    const shape: CaseShape = { ...(bound && from === bound.from ? { boundary: bound } : {}), ...(rest ? { passThrough: true } : {}), ...childShape(i) };
    const sc = perturbedScenario(r, from, `fuzz-${opts.seed}-perturbed-${i}`, (p) => freshSteps(r, p, probe, words, fake), fake, shape, probe);
    if (JSON.stringify(sc.props) === JSON.stringify(from.props) && JSON.stringify(sc.steps.slice(0, from.steps.length)) === JSON.stringify(from.steps)) {
      identical++;
      continue;
    }
    cases.push(sc);
    kinds.push('perturbed');
    i++;
  }
  // Sequences that add several items, then act on the first and the last (on top of the budgets, counted as fresh).
  if (opts.fresh > 0) {
    (await listSequences(u, base, probeRun.bundle)).forEach((sc, i) => {
      cases.push({ ...sc, name: `fuzz-${opts.seed}-fresh-list-${i}` });
      kinds.push('fresh');
    });
  }
  // Hover then leave, for every element the recording hovered (on top of the budgets, counted as fresh).
  if (opts.fresh > 0) {
    hoverSweep(base, probe).forEach((sc, i) => {
      cases.push({ ...sc, name: `fuzz-${opts.seed}-fresh-hover-${i}` });
      kinds.push('fresh');
    });
  }
  // Long, Unicode and mixed-case string props and children.
  if (opts.fresh > 0) {
    stringSweep(base, kids).forEach((sc, i) => {
      cases.push({ ...sc, name: `fuzz-${opts.seed}-fresh-strings-${i}` });
      kinds.push('fresh');
    });
  }
  // Items with duplicate text (a list keyed by name), then act on each duplicate.
  if (opts.fresh > 0) {
    (await dupSequences(u, base, probeRun.bundle)).forEach((sc, i) => {
      cases.push({ ...sc, name: `fuzz-${opts.seed}-fresh-dup-${i}` });
      kinds.push('fresh');
    });
  }
  // Typed-value cases come on top of the budgets (deterministic, counted with the fresh cases).
  if (opts.fresh > 0) {
    typedSweep(base, probe, literals).forEach(({ sc }, i) => {
      cases.push({ ...sc, name: `fuzz-${opts.seed}-fresh-typed-${i}` });
      kinds.push('fresh');
    });
  }
  const out: FuzzOutcome = {
    seed: opts.seed,
    fresh: { run: 0, matched: 0 },
    perturbed: { run: 0, matched: 0 },
    perturbable: withProps.length > 0,
    perturbedIdentical: identical,
    skippedNondeterministic: 0,
    acceptedKnown: 0,
    failures: [],
    probeElements: probe.elements.length,
  };
  if (!cases.length) return out;
  const seen: Record<string, Set<string>> = {};
  for (const sc of base) for (const [k, v] of Object.entries(sc.props)) (seen[k] ??= new Set()).add(JSON.stringify(v));
  const [a, b, port] = await Promise.all([
    runSide(u, 'original', cases, { bundle: probeRun.bundle, stopOnHang: true }),
    runSide(u, 'original', cases, { bundle: probeRun.bundle, stopOnHang: true }),
    runSide(u, 'port', cases, { ...(opts.portBundle ? { bundle: opts.portBundle } : {}), stopOnHang: true }),
  ]);
  // The first case that hung on any side ends the phase: later cases were not run (a hang costs the per-scenario timeout each).
  const hangs = [a.hungAt, b.hungAt, port.hungAt].filter((x): x is number => x !== undefined);
  const stopAt = hangs.length ? Math.min(...hangs) : cases.length;
  if (stopAt < cases.length) {
    const sc = cases[stopAt]!;
    const sides = [a.hungAt === stopAt || b.hungAt === stopAt ? 'original' : '', port.hungAt === stopAt ? 'port' : ''].filter(Boolean).join(' and ');
    const stalled = [a, b, port].map((x) => (x.hungAt === stopAt ? x.stalledReason : undefined)).find(Boolean);
    out.timedOut = { case: sc.name, props: sc.props, side: sides, scenario: sc, ...(stalled ? { stalled } : {}) };
  }
  cases.forEach((sc, i) => {
    if (i >= stopAt) return;
    const expected = a.results[i]!;
    if (diffScenario(expected, b.results[i]!)) {
      out.skippedNondeterministic++;
      return;
    }
    // A case none of whose interaction steps found its element on the original exercised
    // nothing: it is not counted toward the minimum.
    const inter = sc.steps.map((st, j) => ({ st, o: expected.observations[j + 1] })).filter(({ st }) => !['rerender', 'wait', 'waitFor', 'advance', 'unmount', 'tab'].includes(st.do));
    if (inter.length && inter.every(({ o }) => !o || o.missingTarget)) {
      out.unreached = (out.unreached ?? 0) + 1;
      return;
    }
    for (const [k, v] of Object.entries(sc.props)) (seen[k] ??= new Set()).add(JSON.stringify(v));
    const bucket = out[kinds[i]!];
    bucket.run++;
    const d = diffScenarioDetailed(expected, port.results[i]!, { ignore: u.config.ignore ?? [], known: opts.known ?? [], anyScenario: true, accept: opts.accept ?? [] });
    if (d.accepted.length) out.acceptedKnown++;
    for (const v of d.divergences) {
      out.divergences ??= {};
      out.divergences[v.divergence!] = (out.divergences[v.divergence!] ?? 0) + 1;
    }
    if (!d.first) bucket.matched++;
    else out.failures.push({ scenario: sc, difference: d.first, ...(d.coveredBy?.length ? { coveredBy: d.coveredBy } : {}) });
  });
  out.propValues = Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, v.size]));
  return out;
}

/** Key identifying "the same bug": where it shows and what differs. */
export function failureKey(f: FuzzFailure): string {
  return `${f.difference.where}|${f.difference.expected}|${f.difference.got}`;
}

/**
 * Shrink failing cases for --keep: one case per distinct first difference, cut
 * after the step where it shows, then drop single steps while it still fails
 * the same way (both sides re-run per round).
 */
export async function minimizeFailures(u: Unit, failures: FuzzFailure[], known: KnownDiff[] = [], rounds = 3, accept: readonly DivergenceName[] = []): Promise<FuzzFailure[]> {
  const byKey = new Map<string, FuzzFailure>();
  for (const f of failures) {
    const at = f.difference.at === 'mount' ? -1 : f.difference.at;
    const cut = { ...f.scenario, steps: f.scenario.steps.slice(0, at + 1) };
    const k = failureKey(f);
    const prev = byKey.get(k);
    if (!prev || cut.steps.length < prev.scenario.steps.length) byKey.set(k, { scenario: cut, difference: f.difference });
  }
  let current = [...byKey.values()];
  for (let round = 0; round < rounds; round++) {
    const candidates: { owner: number; sc: Scenario }[] = [];
    current.forEach((f, owner) => {
      for (let j = 0; j < f.scenario.steps.length; j++) {
        candidates.push({ owner, sc: { ...f.scenario, name: `${f.scenario.name}-m${round}-${j}`, steps: f.scenario.steps.filter((_, x) => x !== j) } });
      }
    });
    if (!candidates.length) break;
    const list = candidates.map((c) => c.sc);
    const [a, p] = await Promise.all([runSide(u, 'original', list), runSide(u, 'port', list)]);
    let improved = false;
    candidates.forEach((c, i) => {
      const d = diffScenarioDetailed(a.results[i]!, p.results[i]!, { ignore: u.config.ignore ?? [], known, anyScenario: true, accept }).first;
      const f = current[c.owner]!;
      if (d && failureKey({ scenario: c.sc, difference: d }) === failureKey(f) && c.sc.steps.length < f.scenario.steps.length) {
        current[c.owner] = { scenario: c.sc, difference: d };
        improved = true;
      }
    });
    if (!improved) break;
  }
  return current.map((f, i) => ({ ...f, scenario: { ...f.scenario, name: `fuzz-kept-${i}-${f.scenario.name.replace(/-m\d+-\d+/g, '')}` } }));
}
