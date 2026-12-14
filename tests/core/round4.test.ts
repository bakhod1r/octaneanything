import { afterEach, describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { boundaryEntries, numericLiterals, passThroughProps, rng, scenarioPerturbable, valuePerturbable } from '../../src/fuzz.js';
import { acceptsRestProps } from '../../src/props.js';
import { normalizeChildren, scanIds, setResidue } from '../../src/normalize.js';
import { REACT_GENERATED_ID } from '../../src/adapters/react.js';
import { OCTANE_GENERATED_ID } from '../../src/runner/run.js';

describe('perturbable', () => {
  it('spies without returns, empty lists and empty objects are not perturbable', () => {
    expect(valuePerturbable({ onKey: { $spy: 'onKey' } })).toBe(false);
    expect(valuePerturbable({ onKey: { $spy: 'k', returns: 3 } })).toBe(true);
    expect(valuePerturbable({ items: [] })).toBe(false);
    expect(valuePerturbable({ n: 1 })).toBe(true);
    expect(scenarioPerturbable({ name: 'a', props: { f: { $spy: 'f' } }, steps: [] })).toBe(false);
    expect(scenarioPerturbable({ name: 'a', props: { f: { $spy: 'f' } }, steps: [{ do: 'rerender', props: { n: 1 } }] })).toBe(true);
    expect(scenarioPerturbable({ name: 'a', props: {}, steps: [{ do: 'advance', ms: 5 }] })).toBe(false);
    expect(scenarioPerturbable({ name: 'a', props: {}, steps: [{ do: 'advance', ms: 5 }] }, true)).toBe(true);
  });
});

describe('boundaries', () => {
  const base = [{ name: 'm', props: { count: 1, max: 99 }, steps: [] }, { name: 'x', props: { count: 5, max: 9 }, steps: [] }];
  it('numeric literals of the source', () => {
    expect(numericLiterals('if (max === 7 || a.b1 > 3.5) x[2]')).toEqual([7, 3.5, 2]);
  });
  it('pairs equal and one apart come out, deterministically per seed, and nothing for non-numeric props', () => {
    const e = boundaryEntries(rng(1), base, [7]);
    expect(e.some((x) => x.patch.count === 99 && x.patch.max === 99)).toBe(true);
    expect(e.some((x) => x.patch.count === 100 && x.patch.max === 99)).toBe(true);
    expect(e.some((x) => x.patch.max === 7)).toBe(true);
    expect(JSON.stringify(boundaryEntries(rng(1), base, [7]))).toBe(JSON.stringify(e));
    expect(boundaryEntries(rng(1), [{ name: 's', props: { a: 'x' }, steps: [] }], [7])).toEqual([]);
  });
  it('pass-through props are drawn from the host attribute set', () => {
    const p = passThroughProps(rng(3));
    expect(Object.keys(p).length).toBeGreaterThan(0);
    for (const k of Object.keys(p)) expect(['onClick', 'disabled', 'aria-label', 'data-x', 'title', 'id', 'className']).toContain(k);
  });
});

describe('acceptsRestProps', () => {
  it('detects rest destructuring, host attribute types, open records and whole-props spreads', () => {
    expect(acceptsRestProps('export function B({ v, ...rest }: { v?: string }) { return <button {...rest} /> }', 'react', 'B').rest).toBe(true);
    expect(acceptsRestProps("export function B(p: { v?: string } & ButtonHTMLAttributes<HTMLButtonElement>) { return null }", 'react', 'B').rest).toBe(true);
    expect(acceptsRestProps('interface P extends React.HTMLAttributes<HTMLDivElement> { v?: string }\nexport function B(p: P) { return null }', 'react', 'B').rest).toBe(true);
    expect(acceptsRestProps('export function B(props: { v?: string }) { return <i {...props} /> }', 'react', 'B').rest).toBe(true);
    expect(acceptsRestProps('export function B({ v }: { v?: string }) { return <i>{v}</i> }', 'react', 'B').rest).toBe(false);
    // Rest collected in the body from the props parameter.
    expect(acceptsRestProps('export function W(props: P) {\n  const { a, ...rootProps } = props;\n  return <div {...rootProps}>{a}</div>;\n}', 'react', 'W').rest).toBe(true);
    expect(acceptsRestProps('export const W = (props: P) => {\n  const { a = {}, b, ...others } = props\n  return <div {...others} />\n}', 'react', 'W').rest).toBe(true);
    expect(acceptsRestProps('export function W(props: P) {\n  const { a, b } = props;\n  return <div>{a}</div>;\n}', 'react', 'W').rest).toBe(false);
    expect(acceptsRestProps('export function W(props: P) {\n  const { a, ...r } = other;\n  return <div>{props.a}</div>;\n}', 'react', 'W').rest).toBe(false);
    expect(acceptsRestProps('<script>let { a, ...rest } = $props();</script>', 'svelte', 'default').rest).toBe(true);
  });
});

describe('generated ids', () => {
  afterEach(() => setResidue(undefined));
  const html = (id: string) => `<label for="${id}">L</label><input id="${id}" aria-describedby="${id}-hint other"><p id="${id}-hint"></p><i id="mine"></i>`;
  const norm = (h: string, ids: string) => {
    setResidue({ generatedIds: [ids] });
    const d = new JSDOM(`<body><div id="r">${h}</div></body>`).window.document;
    scanIds([d.documentElement]);
    return JSON.stringify(normalizeChildren(d.getElementById('r')! as never));
  };
  it('React and Octane generated ids normalize to the same tokens; author ids stay literal', () => {
    const a = norm(html('_r_0_'), REACT_GENERATED_ID);
    const b = norm(html(':r0-in-0:'), OCTANE_GENERATED_ID);
    expect(a).toBe(b);
    expect(a).toContain('"mine"');
    expect(a).toContain('id1');
  });
  it('a broken association stays different', () => {
    const ok = norm(html('_r_0_'), REACT_GENERATED_ID);
    const broken = norm(html(':r0-in-0:').replace('for=":r0-in-0:"', 'for=":r1-in-0:"'), OCTANE_GENERATED_ID);
    expect(broken).not.toBe(ok);
    const literal = norm(html(':r0-in-0:').replace('id="mine"', 'id="yours"'), OCTANE_GENERATED_ID);
    expect(literal).not.toBe(ok);
  });
});
