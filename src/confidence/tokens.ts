// A small tokenizer for .tsrx (and TSX) source, just precise enough for
// position-preserving mutation. It is not a parser: it only needs to keep
// strings, template literals, comments, regex literals and JSX text apart from
// operators, and to tell JSX tag punctuation from comparison operators.
//
// Every token keeps its exact [start, end) offsets, so a mutation is a plain
// text splice and nothing else in the file moves.

export type TokenKind =
  | 'ident'
  | 'num'
  | 'str'
  | 'tmpl'
  | 'regex'
  | 'punct'
  | 'comment'
  | 'at' // the "@" of @if, @for, @{ ...
  | 'jsxtext'
  | 'tagname'
  | 'attrname'
  | 'tagpunct'; // <  </  >  />

/** Where the token sits: ordinary code, inside an opening tag, or element children. */
export type TokenCtx = 'code' | 'tag' | 'children';

export interface Token {
  kind: TokenKind;
  text: string;
  start: number;
  end: number;
  ctx: TokenCtx;
}

const PUNCTS = [
  '>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=',
  '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '**',
];

/** Identifiers after which an expression (not an operator) is expected. */
const EXPR_KEYWORDS = new Set(['return', 'case', 'default', 'else', 'yield', 'await', 'in', 'of', 'typeof', 'void', 'delete', 'throw', 'new', 'instanceof']);
const DIRECTIVES = /^@(if|for|switch|try|else|empty|catch|pending|case|default|finally)(?![A-Za-z0-9_$])/;

const isIdStart = (c: string) => /[A-Za-z_$\u0080-￿]/.test(c);
const isIdPart = (c: string) => /[A-Za-z0-9_$\u0080-￿]/.test(c);
const isDigit = (c: string) => c >= '0' && c <= '9';
const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v';

type Frame =
  | { t: 'code'; paren: number }
  | { t: 'dirhead'; paren: number }
  | { t: 'tag'; named: boolean }
  | { t: 'children' };

/** End offset of a template literal that starts at `i` (a backtick), nested ${ } included. */
function skipTemplate(src: string, i: number): number {
  let j = i + 1;
  while (j < src.length) {
    const c = src[j]!;
    if (c === '\\') j += 2;
    else if (c === '`') return j + 1;
    else if (c === '$' && src[j + 1] === '{') j = skipBraces(src, j + 1);
    else j++;
  }
  return src.length;
}

/** End offset after the `}` matching the `{` at `i`; understands strings, templates and comments. */
function skipBraces(src: string, i: number): number {
  let depth = 0;
  let j = i;
  while (j < src.length) {
    const c = src[j]!;
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return j + 1;
    } else if (c === '"' || c === "'") {
      j++;
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
    } else if (c === '`') {
      j = skipTemplate(src, j) - 1;
    } else if (c === '/' && src[j + 1] === '/') {
      while (j < src.length && src[j] !== '\n') j++;
    } else if (c === '/' && src[j + 1] === '*') {
      const e = src.indexOf('*/', j + 2);
      j = e < 0 ? src.length : e + 1;
    }
    j++;
  }
  return src.length;
}

