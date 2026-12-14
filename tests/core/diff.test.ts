import { describe, expect, it } from 'vitest';
import { diffDom, diffObservation, diffObservationAll, diffScenario, diffScenarioDetailed, formatDifference, isKnown } from '../../src/diff.js';
import type { DomNode, KnownDiff, Observation, ScenarioResult } from '../../src/types.js';

const el = (tag: string, attrs: Record<string, string>, ...children: DomNode[]): DomNode => ({ tag, attrs, children });
const obs = (over: Partial<Observation> = {}): Observation => ({ at: 'mount', dom: [], controls: [], focus: null, spies: [], console: [], errors: [], ...over });

describe('diffDom', () => {
  it('reports a text difference with a path', () => {
    const a = [el('div', { class: 'box' }, el('button', {}, 'Count: 2'))];
    const b = [el('div', { class: 'box' }, el('button', {}, 'Count: 1'))];
    expect(diffDom(a, b)).toEqual({ where: 'div.box > button: text', expected: '"Count: 2"', got: '"Count: 1"' });
  });
  it('reports attributes, missing and extra children', () => {
    expect(diffDom([el('a', { href: 'x' })], [el('a', {})])).toMatchObject({ where: 'a: attribute href', expected: '"x"', got: '(none)' });
    expect(diffDom([el('ul', {}, el('li', {}, 'a'), el('li', {}, 'b'))], [el('ul', {}, el('li', {}, 'a'))])).toMatchObject({ where: 'ul', got: 'missing' });
    expect(diffDom([], [el('p', {}, 'x')])?.got).toMatch(/^extra <p>x<\/p>/);
  });
  it('numbers repeated siblings', () => {
    const a = [el('ul', {}, el('li', {}, 'a'), el('li', {}, 'b'))];
    const b = [el('ul', {}, el('li', {}, 'a'), el('li', {}, 'c'))];
    expect(diffDom(a, b)?.where).toBe('ul > li:nth(1): text');
  });
  it('equal trees have no difference', () => {
    const t = [el('p', { id: 'x' }, 'hi')];
    expect(diffDom(t, JSON.parse(JSON.stringify(t)))).toBeNull();
  });
});

describe('diffObservation', () => {
  it('checks missing targets, errors, controls, focus, spies, console, title in turn', () => {
    expect(diffObservation(obs(), obs({ missingTarget: 'role=button' }))?.where).toBe('target');
    expect(diffObservation(obs(), obs({ errors: ['Error: x'] }))?.where).toBe('errors');
    expect(diffObservation(obs({ controls: [{ path: 'input', value: 'a' }] }), obs({ controls: [{ path: 'input', value: 'b' }] }))?.where).toBe('input: value');
    expect(diffObservation(obs({ focus: 'button' }), obs())?.where).toBe('focus');
    const d = diffObservation(obs({ spies: [{ name: 'onSave', args: [1] }] }), obs());
    expect(d).toEqual({ where: 'spy call 0', expected: 'onSave(1)', got: 'no call' });
    expect(diffObservation(obs({ console: [{ level: 'warn', text: 'x' }] }), obs())?.where).toBe('console');
    expect(diffObservation(obs({ title: 'a' }), obs())?.where).toBe('document.title');
  });
  it('honours ignored channels', () => {
    expect(diffObservation(obs({ focus: 'button' }), obs(), { ignore: ['focus'] })).toBeNull();
  });
});

const run = (o: Observation[], fatal?: string): ScenarioResult => (fatal ? { name: 's', observations: o, fatal } : { name: 's', observations: o });

