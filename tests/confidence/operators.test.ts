import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applySite, enumerate, OPERATORS, operatorNames, type Candidate, type Operator } from '../../src/confidence/operators.js';
import { compileSource } from '../../src/confidence/run.js';
import { loadOctaneCompiler } from '../../src/adapters/octane.js';
import { lineCol } from '../../src/confidence/tokens.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const op = (name: string): Operator => OPERATORS.find((o) => o.name === name)!;
const run = (name: string, src: string): Candidate[] => enumerate(src, [op(name)]);
const mutate = (name: string, src: string): string[] => run(name, src).map((c) => applySite(src, c));
const wrap = (body: string) => `export function C() @{\n${body}\n}\n`;

describe('operator table', () => {
  it('has unique names and a summary each', () => {
    const names = operatorNames();
    expect(new Set(names).size).toBe(names.length);
    for (const o of OPERATORS) expect(o.summary.length).toBeGreaterThan(5);
    expect(names).toEqual(expect.arrayContaining(['relational', 'boundary', 'handler-removal', 'handler-noop', 'state-update-removal', 'attr-removal', 'key-change', 'deps-empty', 'if-true', 'if-false', 'ternary-then', 'ternary-else']));
  });
});

describe('relational and boundary', () => {
  it('flips spaced comparisons and equality exactly', () => {
    const src = wrap('const a = x > 1; const b = x <= 2; const c = x === y; const d = x != y;');
    expect(mutate('relational', src).map((m) => m.split('\n')[1])).toEqual([
      'const a = x >= 1; const b = x <= 2; const c = x === y; const d = x != y;',
      'const a = x > 1; const b = x < 2; const c = x === y; const d = x != y;',
      'const a = x > 1; const b = x <= 2; const c = x !== y; const d = x != y;',
      'const a = x > 1; const b = x <= 2; const c = x === y; const d = x == y;',
    ]);
  });

  it('leaves generics, JSX tags, arrows and text alone', () => {
    const src = wrap('const [s] = useState<string | null>(null);\nconst f = (a) => a;\n<p class="x">a > b</p>');
    expect(run('relational', src)).toEqual([]);
  });

  it('boundary changes a number next to a comparison by one each way', () => {
    const src = wrap('const a = n > 0;');
    expect(mutate('boundary', src).map((m) => m.split('\n')[1])).toEqual(['const a = n > 1;', 'const a = n > -1;']);
    expect(run('boundary', src).map((c) => c.description)).toEqual(['0 becomes 1', '0 becomes -1']);
  });

  it('numeric changes other literals and skips member numbers inside strings and comments', () => {
    const src = wrap("const a = list[0]; const s = 'v 7'; // 9\nconst t = `8`;");
    expect(mutate('numeric', src).map((m) => m.split('\n')[1])).toEqual(["const a = list[1]; const s = 'v 7'; // 9"]);
  });
});

describe('boolean operators', () => {
  it('flips true/false, && / ||, and removes unary !', () => {
    expect(mutate('boolean-literal', wrap('const a = true; const o = { true: 1 };')).map((m) => m.split('\n')[1])).toEqual(['const a = false; const o = { true: 1 };']);
    expect(mutate('logical', wrap('const a = p && q || r;')).map((m) => m.split('\n')[1])).toEqual(['const a = p || q || r;', 'const a = p && q && r;']);
    expect(mutate('negation-removal', wrap('const a = !p; const b = p != q; const c = x!.y;')).map((m) => m.split('\n')[1])).toEqual(['const a = p; const b = p != q; const c = x!.y;']);
  });
});

describe('arithmetic', () => {
  it('flips spaced binary operators only', () => {
    const src = wrap("const a = b + c; const d = e * f; const s = 'x + y'; const u = +g; const i = k++; const j = m - -n;");
    const out = mutate('arithmetic', src).map((m) => m.split('\n')[1]);
    expect(out[0]).toBe("const a = b - c; const d = e * f; const s = 'x + y'; const u = +g; const i = k++; const j = m - -n;");
    expect(out[1]).toBe("const a = b + c; const d = e / f; const s = 'x + y'; const u = +g; const i = k++; const j = m - -n;");
    expect(out[2]).toBe("const a = b + c; const d = e * f; const s = 'x + y'; const u = +g; const i = k++; const j = m + -n;");
    expect(out).toHaveLength(3);
  });
});

