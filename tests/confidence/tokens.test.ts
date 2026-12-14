import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { lineCol, matching, tokenize } from '../../src/confidence/tokens.js';

const texts = (src: string, kind?: string) => tokenize(src).filter((t) => !kind || t.kind === kind).map((t) => t.text);

describe('tokenizer', () => {
  it('keeps strings, templates, comments and regexes whole', () => {
    const src = "const a = 'x > y'; // b > c\nconst t = `${a > 1 ? '}' : 2} > z`; /* d > e */ const r = /a>b/g;";
    const toks = tokenize(src);
    expect(toks.filter((t) => t.kind === 'str').map((t) => t.text)).toEqual(["'x > y'", "'}'"].slice(0, 1));
    expect(toks.filter((t) => t.kind === 'tmpl')).toHaveLength(1);
    expect(toks.filter((t) => t.kind === 'comment').map((t) => t.text)).toEqual(['// b > c', '/* d > e */']);
    expect(toks.filter((t) => t.kind === 'regex').map((t) => t.text)).toEqual(['/a>b/g']);
    expect(toks.filter((t) => t.kind === 'punct' && t.text === '>')).toHaveLength(0);
  });

  it('offsets are exact', () => {
    const src = "let x = a >= 10;\nfoo('é');";
    for (const t of tokenize(src)) expect(src.slice(t.start, t.end)).toBe(t.text);
  });

  it('JSX tag punctuation is not a comparison, and JSX text is not code', () => {
    const src = `export function C() @{
  <p class="note">That's > "a lot" // not a comment</p>
}`;
    const toks = tokenize(src);
    expect(toks.filter((t) => t.kind === 'jsxtext').map((t) => t.text)).toEqual([`That's > "a lot" // not a comment`]);
    expect(toks.filter((t) => t.kind === 'str').map((t) => t.text)).toEqual(['"note"']);
    expect(toks.filter((t) => t.kind === 'punct' && t.text === '>')).toHaveLength(0);
    expect(toks.filter((t) => t.kind === 'comment')).toHaveLength(0);
    expect(toks.find((t) => t.kind === 'attrname')!.text).toBe('class');
    expect(toks.filter((t) => t.kind === 'tagname').map((t) => t.text)).toEqual(['p', 'p']);
  });

  it('a comparison with spaces stays a comparison; a generic is not a tag', () => {
    const toks = tokenize('const [a] = useState<string | null>(null); const b = x < y && y > 2;');
    expect(toks.filter((t) => t.kind === 'tagpunct')).toHaveLength(0);
    expect(toks.filter((t) => t.kind === 'punct' && (t.text === '<' || t.text === '>'))).toHaveLength(4);
  });

  it('expression containers and directives return to JSX correctly', () => {
    const src = `function C() @{
  <div>
    <button onClick={() => set(count + step)}>{label + ': ' + count}</button>
    @if (count > 3) {
      <p>Big</p>
    } @else {
      <p>Small</p>
    }
    @for (const p of plans; key p) {
      <option value={p}>{p.toUpperCase()}</option>
    }
  </div>
}`;
    const toks = tokenize(src);
    expect(toks.filter((t) => t.kind === 'jsxtext').map((t) => t.text)).toEqual(['Big', 'Small']);
    // @{ (function body), @if, @else, @for
    expect(toks.filter((t) => t.kind === 'at')).toHaveLength(4);
    const gt = toks.filter((t) => t.kind === 'punct' && t.text === '>');
    expect(gt.map((t) => src.slice(t.start - 6, t.end + 2))).toEqual(['count > 3']);
    expect(toks.filter((t) => t.kind === 'tagname').map((t) => t.text)).toEqual(['div', 'button', 'button', 'p', 'p', 'p', 'p', 'option', 'option', 'div']);
  });

  it('fragments and self-closing tags', () => {
    const toks = tokenize('const f = () => <><input value={a} /><br/></>;');
    expect(toks.filter((t) => t.kind === 'tagpunct').map((t) => t.text)).toEqual(['<', '>', '<', '/>', '<', '/>', '</', '>']);
  });

  it('lineCol and matching', () => {
    const src = 'a\n  bc(d, [e])';
    expect(lineCol(src, src.indexOf('bc'))).toEqual({ line: 2, col: 3 });
    const toks = tokenize(src);
    const open = toks.findIndex((t) => t.text === '(');
    expect(toks[matching(toks, open)]!.end).toBe(src.length);
  });

  it('tokenizes every demo port without losing text', () => {
    const dir = path.resolve(import.meta.dirname, '..', '..', 'demo');
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === 'node_modules') continue;
        if (e.isDirectory()) walk(path.join(d, e.name));
        else if (e.name.endsWith('.tsrx')) files.push(path.join(d, e.name));
      }
    };
    walk(dir);
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8');
      const toks = tokenize(src);
      let prev = 0;
      for (const t of toks) {
        expect(t.start).toBeGreaterThanOrEqual(prev);
        expect(src.slice(t.start, t.end)).toBe(t.text);
        prev = t.end;
      }
      // nothing but whitespace between tokens (except JSX text we skipped as blank)
      let gaps = '';
      let at = 0;
      for (const t of toks) {
        gaps += src.slice(at, t.start);
        at = t.end;
      }
      gaps += src.slice(at);
      expect(gaps.trim(), f).toBe('');
    }
  });
});
