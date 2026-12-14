// Mutation operators: one small function each, in one table. An operator reads
// the tokens of the port source and returns sites: [start, end) offsets to
// replace, the replacement text, and a sentence for the report.
import { matching, tokenize, type Token } from './tokens.js';

export interface Site {
  start: number;
  end: number;
  replacement: string;
  /** What changed, one phrase ("> becomes >="). */
  description: string;
  /** What scenario would kill it. */
  suggestion: string;
}

export interface OperatorInput {
  src: string;
  /** Tokens without comments. */
  tokens: Token[];
}

export interface Operator {
  name: string;
  summary: string;
  /** Higher first when listing survivors. */
  weight: number;
  find(input: OperatorInput): Site[];
}

const VALUE_KEYWORDS = new Set(['return', 'case', 'default', 'else', 'yield', 'await', 'in', 'of', 'typeof', 'void', 'delete', 'throw', 'new', 'instanceof']);
const REL = new Set(['<', '>', '<=', '>=', '===', '!==', '==', '!=']);
const isSpace = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r';

const isCode = (t: Token | undefined): t is Token => !!t && t.ctx === 'code';
const isP = (t: Token | undefined, text: string): boolean => !!t && t.kind === 'punct' && t.text === text;
const endsValue = (t: Token | undefined): boolean => {
  if (!t) return false;
  if (t.kind === 'num' || t.kind === 'str' || t.kind === 'tmpl' || t.kind === 'regex') return true;
  if (t.kind === 'ident') return !VALUE_KEYWORDS.has(t.text);
  return t.kind === 'punct' && (t.text === ')' || t.text === ']');
};
const spaced = (src: string, t: Token) => isSpace(src[t.start - 1]) && isSpace(src[t.end]);

// ---- element context, for suggestions --------------------------------------

interface AttrInfo {
  name: Token;
  /** index of the attribute name token */
  at: number;
  /** [start, end) of the whole attribute (name, "=", value) */
  start: number;
  end: number;
  /** token index range of the value, when it is a {…} container */
  braceOpen?: number;
  braceClose?: number;
  tag: string;
  tagStart: number;
  /** index of the token that ends the opening tag (">" or "/>") */
  tagEnd: number;
}

function attrs(tokens: Token[]): AttrInfo[] {
  const out: AttrInfo[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind !== 'attrname') continue;
    let tagIdx = i - 1;
    while (tagIdx >= 0 && tokens[tagIdx]!.kind !== 'tagname') tagIdx--;
    // The tag name is the first tagname after the "<" that opened this tag.
    let k = i - 1;
    while (k >= 0 && !(tokens[k]!.kind === 'tagpunct' && tokens[k]!.text === '<')) k--;
    const nameTok = tokens[k + 1];
    const tag = nameTok && nameTok.kind === 'tagname' ? nameTok.text : '';
    const info: AttrInfo = { name: t, at: i, start: t.start, end: t.end, tag, tagStart: k, tagEnd: -1 };
    const eq = tokens[i + 1];
    if (isP(eq, '=') && eq!.ctx === 'tag') {
      const v = tokens[i + 2];
      if (v && v.kind === 'str') info.end = v.end;
      else if (isP(v, '{')) {
        const close = matching(tokens, i + 2);
        if (close < 0) continue;
        info.braceOpen = i + 2;
        info.braceClose = close;
        info.end = tokens[close]!.end;
      } else continue;
    }
    // end of the opening tag: next tagpunct > or />
    let e = i + 1;
    while (e < tokens.length && !(tokens[e]!.kind === 'tagpunct' && (tokens[e]!.text === '>' || tokens[e]!.text === '/>') && tokens[e]!.ctx === 'tag' && tokens[e]!.start >= info.end)) e++;
    info.tagEnd = e < tokens.length ? e : -1;
    out.push(info);
  }
  return out;
}