describe('strings', () => {
  it('empties and changes non-empty strings; skips imports, attribute names, comments, JSX text, unions', () => {
    const src = `import { useState } from 'octane';\nimport x from "./x.js";\ntype K = 'a' | 'b';\nexport function C() @{\n  const s = 'hello'; // 'in comment'\n  const e = '';\n  <p title="t1" class="c">'quoted' text "too"</p>\n}\n`;
    const empties = run('string-empty', src);
    expect(empties.map((c) => c.description)).toEqual(['"hello" becomes ""', '"t1" becomes ""', '"c" becomes ""']);
    expect(applySite(src, empties[0]!)).toContain("const s = '';");
    expect(applySite(src, empties[1]!)).toContain('title="" class="c"');
    const changed = run('string-change', src).map((c) => applySite(src, c));
    expect(changed[0]).toContain("const s = 'hellox';");
    expect(changed).toHaveLength(3);
    for (const m of [...empties.map((c) => applySite(src, c)), ...changed]) {
      expect(m).toContain("from 'octane'");
      expect(m).toContain('from "./x.js"');
      expect(m).toContain("'quoted' text \"too\"");
      expect(m).toContain("// 'in comment'");
      expect(m).toContain("type K = 'a' | 'b'");
    }
  });
});

describe('conditions', () => {
  it('@if and if conditions become true / false', () => {
    const src = wrap('if (a > b) { x(); }\n<div>\n@if (count > 3) {\n<p>Big</p>\n}\n</div>');
    const t = run('if-true', src);
    expect(t.map((c) => c.replacement)).toEqual(['true', 'true']);
    expect(applySite(src, t[1]!)).toContain('@if (true) {');
    expect(applySite(src, t[0]!)).toContain('if (true) { x(); }');
    expect(run('if-false', src).map((c) => c.description)).toEqual(['if (a > b) becomes false', '@if (count > 3) becomes false']);
  });

  it('ternary takes one branch, with the extent found at bracket depth 0', () => {
    const src = wrap("<li class={item.done ? 'done' : undefined}>x</li>\nconst z = a && b ? f(1, 2) : g(3);");
    expect(mutate('ternary-then', src).map((m) => m.split('\n').slice(1, 3).join('|'))).toEqual([
      "<li class={('done')}>x</li>|const z = a && b ? f(1, 2) : g(3);",
      "<li class={item.done ? 'done' : undefined}>x</li>|const z = (f(1, 2));",
    ]);
    expect(mutate('ternary-else', src)[1]!.split('\n')[2]).toBe('const z = (g(3));');
  });

  it('does not treat optional chaining, optional params or typed props as ternaries', () => {
    expect(run('ternary-then', wrap('const a = b?.c; function f(x?: number) {}'))).toEqual([]);
  });
});