export function tokenize(src: string): Token[] {
  const out: Token[] = [];
  const stack: Frame[] = [{ t: 'code', paren: 0 }];
  let i = 0;
  const top = () => stack[stack.length - 1]!;
  const prevSig = () => {
    for (let k = out.length - 1; k >= 0; k--) if (out[k]!.kind !== 'comment') return out[k];
    return undefined;
  };
  const push = (kind: TokenKind, start: number, end: number, ctx: TokenCtx) => {
    out.push({ kind, text: src.slice(start, end), start, end, ctx });
  };

  /** True when the previous token ends a value (so a following "/" divides and "<" compares). */
  const prevIsValue = (): boolean => {
    const p = prevSig();
    if (!p) return false;
    if (p.kind === 'num' || p.kind === 'str' || p.kind === 'tmpl' || p.kind === 'regex') return true;
    if (p.kind === 'ident') return !EXPR_KEYWORDS.has(p.text);
    if (p.kind === 'punct') return p.text === ')' || p.text === ']';
    return false;
  };
  /** A "<" starts JSX only where an expression may start. */
  const jsxMayStart = (): boolean => {
    const p = prevSig();
    if (!p) return true;
    if (p.kind === 'ident') return EXPR_KEYWORDS.has(p.text);
    if (p.kind === 'punct') return p.text !== ')' && p.text !== ']';
    if (p.kind === 'tagpunct') return p.text === '>' || p.text === '/>';
    if (p.kind === 'at') return true;
    return false;
  };

  const scanString = (ctx: TokenCtx) => {
    const q = src[i]!;
    let j = i + 1;
    while (j < src.length && src[j] !== q) j += src[j] === '\\' ? 2 : 1;
    j = Math.min(j + 1, src.length);
    push('str', i, j, ctx);
    i = j;
  };

  /** "<" at i, in code or children, with a tag name (or ">" for a fragment) next. */
  const openTag = (ctx: TokenCtx) => {
    push('tagpunct', i, i + 1, ctx);
    i++;
    stack.push({ t: 'tag', named: false });
  };
  const closeTag = () => {
    // </Name>
    push('tagpunct', i, i + 2, 'children');
    i += 2;
    while (i < src.length && isSpace(src[i]!)) i++;
    const ns = i;
    while (i < src.length && /[A-Za-z0-9_$.:-]/.test(src[i]!)) i++;
    if (i > ns) push('tagname', ns, i, 'children');
    while (i < src.length && isSpace(src[i]!)) i++;
    if (src[i] === '>') {
      push('tagpunct', i, i + 1, 'children');
      i++;
    }
    if (top().t === 'children') stack.pop();
  };

  while (i < src.length) {
    const f = top();
    const c = src[i]!;

    if (f.t === 'tag') {
      if (isSpace(c)) { i++; continue; }
      if (c === '/' && src[i + 1] === '>') {
        push('tagpunct', i, i + 2, 'tag');
        i += 2;
        stack.pop();
        continue;
      }
      if (c === '>') {
        push('tagpunct', i, i + 1, 'tag');
        i++;
        stack.pop();
        stack.push({ t: 'children' });
        continue;
      }
      if (c === '{') {
        push('punct', i, i + 1, 'tag');
        i++;
        stack.push({ t: 'code', paren: 0 });
        continue;
      }
      if (c === '"' || c === "'") { scanString('tag'); continue; }
      if (c === '=') { push('punct', i, i + 1, 'tag'); i++; continue; }
      if (c === '/' && src[i + 1] === '/') {
        while (i < src.length && src[i] !== '\n') i++;
        continue;
      }
      if (c === '/' && src[i + 1] === '*') {
        const e = src.indexOf('*/', i + 2);
        i = e < 0 ? src.length : e + 2;
        continue;
      }
      if (/[A-Za-z0-9_$:@.-]/.test(c)) {
        const s = i;
        while (i < src.length && /[A-Za-z0-9_$:@.-]/.test(src[i]!)) i++;
        push(f.named ? 'attrname' : 'tagname', s, i, 'tag');
        f.named = true;
        continue;
      }
      // Anything else inside a tag: give up on this tag rather than loop.
      push('punct', i, i + 1, 'tag');
      i++;
      continue;
    }

    if (f.t === 'children') {
      if (c === '<') {
        if (src[i + 1] === '/') { closeTag(); continue; }
        if (isIdStart(src[i + 1] ?? '') || src[i + 1] === '>') { openTag('children'); continue; }
      }
      if (c === '{') {
        push('punct', i, i + 1, 'children');
        i++;
        stack.push({ t: 'code', paren: 0 });
        continue;
      }
      if (c === '@') {
        const rest = src.slice(i, i + 12);
        const m = DIRECTIVES.exec(rest);
        if (m) {
          push('at', i, i + 1, 'children');
          push('ident', i + 1, i + m[0].length, 'code');
          i += m[0].length;
          stack.push({ t: 'dirhead', paren: 0 });
          continue;
        }
        if (src[i + 1] === '{') {
          push('at', i, i + 1, 'children');
          i++;
          continue;
        }
      }
      // JSX text up to the next "<", "{" or directive "@".
      const s = i;
      while (i < src.length) {
        const d = src[i]!;
        if (d === '<' && (src[i + 1] === '/' || isIdStart(src[i + 1] ?? '') || src[i + 1] === '>')) break;
        if (d === '{') break;
        if (d === '@' && (src[i + 1] === '{' || DIRECTIVES.test(src.slice(i, i + 12)))) break;
        i++;
      }
      if (i === s) i++; // lone "<" or "@": consume so the loop always advances
      const text = src.slice(s, i);
      if (text.trim()) push('jsxtext', s, i, 'children');
      continue;
    }

    // Code (a braced block, the file, or a directive head).
    if (isSpace(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') {
      const s = i;
      while (i < src.length && src[i] !== '\n') i++;
      push('comment', s, i, 'code');
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const s = i;
      const e = src.indexOf('*/', i + 2);
      i = e < 0 ? src.length : e + 2;
      push('comment', s, i, 'code');
      continue;
    }
    if (c === '"' || c === "'") { scanString('code'); continue; }
    if (c === '`') {
      const e = skipTemplate(src, i);
      push('tmpl', i, e, 'code');
      i = e;
      continue;
    }
    if (c === '<' && (isIdStart(src[i + 1] ?? '') || src[i + 1] === '>') && jsxMayStart()) {
      openTag('code');
      continue;
    }
    if (c === '/' && !prevIsValue()) {
      // regex literal
      let j = i + 1;
      let inClass = false;
      while (j < src.length && src[j] !== '\n') {
        const d = src[j]!;
        if (d === '\\') j += 2;
        else if (d === '[') { inClass = true; j++; }
        else if (d === ']') { inClass = false; j++; }
        else if (d === '/' && !inClass) break;
        else j++;
      }
      if (src[j] === '/') {
        j++;
        while (j < src.length && isIdPart(src[j]!)) j++;
        push('regex', i, j, 'code');
        i = j;
        continue;
      }
    }
    if (isDigit(c) || (c === '.' && isDigit(src[i + 1] ?? ''))) {
      const s = i;
      if (c === '0' && /[xXbBoO]/.test(src[i + 1] ?? '')) {
        i += 2;
        while (i < src.length && /[0-9a-fA-F_]/.test(src[i]!)) i++;
      } else {
        while (i < src.length && (isDigit(src[i]!) || src[i] === '_')) i++;
        if (src[i] === '.' && isDigit(src[i + 1] ?? '')) {
          i++;
          while (i < src.length && isDigit(src[i]!)) i++;
        }
        if (/[eE]/.test(src[i] ?? '') && /[0-9+-]/.test(src[i + 1] ?? '')) {
          i += 2;
          while (i < src.length && isDigit(src[i]!)) i++;
        }
      }
      if (src[i] === 'n') i++;
      push('num', s, i, 'code');
      continue;
    }
    if (isIdStart(c) || (c === '#' && isIdStart(src[i + 1] ?? ''))) {
      const s = i;
      i++;
      while (i < src.length && isIdPart(src[i]!)) i++;
      push('ident', s, i, 'code');
      continue;
    }
    if (c === '@') {
      push('at', i, i + 1, 'code');
      i++;
      continue;
    }
    if (c === '{') {
      if (f.t === 'dirhead' && f.paren === 0) {
        stack.pop();
      }
      push('punct', i, i + 1, 'code');
      i++;
      stack.push({ t: 'code', paren: 0 });
      continue;
    }
    if (c === '}') {
      push('punct', i, i + 1, 'code');
      i++;
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (c === '(' || c === '[') {
      f.paren++;
      push('punct', i, i + 1, 'code');
      i++;
      continue;
    }
    if (c === ')' || c === ']') {
      f.paren = Math.max(0, f.paren - 1);
      push('punct', i, i + 1, 'code');
      i++;
      continue;
    }
    const p = PUNCTS.find((x) => src.startsWith(x, i));
    const len = p ? p.length : 1;
    push('punct', i, i + len, 'code');
    i += len;
  }
  return out;
}

/** 1-based line and column of an offset. */
export function lineCol(src: string, offset: number): { line: number; col: number } {
  let line = 1;
  let last = -1;
  for (let k = src.indexOf('\n'); k >= 0 && k < offset; k = src.indexOf('\n', k + 1)) {
    line++;
    last = k;
  }
  return { line, col: offset - last };
}

/** Index of the bracket that closes the one at `open` (tokens are comment-free), or -1. */
export function matching(tokens: Token[], open: number): number {
  const o = tokens[open]!.text;
  const pair = o === '(' ? ')' : o === '[' ? ']' : o === '{' ? '}' : null;
  if (!pair) return -1;
  let depth = 0;
  for (let k = open; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.kind !== 'punct') continue;
    if (t.text === o) depth++;
    else if (t.text === pair) {
      depth--;
      if (depth === 0) return k;
    }
  }
  return -1;
}