/** `<button> "Reset"` or `<input> (aria-label)`: a short human label for the element. */
function elementLabel(src: string, a: AttrInfo, tokens: Token[]): string {
  const tag = a.tag || 'element';
  const attrByName = (n: string) => {
    for (let i = a.tagStart + 1; i < tokens.length && i <= (a.tagEnd < 0 ? tokens.length - 1 : a.tagEnd); i++) {
      const t = tokens[i]!;
      if (t.kind === 'attrname' && t.text === n && isP(tokens[i + 1], '=') && tokens[i + 2]?.kind === 'str') return tokens[i + 2]!.text.slice(1, -1);
    }
    return undefined;
  };
  const named = attrByName('aria-label') ?? attrByName('placeholder') ?? attrByName('id') ?? attrByName('name');
  let text = '';
  if (a.tagEnd >= 0 && tokens[a.tagEnd]!.text === '>') {
    // The element's own leading content: plain text, or one {expression}; nested tags and directives do not count.
    const rest = src.slice(tokens[a.tagEnd]!.end).trimStart();
    if (rest.startsWith('{')) {
      let depth = 0;
      let k = 0;
      for (; k < rest.length; k++) {
        if (rest[k] === '{') depth++;
        else if (rest[k] === '}' && --depth === 0) break;
      }
      text = rest.slice(0, k + 1);
    } else {
      const stop = rest.search(/[<@{]/);
      text = (stop < 0 ? rest : rest.slice(0, stop)).replace(/\s+/g, ' ').trim();
    }
  }
  if (text.length > 40) text = text.slice(0, 37) + '...';
  if (text) return `<${tag}> ${text.startsWith('{') ? text : JSON.stringify(text)}`;
  if (named) return `<${tag}> (${JSON.stringify(named)})`;
  return `<${tag}>`;
}

const verb = (event: string): string => {
  const e = event.replace(/^on/, '');
  if (/^(Click|DblClick|DoubleClick)$/.test(e)) return 'clicks';
  if (/^(Input|Change)$/.test(e)) return 'types into or changes';
  if (e === 'Submit') return 'submits';
  if (/^Key/.test(e)) return 'presses a key on';
  if (/^(Focus|Blur)$/.test(e)) return `triggers ${e.toLowerCase()} on`;
  if (/^(Mouse|Pointer)/.test(e)) return `triggers ${e} on`;
  return `triggers ${event} on`;
};

// ---- operators --------------------------------------------------------------

const relational: Operator = {
  name: 'relational',
  summary: 'flip a comparison: > and >=, < and <=, === and !==, == and !=',
  weight: 6,
  find({ src, tokens }) {
    const map: Record<string, string> = { '>': '>=', '>=': '>', '<': '<=', '<=': '<', '===': '!==', '!==': '===', '==': '!=', '!=': '==' };
    const out: Site[] = [];
    for (const t of tokens) {
      if (!isCode(t) || t.kind !== 'punct' || !(t.text in map)) continue;
      // A bare < or > is a comparison only with spaces on both sides (not a generic or a tag).
      if ((t.text === '<' || t.text === '>' || t.text === '<=' || t.text === '>=') && !spaced(src, t)) continue;
      const to = map[t.text]!;
      const eq = t.text.includes('=') && (t.text === '===' || t.text === '!==' || t.text === '==' || t.text === '!=');
      out.push({
        start: t.start,
        end: t.end,
        replacement: to,
        description: `${t.text} becomes ${to}`,
        suggestion: eq ? 'no scenario makes this comparison come out differently (needs inputs where both sides are equal and where they are not)' : 'no scenario sits exactly on this comparison\'s boundary (needs a value where the two operands are equal)',
      });
    }
    return out;
  },
};

const numberOps = (boundary: boolean): Operator => ({
  name: boundary ? 'boundary' : 'numeric',
  summary: boundary ? 'a number next to a comparison changes by 1 (> 0 becomes > 1 and > -1)' : 'another numeric literal changes by 1',
  weight: boundary ? 6 : 3,
  find({ tokens }) {
    const out: Site[] = [];
    tokens.forEach((t, i) => {
      if (!isCode(t) || t.kind !== 'num' || !/^\d+(\.\d+)?$/.test(t.text)) return;
      const prev = tokens[i - 1];
      const next = tokens[i + 1];
      if (isP(prev, '.') || isP(prev, '...')) return;
      const adj = (!!prev && prev.kind === 'punct' && REL.has(prev.text)) || (!!next && next.kind === 'punct' && REL.has(next.text));
      if (adj !== boundary) return;
      const n = Number(t.text);
      const fmt = (x: number) => String(Number.isInteger(n) ? x : Number(x.toFixed(10)));
      const variants = boundary ? [n + 1, n - 1] : [n + 1];
      for (const v of variants) {
        out.push({
          start: t.start,
          end: t.end,
          replacement: fmt(v),
          description: `${t.text} becomes ${fmt(v)}`,
          suggestion: boundary ? `no scenario reaches the boundary value ${t.text} (needs inputs just below, at and just above it)` : `no scenario depends on the exact value ${t.text}`,
        });
      }
    });
    return out;
  },
});

const booleanLiteral: Operator = {
  name: 'boolean-literal',
  summary: 'true becomes false and false becomes true',
  weight: 5,
  find({ tokens }) {
    const out: Site[] = [];
    tokens.forEach((t, i) => {
      if (!isCode(t) || t.kind !== 'ident' || (t.text !== 'true' && t.text !== 'false')) return;
      if (isP(tokens[i - 1], '.') || isP(tokens[i + 1], ':')) return;
      const to = t.text === 'true' ? 'false' : 'true';
      out.push({ start: t.start, end: t.end, replacement: to, description: `${t.text} becomes ${to}`, suggestion: `no scenario observes the effect of this ${t.text} (the behavior it switches is never compared)` });
    });
    return out;
  },
};

const logical: Operator = {
  name: 'logical',
  summary: '&& becomes || and || becomes &&',
  weight: 6,
  find({ tokens }) {
    const out: Site[] = [];
    for (const t of tokens) {
      if (!isCode(t) || t.kind !== 'punct' || (t.text !== '&&' && t.text !== '||')) continue;
      const to = t.text === '&&' ? '||' : '&&';
      out.push({ start: t.start, end: t.end, replacement: to, description: `${t.text} becomes ${to}`, suggestion: 'no scenario makes the two sides of this condition disagree (needs inputs where exactly one side is true)' });
    }
    return out;
  },
};

const negationRemoval: Operator = {
  name: 'negation-removal',
  summary: 'remove a unary !',
  weight: 5,
  find({ tokens }) {
    const out: Site[] = [];
    tokens.forEach((t, i) => {
      if (!isCode(t) || !isP(t, '!') || !tokens[i + 1]) return;
      if (endsValue(tokens[i - 1])) return; // postfix non-null assertion
      out.push({ start: t.start, end: t.end, replacement: '', description: '! removed', suggestion: 'no scenario exercises this negated condition in both states' });
    });
    return out;
  },
};

const arithmetic: Operator = {
  name: 'arithmetic',
  summary: '+ and -, * and /',
  weight: 5,
  find({ src, tokens }) {
    const map: Record<string, string> = { '+': '-', '-': '+', '*': '/', '/': '*' };
    const out: Site[] = [];
    tokens.forEach((t, i) => {
      if (!isCode(t) || t.kind !== 'punct' || !(t.text in map) || !spaced(src, t) || !endsValue(tokens[i - 1])) return;
      const to = map[t.text]!;
      out.push({ start: t.start, end: t.end, replacement: to, description: `${t.text} becomes ${to}`, suggestion: `no scenario checks the result of this ${t.text} (needs inputs where the operands are not 0 or 1, and a check of the displayed value)` });
    });
    return out;
  },
};

function stringSites(change: boolean): Operator['find'] {
  return ({ tokens }) => {
    const out: Site[] = [];
    tokens.forEach((t, i) => {
      if (t.kind !== 'str' || t.ctx === 'children' || t.text.length <= 2) return;
      const prev = tokens[i - 1];
      const next = tokens[i + 1];
      if (prev && prev.kind === 'ident' && (prev.text === 'from' || prev.text === 'import')) return;
      if (isP(prev, '(') && tokens[i - 2]?.kind === 'ident' && ['import', 'require'].includes(tokens[i - 2]!.text)) return;
      if (isP(prev, '|') || isP(next, '|')) return; // a type union
      const body = t.text.slice(1, -1);
      if (body === 'use strict') return;
      const q = t.text[0]!;
      let rep: string;
      if (change) {
        if (body.includes('\\')) return;
        rep = q + body + 'x' + q;
      } else rep = q + q;
      const shown = body.length > 30 ? body.slice(0, 27) + '...' : body;
      out.push({
        start: t.start,
        end: t.end,
        replacement: rep,
        description: change ? `"${shown}" becomes "${shown.slice(0, 27)}x"` : `"${shown}" becomes ""`,
        suggestion: `no scenario compares the text or value "${shown}" where it is used`,
      });
    });
    return out;
  };
}

const stringEmpty: Operator = { name: 'string-empty', summary: 'a non-empty string becomes ""', weight: 4, find: stringSites(false) };
const stringChange: Operator = { name: 'string-change', summary: 'a string gets an extra character', weight: 3, find: stringSites(true) };

const ifCondition = (value: 'true' | 'false'): Operator => ({
  name: value === 'true' ? 'if-true' : 'if-false',
  summary: `an if / @if condition becomes ${value}`,
  weight: 7,
  find({ tokens, src }) {
    const out: Site[] = [];
    tokens.forEach((t, i) => {
      if (!isCode(t) || t.kind !== 'ident' || t.text !== 'if' || !isP(tokens[i + 1], '(')) return;
      const close = matching(tokens, i + 1);
      if (close < 0 || close === i + 2) return;
      const a = tokens[i + 1]!.end;
      const b = tokens[close]!.start;
      const cond = src.slice(a, b).trim();
      if (cond === value) return;
      const directive = tokens[i - 1]?.kind === 'at';
      out.push({
        start: a,
        end: b,
        replacement: value,
        description: `${directive ? '@if' : 'if'} (${cond.length > 40 ? cond.slice(0, 37) + '...' : cond}) becomes ${value}`,
        suggestion: value === 'true' ? 'no scenario shows the state where this condition is false (the branch is always taken without being missed)' : 'no scenario shows the state where this condition is true (the branch never being taken goes unnoticed)',
      });
    });
    return out;
  },
});

/** Ternaries, found without a parser: delimiters at bracket depth 0 bound each part. */
function ternaries(tokens: Token[]): { qs: number; cond: number; colon: number; end: number }[] {
  const out: { qs: number; cond: number; colon: number; end: number }[] = [];
  const open = new Set(['(', '[', '{']);
  const close = new Set([')', ']', '}']);
  for (let q = 0; q < tokens.length; q++) {
    const t = tokens[q]!;
    if (!isCode(t) || !isP(t, '?')) continue;
    const next = tokens[q + 1];
    if (!next || isP(next, ':') || isP(next, '.') || isP(next, ')') || isP(next, ',')) continue;
    // matching ":"
    let depth = 0;
    let nested = 0;
    let colon = -1;
    for (let k = q + 1; k < tokens.length; k++) {
      const u = tokens[k]!;
      if (u.kind === 'punct' && open.has(u.text)) depth++;
      else if (u.kind === 'punct' && close.has(u.text)) {
        depth--;
        if (depth < 0) break;
      } else if (depth === 0 && isP(u, '?') && !isP(tokens[k + 1], '.') && !isP(tokens[k + 1], ':')) nested++;
      else if (depth === 0 && isP(u, ':')) {
        if (nested === 0) { colon = k; break; }
        nested--;
      } else if (depth === 0 && isP(u, ';')) break;
    }
    if (colon < 0) continue;
    // end of the alternate
    let end = colon + 1;
    depth = 0;
    for (; end < tokens.length; end++) {
      const u = tokens[end]!;
      if (u.kind === 'punct' && open.has(u.text)) depth++;
      else if (u.kind === 'punct' && close.has(u.text)) {
        depth--;
        if (depth < 0) break;
      } else if (depth === 0 && (isP(u, ',') || isP(u, ';'))) break;
      else if (u.kind === 'tagpunct' && depth === 0 && u.text === '</') break;
    }
    if (end === colon + 1) continue;
    // start of the condition
    let cond = q;
    depth = 0;
    for (let k = q - 1; k >= 0; k--) {
      const u = tokens[k]!;
      if (u.ctx !== 'code' && !(u.kind === 'punct')) break;
      if (u.kind === 'punct' && close.has(u.text)) depth++;
      else if (u.kind === 'punct' && open.has(u.text)) {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 && u.kind === 'punct' && [',', ';', '=', '=>', ':', '?', '+=', '-=', '||=', '&&=', '??='].includes(u.text)) break;
      else if (depth === 0 && u.kind === 'ident' && ['return', 'case', 'throw', 'yield'].includes(u.text)) break;
      else if (depth === 0 && u.kind === 'at') break;
      cond = k;
    }
    if (cond === q) continue;
    out.push({ qs: q, cond, colon, end: end - 1 });
  }
  return out;
}

const ternaryOp = (branch: 'then' | 'else'): Operator => ({
  name: `ternary-${branch}`,
  summary: `a ? b : c is always ${branch === 'then' ? 'b' : 'c'}`,
  weight: 7,
  find({ src, tokens }) {
    const out: Site[] = [];
    for (const m of ternaries(tokens)) {
      const first = tokens[m.cond]!;
      const last = tokens[m.end]!;
      const part = branch === 'then' ? src.slice(tokens[m.qs]!.end, tokens[m.colon]!.start) : src.slice(tokens[m.colon]!.end, last.end);
      const text = part.trim();
      if (!text) continue;
      const whole = src.slice(first.start, last.end);
      const short = (s: string) => (s.length > 40 ? s.slice(0, 37) + '...' : s);
      out.push({
        start: first.start,
        end: last.end,
        replacement: `(${text})`,
        description: `ternary "${short(whole.replace(/\s+/g, ' '))}" always takes the ${branch} branch`,
        suggestion: `no scenario shows the case where the condition picks the ${branch === 'then' ? 'else' : 'then'} branch`,
      });
    }
    return out;
  },
});

const handlerRemoval: Operator = {
  name: 'handler-removal',
  summary: 'remove an onXxx={…} attribute',
  weight: 10,
  find({ src, tokens }) {
    const out: Site[] = [];
    for (const a of attrs(tokens)) {
      if (!/^on[A-Z]/.test(a.name.text) || a.braceOpen === undefined) continue;
      let start = a.start;
      while (start > 0 && isSpace(src[start - 1])) start--;
      const label = elementLabel(src, a, tokens);
      out.push({ start, end: a.end, replacement: '', description: `${a.name.text} handler removed from ${label}`, suggestion: `no scenario ${verb(a.name.text)} ${label}` });
    }
    return out;
  },
};

const handlerNoop: Operator = {
  name: 'handler-noop',
  summary: 'an onXxx handler does nothing',
  weight: 9,
  find({ src, tokens }) {
    const out: Site[] = [];
    for (const a of attrs(tokens)) {
      if (!/^on[A-Z]/.test(a.name.text) || a.braceOpen === undefined || a.braceClose === undefined) continue;
      const first = tokens[a.braceOpen + 1];
      const last = tokens[a.braceClose - 1];
      if (!first || !last || a.braceClose === a.braceOpen + 1) continue;
      const label = elementLabel(src, a, tokens);
      // find the arrow of the handler itself (depth 0 inside the container)
      let arrow = -1;
      let depth = 0;
      for (let k = a.braceOpen + 1; k < a.braceClose; k++) {
        const u = tokens[k]!;
        if (u.kind === 'punct' && ['(', '[', '{'].includes(u.text)) depth++;
        else if (u.kind === 'punct' && [')', ']', '}'].includes(u.text)) depth--;
        else if (depth === 0 && isP(u, '=>')) { arrow = k; break; }
      }
      let start: number;
      let replacement: string;
      if (arrow >= 0) {
        const body = tokens[arrow + 1];
        if (!body || arrow + 1 >= a.braceClose) continue;
        if (isP(body, '{') && matching(tokens, arrow + 1) === arrow + 2) continue; // already empty
        start = body.start;
        replacement = '{}';
      } else {
        start = first.start;
        replacement = '() => {}';
      }
      out.push({ start, end: last.end, replacement, description: `${a.name.text} handler of ${label} does nothing`, suggestion: `no scenario ${verb(a.name.text)} ${label} and checks the result` });
    }
    return out;
  },
};

const ATTR_REMOVABLE = /^(disabled|checked|value|class|className|role|id|placeholder|type|for|htmlFor|name|selected|hidden|readOnly|required|href|title|tabIndex|aria-[\w-]+)$/;
const attrRemoval: Operator = {
  name: 'attr-removal',
  summary: 'remove disabled, checked, value, class, id, role, aria-* ... from an element',
  weight: 6,
  find({ src, tokens }) {
    const out: Site[] = [];
    for (const a of attrs(tokens)) {
      if (!ATTR_REMOVABLE.test(a.name.text) || !/^[a-z]/.test(a.tag)) continue;
      let start = a.start;
      while (start > 0 && isSpace(src[start - 1])) start--;
      const label = elementLabel(src, a, tokens);
      out.push({ start, end: a.end, replacement: '', description: `${a.name.text} attribute removed from ${label}`, suggestion: `no scenario observes the ${a.name.text} attribute of ${label} (needs a check of it in the state where it matters)` });
    }
    return out;
  },
};

/** A call statement: `ident ( … ) ;?` at statement start, or the body of an arrow `=> call(…)`. */
function callSites(tokens: Token[], src: string, match: (t: Token) => boolean, what: (name: string) => { description: string; suggestion: string }): Site[] {
  const out: Site[] = [];
  tokens.forEach((t, i) => {
    if (!isCode(t) || t.kind !== 'ident' || !match(t)) return;
    let p = i + 1;
    if (isP(tokens[p], '?.')) p++;
    if (!isP(tokens[p], '(')) return;
    const close = matching(tokens, p);
    if (close < 0) return;
    const prev = tokens[i - 1];
    if (isP(prev, '.')) return;
    const after = tokens[close + 1];
    const w = what(t.text);
    if (!prev || isP(prev, ';') || isP(prev, '{') || isP(prev, '}')) {
      const end = isP(after, ';') ? after!.end : tokens[close]!.end;
      out.push({ start: t.start, end, replacement: '', ...w });
    } else if (isP(prev, '=>') && (!after || isP(after, '}') || isP(after, ')') || isP(after, ',') || isP(after, ';'))) {
      out.push({ start: t.start, end: tokens[close]!.end, replacement: '{}', ...w });
    }
  });
  void src;
  return out;
}

const stateUpdateRemoval: Operator = {
  name: 'state-update-removal',
  summary: 'remove a setXxx(…) / dispatch(…) call',
  weight: 9,
  find({ src, tokens }) {
    return callSites(tokens, src, (t) => /^set[A-Z]\w*$/.test(t.text) || t.text === 'dispatch', (n) => ({
      description: `${n}(…) call removed`,
      suggestion: `no scenario reaches the code path that calls ${n} and checks what it shows afterwards`,
    }));
  },
};

const callbackRemoval: Operator = {
  name: 'callback-removal',
  summary: 'remove a call of an onXxx callback prop',
  weight: 9,
  find({ src, tokens }) {
    return callSites(tokens, src, (t) => /^on[A-Z]\w*$/.test(t.text), (n) => ({
      description: `${n}(…) call removed`,
      suggestion: `no scenario checks that ${n} is called (needs a spy for it and a step that reaches the call)`,
    }));
  },
};

const returnRemoval: Operator = {
  name: 'return-removal',
  summary: 'remove an early `return;`',
  weight: 7,
  find({ tokens }) {
    const out: Site[] = [];
    tokens.forEach((t, i) => {
      if (!isCode(t) || t.kind !== 'ident' || t.text !== 'return' || !isP(tokens[i + 1], ';')) return;
      out.push({ start: t.start, end: tokens[i + 1]!.end, replacement: '', description: 'early return removed', suggestion: 'no scenario takes the early-return path and checks that nothing after it happens' });
    });
    return out;
  },
};

const keyChange: Operator = {
  name: 'key-change',
  summary: 'a keyed @for uses the constant key 0',
  weight: 5,
  find({ src, tokens }) {
    const out: Site[] = [];
    tokens.forEach((t, i) => {
      if (!isCode(t) || t.kind !== 'ident' || t.text !== 'key' || !isP(tokens[i - 1], ';')) return;
      let depth = 0;
      let k = i + 1;
      for (; k < tokens.length; k++) {
        const u = tokens[k]!;
        if (u.kind === 'punct' && ['(', '[', '{'].includes(u.text)) depth++;
        else if (u.kind === 'punct' && [')', ']', '}'].includes(u.text)) {
          depth--;
          if (depth < 0) break;
        }
      }
      if (k >= tokens.length || k === i + 1) return;
      const a = tokens[i + 1]!.start;
      const b = tokens[k]!.start;
      const was = src.slice(a, b).trim();
      if (was === '0') return;
      out.push({ start: a, end: tokens[k - 1]!.end, replacement: '0', description: `list key "${was}" becomes 0`, suggestion: 'no scenario reorders, filters or removes list items and checks which row keeps its state or focus' });
    });
    return out;
  },
};

const DEP_HOOKS = new Set(['useEffect', 'useLayoutEffect', 'useInsertionEffect', 'useMemo', 'useCallback', 'useImperativeHandle']);
const depsEmpty: Operator = {
  name: 'deps-empty',
  summary: 'the dependency array of useEffect/useMemo/useCallback becomes []',
  weight: 8,
  find({ src, tokens }) {
    const out: Site[] = [];
    tokens.forEach((t, i) => {
      if (!isCode(t) || t.kind !== 'ident' || !DEP_HOOKS.has(t.text) || !isP(tokens[i + 1], '(')) return;
      const close = matching(tokens, i + 1);
      if (close < 0) return;
      let last = close - 1;
      if (isP(tokens[last], ',')) last--;
      if (!isP(tokens[last], ']')) return;
      let open = -1;
      let depth = 0;
      for (let k = last; k > i + 1; k--) {
        const u = tokens[k]!;
        if (isP(u, ']')) depth++;
        else if (isP(u, '[')) {
          depth--;
          if (depth === 0) { open = k; break; }
        }
      }
      if (open < 0 || !isP(tokens[open - 1], ',')) return;
      if (last - open < 2) return; // already []
      out.push({
        start: tokens[open]!.start,
        end: tokens[last]!.end,
        replacement: '[]',
        description: `${t.text} dependencies ${src.slice(tokens[open]!.start, tokens[last]!.end).replace(/\s+/g, ' ')} become []`,
        suggestion: `no scenario changes the dependency and checks that ${t.text} runs again (needs a rerender with a new value)`,
      });
    });
    return out;
  },
};

export const OPERATORS: Operator[] = [
  relational,
  numberOps(true),
  numberOps(false),
  booleanLiteral,
  logical,
  negationRemoval,
  arithmetic,
  stringEmpty,
  stringChange,
  ifCondition('true'),
  ifCondition('false'),
  ternaryOp('then'),
  ternaryOp('else'),
  handlerRemoval,
  handlerNoop,
  stateUpdateRemoval,
  callbackRemoval,
  returnRemoval,
  attrRemoval,
  keyChange,
  depsEmpty,
];

export function operatorNames(): string[] {
  return OPERATORS.map((o) => o.name);
}

export interface Candidate extends Site {
  operator: string;
  weight: number;
}

/** All candidate mutations of `src`, in operator order then source order. */
export function enumerate(src: string, operators: Operator[] = OPERATORS): Candidate[] {
  const tokens = tokenize(src).filter((t) => t.kind !== 'comment');
  const out: Candidate[] = [];
  for (const op of operators) {
    const sites = op.find({ src, tokens }).sort((a, b) => a.start - b.start || a.end - b.end);
    for (const s of sites) out.push({ ...s, operator: op.name, weight: op.weight });
  }
  return out;
}

export function applySite(src: string, s: Pick<Site, 'start' | 'end' | 'replacement'>): string {
  return src.slice(0, s.start) + s.replacement + src.slice(s.end);
}