describe('handlers and state', () => {
  const src = `export function C() @{
  const [n, setN] = useState(0);
  function go() {
    setN(n + 1);
    onDone?.(n);
    if (n) return;
  }
  <button class="b" onClick={() => setN(n + 1)} disabled={n > 3}>Add</button>
  <input onInput={(e) => { setN(1); }} value={n} aria-label="Num" />
  <a onClick={go}>go</a>
}
`;
  it('handler-removal removes the whole attribute and names the element', () => {
    const cs = run('handler-removal', src);
    expect(cs).toHaveLength(3);
    expect(applySite(src, cs[0]!)).toContain('<button class="b" disabled={n > 3}>Add</button>');
    expect(cs[0]!.suggestion).toBe('no scenario clicks <button> "Add"');
    expect(cs[0]!.description).toBe('onClick handler removed from <button> "Add"');
    expect(applySite(src, cs[1]!)).toContain('<input value={n} aria-label="Num" />');
    expect(cs[1]!.suggestion).toContain('types into or changes <input> ("Num")');
  });

  it('handler-noop empties the arrow body, or replaces a reference', () => {
    const out = mutate('handler-noop', src);
    expect(out[0]).toContain('onClick={() => {}} disabled');
    expect(out[1]).toContain('onInput={(e) => {}}');
    expect(out[2]).toContain('<a onClick={() => {}}>go</a>');
  });

  it('state-update-removal and callback-removal remove call statements and arrow bodies', () => {
    const s = mutate('state-update-removal', src);
    expect(s[0]).toMatch(/function go\(\) \{\n\s*\n\s*onDone/);
    expect(s[1]).toContain('onClick={() => {}} disabled');
    expect(s[2]).toContain('onInput={(e) => {  }}');
    const c = mutate('callback-removal', src);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatch(/setN\(n \+ 1\);\n\s*\n\s*if/);
  });

  it('return-removal and attr-removal', () => {
    expect(mutate('return-removal', src)[0]).toContain('if (n) \n');
    const a = run('attr-removal', src);
    expect(a.map((c) => c.description)).toEqual([
      'class attribute removed from <button> "Add"',
      'disabled attribute removed from <button> "Add"',
      'value attribute removed from <input> ("Num")',
      'aria-label attribute removed from <input> ("Num")',
    ]);
    expect(applySite(src, a[1]!)).toContain('<button class="b" onClick={() => setN(n + 1)}>Add</button>');
  });
});

describe('keys and dependency arrays', () => {
  it('key-change replaces the @for key expression', () => {
    const src = wrap('<ul>\n@for (const item of items; key item.id) {\n<li>{item.name}</li>\n}\n</ul>');
    const [c] = run('key-change', src);
    expect(applySite(src, c!)).toContain('@for (const item of items; key 0) {');
    expect(c!.description).toBe('list key "item.id" becomes 0');
  });

  it('deps-empty empties the last array argument of effect hooks only', () => {
    const src = wrap('useEffect(() => { go(a, b); }, [a, b]);\nconst m = useMemo(() => [a, b], [a]);\nuseEffect(() => {}, []);\nuseEffect(() => {});\nfoo(() => 1, [z]);');
    const out = mutate('deps-empty', src).map((m) => m.split('\n').slice(1, 3));
    expect(out).toHaveLength(2);
    expect(out[0]![0]).toBe('useEffect(() => { go(a, b); }, []);');
    expect(out[1]![1]).toBe('const m = useMemo(() => [a, b], []);');
  });
});

describe('positions and ordering', () => {
  it('candidates come operator by operator, then by source position', () => {
    const src = wrap('const a = x > 1 && y > 2;');
    const cs = enumerate(src);
    const ops = cs.map((c) => c.operator);
    expect(ops.indexOf('relational')).toBeLessThan(ops.indexOf('boundary'));
    const rel = cs.filter((c) => c.operator === 'relational');
    expect(rel[0]!.start).toBeLessThan(rel[1]!.start);
    expect(lineCol(src, rel[0]!.start)).toEqual({ line: 2, col: 13 });
  });
});

describe('every candidate on the demo ports', () => {
  it('stays inside the file and the compiler accepts nearly all of them', async () => {
    const compiler = await loadOctaneCompiler(ROOT);
    let total = 0;
    let invalid = 0;
    for (const f of ['counter/Counter', 'signup-form/SignupForm', 'filter-list/FilterList']) {
      const src = fs.readFileSync(path.join(ROOT, 'demo', `${f}.tsrx`), 'utf8');
      for (const c of enumerate(src)) {
        expect(c.start).toBeGreaterThanOrEqual(0);
        expect(c.end).toBeLessThanOrEqual(src.length);
        total++;
        if (!compileSource(compiler, applySite(src, c), `${f}.tsrx`).ok) invalid++;
      }
    }
    expect(total).toBeGreaterThan(100);
    expect(invalid / total).toBeLessThan(0.1);
  });
});

describe('invalid mutants are discarded', () => {
  it('a candidate that does not compile is reported not-ok with the compiler error', async () => {
    const compiler = await loadOctaneCompiler(ROOT);
    const src = fs.readFileSync(path.join(ROOT, 'demo', 'counter', 'Counter.tsrx'), 'utf8');
    expect(compileSource(compiler, src, 'Counter.tsrx').ok).toBe(true);
    const broken: Operator = { name: 'broken', summary: 'breaks syntax', weight: 1, find: ({ tokens }) => [{ start: tokens[0]!.start, end: tokens[0]!.end, replacement: '))) @{', description: 'x', suggestion: 'x' }] };
    const [c] = enumerate(src, [broken]);
    const r = compileSource(compiler, applySite(src, c!), 'Counter.tsrx');
    expect(r.ok).toBe(false);
    expect(r.reason).toBeTruthy();
  });
});
