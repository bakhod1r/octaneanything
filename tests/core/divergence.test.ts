// Named accepted divergence textarea-initial-caret (docs/decisions.md #12): a precise matcher, off by default.
import { describe, expect, it } from 'vitest';
import { DIVERGENCE_NAMES, diffScenarioDetailed, textareaInitialCaret } from '../../src/diff.js';
import { UsageError, validateAcceptDivergences } from '../../src/unit.js';
import type { ControlState, Observation, ScenarioResult, UnitConfig } from '../../src/types.js';

const TA = 'section > textarea';
const ctl = (value: string, selection?: [number, number], path = TA): ControlState => ({ path, value, disabled: false, ...(selection ? { selection } : {}) });
const obs = (at: Observation['at'], step: string | undefined, controls: ControlState[], focus: string | null = null): Observation => ({ at, ...(step ? { step } : {}), dom: [], controls, focus, spies: [], console: [], errors: [] });
const res = (...o: Observation[]): ScenarioResult => ({ name: 's', observations: o });
const ACCEPT = { accept: ['textarea-initial-caret'] as const };

/** mount, then step 0 (focus keydown by default) with the given selections. */
function pair(eSel: [number, number] | undefined, gSel: [number, number] | undefined, eVal = 'Hi ', gVal = 'Hi ', step = 'keydown Backspace role=textbox name="Bio"') {
  return {
    e: res(obs('mount', undefined, [ctl(eVal)]), obs(0, step, [ctl(eVal, eSel)], TA)),
    g: res(obs('mount', undefined, [ctl(gVal)]), obs(0, step, [ctl(gVal, gSel)], TA)),
  };
}

