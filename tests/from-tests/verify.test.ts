import { describe, expect, it } from 'vitest';
import type { DomNode, Observation, ScenarioResult } from '../../src/types.js';
import type { Candidate, Check } from '../../src/from-tests/types.js';
import { canonicalHtml, describeMismatch, verifyCandidate } from '../../src/from-tests/verify.js';

const dom = (text: string): DomNode[] => [{ tag: 'b', attrs: {}, children: [text] }];
const obs = (at: 'mount' | number, text: string, o: Partial<Observation> = {}): Observation => ({ at, dom: dom(text), controls: [], focus: null, spies: [], console: [], errors: [], ...o });
const cand = (checks: Check[]): Candidate => ({ scenario: { name: 't: x', props: {}, steps: [], note: '' }, checks, also: [], source: 'react', testLabel: 'x' });
const chk = (at: 'mount' | number, html: string, o: Partial<Check> = {}): Check => ({ at, dom: html, state: { controls: [], focus: null }, spy: {}, rawEvents: false, ...o });
const result = (observations: Observation[], fatal?: string): ScenarioResult => ({ name: 't: x', observations, ...(fatal ? { fatal } : {}) });

describe('verifyCandidate', () => {
  it('accepts a replay that reproduces the test DOM, controls, focus and spy counts', () => {
    const v = verifyCandidate(result([obs('mount', '0'), obs(0, '1', { spies: [{ name: 'onChange', args: [1] }] })]), cand([chk('mount', '<b>0</b>', { spy: { onChange: 0 } }), chk(0, '<b>1</b>', { spy: { onChange: 1 } })]), 'react');
    expect(v.mismatches).toEqual([]);
    expect(v.compared).toBe(2);
  });
  it('rejects a different DOM', () => {
    const v = verifyCandidate(result([obs('mount', '0'), obs(0, '2')]), cand([chk('mount', '<b>0</b>'), chk(0, '<b>1</b>')]), 'react');
    expect(v.mismatches).toHaveLength(1);
    expect(v.mismatches[0]).toMatchObject({ at: 0, kind: 'dom' });
    expect(describeMismatch(v.mismatches[0]!)).toMatch(/dom differs at 0/);
  });
  it('rejects a spy that was called a different number of times (the fireEvent.keyDown(Enter) shape)', () => {
    const v = verifyCandidate(result([obs('mount', '0'), obs(0, '0', { spies: [{ name: 'onSubmit', args: [] }] })]), cand([chk('mount', '<b>0</b>'), chk(0, '<b>0</b>', { spy: { onSubmit: 0 } })]), 'react');
    expect(v.mismatches[0]).toMatchObject({ kind: 'spy', expected: '0', got: '1' });
  });
  it('rejects different control values, ignores a caret-only difference', () => {
    const c = (value: string, selection?: [number, number]) => [{ path: 'input', value, ...(selection ? { selection } : {}) }];
    const bad = verifyCandidate(result([obs('mount', '0', { controls: c('abcdefghijklmnopqrstuvwxyz') })]), cand([chk('mount', '<b>0</b>', { state: { controls: c('abcdefghijklmnopqrst'), focus: null } })]), 'react');
    expect(bad.mismatches[0]!.kind).toBe('controls');
    const caret = verifyCandidate(result([obs('mount', '0', { controls: c('a', [1, 1]) })]), cand([chk('mount', '<b>0</b>', { state: { controls: c('a', [0, 0]), focus: null } })]), 'react');
    expect(caret.mismatches).toEqual([]);
    expect(caret.selectionOnly).toBe(1);
  });
  it('a focus difference after fireEvent/trigger is counted, not rejected; after user-event it rejects', () => {
    const o = result([obs('mount', '0'), obs(0, '0', { focus: 'button' })]);
    const fe = verifyCandidate(o, cand([chk('mount', '<b>0</b>'), chk(0, '<b>0</b>', { rawEvents: true })]), 'react');
    expect(fe.mismatches).toEqual([]);
    expect(fe.focusExpected).toBe(1);
    const ue = verifyCandidate(o, cand([chk('mount', '<b>0</b>'), chk(0, '<b>0</b>', { rawEvents: false })]), 'react');
    expect(ue.mismatches[0]!.kind).toBe('focus');
  });
  it('rejects a replay that did not complete, or lacks an observation', () => {
    expect(verifyCandidate(result([], 'timeout'), cand([chk('mount', '<b>0</b>')]), 'react').mismatches[0]!.kind).toBe('incomplete');
    expect(verifyCandidate(result([obs('mount', '0')]), cand([chk('mount', '<b>0</b>'), chk(0, '<b>1</b>')]), 'react').mismatches[0]!.kind).toBe('incomplete');
  });
  it('normalizes the test HTML like the runner does (vue residue is dropped)', () => {
    expect(canonicalHtml('<div data-v-1a2b3c4d="" class="x"> hi </div>', 'vue')).toBe(canonicalHtml('<div class="x"> hi </div>', 'vue'));
    expect(canonicalHtml('<div data-v-1a2b3c4d="" class="x"></div>', 'vue')).not.toContain('data-v');
    expect(canonicalHtml('<div data-v-1a2b3c4d="" class="x"></div>', 'react')).toContain('data-v');
  });
});