describe('diffScenario', () => {
  const _run = (o: Observation[], fatal?: string): ScenarioResult => (fatal ? { name: 's', observations: o, fatal } : { name: 's', observations: o });
  it('points at the step and formats it', () => {
    const d = diffScenario(run([obs(), obs({ at: 0, step: 'click x', dom: ['a'] })]), run([obs(), obs({ at: 0, step: 'click x', dom: ['b'] })]))!;
    expect(d).toMatchObject({ scenario: 's', at: 0, step: 'click x' });
    expect(formatDifference(d)).toBe('- s, after step 0 (click x)\n  (root): text: expected "a", got "b"');
  });
  it('reports a port that crashes', () => {
    expect(diffScenario(run([obs()]), run([], 'Error: boom'))?.got).toBe('Error: boom');
  });
  it('matches known differences by scenario, step and exact path', () => {
    const d = { scenario: 's', at: 0 as const, where: 'focus', expected: 'a', got: 'b' };
    expect(isKnown(d, [{ scenario: 's', at: 0, path: 'focus', reason: 'r' }])).toBe(true);
    expect(isKnown(d, [{ scenario: 's', at: 1, path: 'focus', reason: 'r' }])).toBe(false);
    expect(isKnown(d, [{ scenario: 's', at: 0, path: 'other', reason: 'r' }])).toBe(false);
    // An entry without a path accepts nothing.
    expect(isKnown(d, [{ scenario: 's', at: 0, reason: 'r' } as unknown as KnownDiff])).toBe(false);
    // Fuzz cases have no recorded name: the entry must be pinned to the same difference (path + expected + got).
    expect(isKnown({ ...d, scenario: 'fuzz-1' }, [{ scenario: 's', at: 0, path: 'focus', reason: 'r' }], true)).toBe(false);
    expect(isKnown({ ...d, scenario: 'fuzz-1' }, [{ scenario: 's', at: 0, path: 'focus', reason: 'r', expected: 'a', got: 'b' }], true)).toBe(true);
    expect(isKnown({ ...d, scenario: 'fuzz-1', got: 'c' }, [{ scenario: 's', at: 0, path: 'focus', reason: 'r', expected: 'a', got: 'b' }], true)).toBe(false);
  });
  it('compares attributes and children after a changed tag (a known tag change hides nothing else)', () => {
    const e = [{ tag: 'div', attrs: { id: 'a' }, children: ['x'] }];
    const g = [{ tag: 'section', attrs: { id: 'b' }, children: ['y'] }];
    const all = diffObservationAll(obs({ dom: e }), obs({ dom: g })).map((x) => x.where);
    expect(all).toEqual(['div#a', 'div#a: attribute id', 'div#a: text']);
  });
  it('keeps comparing after an accepted difference', () => {
    const e = run([obs({ dom: [el('div', { 'data-x': '1' }, 'a')] }), obs({ at: 0, dom: [el('div', {}, 'b')] })]);
    const g = run([obs({ dom: [el('div', {}, 'a')] }), obs({ at: 0, dom: [el('div', {}, 'c')] })]);
    const r = diffScenarioDetailed(e, g, { known: [{ scenario: 's', at: 'mount', path: 'div: attribute data-x', reason: 'r' }] });
    expect(r.accepted).toHaveLength(1);
    expect(r.first).toMatchObject({ at: 0, where: 'div: text' });
  });
  it('compares pending timers, outside content, head and new control fields', () => {
    expect(diffScenario({ name: 's', observations: [obs()], pendingTimers: 1 }, { name: 's', observations: [obs()] })?.where).toBe('timers pending after unmount');
    expect(diffObservation(obs({ outside: [el('div', { role: 'dialog' }, 'x')] }), obs())?.where).toBe('(outside the component)');
    expect(diffObservation(obs({ head: [el('meta', { name: 'a' })] }), obs())?.where).toBe('(document head)');
    expect(diffObservation(obs({ controls: [{ path: 'input', checked: false, indeterminate: true }] }), obs({ controls: [{ path: 'input', checked: false }] }))?.where).toBe('input: indeterminate');
  });
  it('a channel can be switched off (selftest mutation check)', () => {
    expect(diffObservation(obs({ title: 'a' }), obs(), { disable: ['title'] })).toBeNull();
    expect(diffObservation(obs({ focus: 'x' }), obs(), { disable: ['title'] })?.where).toBe('focus');
  });
});