describe('textarea-initial-caret', () => {
  it('accepts exactly [0,0] versus [n,n] with equal values and counts it', () => {
    const { e, g } = pair([0, 0], [3, 3]);
    const r = diffScenarioDetailed(e, g, ACCEPT);
    expect(r.first).toBeNull();
    expect(r.divergences).toHaveLength(1);
    expect(r.divergences[0]).toMatchObject({ where: `${TA}: selection`, divergence: 'textarea-initial-caret' });
  });
  it('is refused when not opted in, and says which option would cover it', () => {
    const { e, g } = pair([0, 0], [3, 3]);
    const r = diffScenarioDetailed(e, g);
    expect(r.first?.where).toBe(`${TA}: selection`);
    expect(r.coveredBy).toEqual(['textarea-initial-caret']);
  });
  it('refuses a caret elsewhere', () => {
    for (const [a, b] of [[[1, 1], [3, 3]], [[0, 0], [2, 2]], [[0, 0], [0, 3]], [[0, 0], [0, 0]]] as [[number, number], [number, number]][]) {
      const { e, g } = pair(a, b);
      const r = diffScenarioDetailed(e, g, ACCEPT);
      expect(r.divergences, `${a} ${b}`).toHaveLength(0);
      if (a[0] !== b[0] || a[1] !== b[1]) expect(r.first, `${a} ${b}`).not.toBeNull();
    }
  });
  it('refuses unequal values', () => {
    const { e, g } = pair([0, 0], [4, 4], 'Hi ', 'Hi!!');
    const r = diffScenarioDetailed(e, g, ACCEPT);
    expect(r.first).not.toBeNull();
    expect(r.divergences).toHaveLength(0);
  });
  it('refuses a caret after typing, pasting, clearing or clicking in that textarea', () => {
    for (const step of ['type "x" into role=textbox name="Bio"', 'paste "x" into role=textbox name="Bio"', 'clear role=textbox name="Bio"', 'click role=textbox name="Bio"', 'dblclick role=textbox name="Bio"']) {
      const { e, g } = pair([0, 0], [3, 3], 'Hi ', 'Hi ', step);
      expect(diffScenarioDetailed(e, g, ACCEPT).first, step).not.toBeNull();
    }
  });
  it('still accepts after typing in a different field, and after typing the empty string', () => {
    const e = res(obs('mount', undefined, [ctl('Hi ')]), obs(0, 'type "Bob" into label=Name', [ctl('Hi ')], 'section > input'), obs(1, 'tab', [ctl('Hi ', [0, 0])], TA));
    const g = res(obs('mount', undefined, [ctl('Hi ')]), obs(0, 'type "Bob" into label=Name', [ctl('Hi ')], 'section > input'), obs(1, 'tab', [ctl('Hi ', [3, 3])], TA));
    expect(diffScenarioDetailed(e, g, ACCEPT).first).toBeNull();
    const { e: e2, g: g2 } = pair([0, 0], [3, 3], 'Hi ', 'Hi ', 'type "" into role=textbox name="Bio"');
    expect(diffScenarioDetailed(e2, g2, ACCEPT).first).toBeNull();
  });
  it('still accepts after a click on a button while the textarea keeps focus, but not a click aimed at a textbox', () => {
    const mk = (sel: [number, number], step: string) => res(obs('mount', undefined, [ctl('Hi ')]), obs(0, step, [ctl('Hi ', sel)], TA));
    expect(diffScenarioDetailed(mk([0, 0], 'click role=button name="Add"'), mk([3, 3], 'click role=button name="Add"'), ACCEPT).first).toBeNull();
    expect(diffScenarioDetailed(mk([0, 0], 'click role=textbox name="Bio"'), mk([3, 3], 'click role=textbox name="Bio"'), ACCEPT).first).not.toBeNull();
    expect(diffScenarioDetailed(mk([0, 0], 'click css=textarea'), mk([3, 3], 'click css=textarea'), ACCEPT).first).not.toBeNull();
  });
  it('refuses once the textarea value changed in an earlier step (other than by rerender)', () => {
    const e = res(obs('mount', undefined, [ctl('Hi ')]), obs(0, 'click role=button name="Go"', [ctl('Hi there')]), obs(1, 'tab', [ctl('Hi there', [0, 0])], TA));
    const g = res(obs('mount', undefined, [ctl('Hi ')]), obs(0, 'click role=button name="Go"', [ctl('Hi there')]), obs(1, 'tab', [ctl('Hi there', [8, 8])], TA));
    expect(diffScenarioDetailed(e, g, ACCEPT).first).not.toBeNull();
    const e2 = res(obs('mount', undefined, [ctl('Hi ')]), obs(0, 'rerender {}', [ctl('Hi there')]), obs(1, 'tab', [ctl('Hi there', [0, 0])], TA));
    const g2 = res(obs('mount', undefined, [ctl('Hi ')]), obs(0, 'rerender {}', [ctl('Hi there')]), obs(1, 'tab', [ctl('Hi there', [8, 8])], TA));
    expect(diffScenarioDetailed(e2, g2, ACCEPT).first).toBeNull();
  });
  it('refuses a non-textarea (an input) with the same carets', () => {
    const input = 'section > input';
    const e = res(obs('mount', undefined, []), obs(0, 'tab', [ctl('Hi ', [0, 0], input)], input));
    const g = res(obs('mount', undefined, []), obs(0, 'tab', [ctl('Hi ', [3, 3], input)], input));
    expect(diffScenarioDetailed(e, g, ACCEPT).first?.where).toBe(`${input}: selection`);
    expect(textareaInitialCaret(e.observations, g.observations, 1, `${input}: selection`)).toBe(false);
    // a class or id that merely contains "textarea" in an earlier segment does not make it one
    expect(textareaInitialCaret(e.observations, g.observations, 1, 'div.textarea > input: selection')).toBe(false);
  });
  it('does not hide any other difference in the same observation', () => {
    const { e, g } = pair([0, 0], [3, 3]);
    g.observations[1]!.focus = null;
    const r = diffScenarioDetailed(e, g, ACCEPT);
    expect(r.first?.where).toBe('focus');
    expect(r.divergences).toHaveLength(1);
  });
});

describe('unit.json "acceptDivergences"', () => {
  const cfg = (v: unknown) => ({ acceptDivergences: v }) as unknown as UnitConfig;
  it('accepts valid names and rejects unknown names listing the valid ones', () => {
    expect(() => validateAcceptDivergences(cfg(['textarea-initial-caret']), 'unit.json')).not.toThrow();
    expect(() => validateAcceptDivergences(cfg(undefined), 'unit.json')).not.toThrow();
    expect(() => validateAcceptDivergences(cfg(['nope']), 'unit.json')).toThrow(UsageError);
    expect(() => validateAcceptDivergences(cfg(['nope']), 'unit.json')).toThrow(new RegExp(`valid: ${DIVERGENCE_NAMES.join(', ')}`));
    expect(() => validateAcceptDivergences(cfg('textarea-initial-caret'), 'unit.json')).toThrow(UsageError);
  });
});
