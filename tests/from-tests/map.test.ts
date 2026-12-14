import { describe, expect, it } from 'vitest';
import { mapAction } from '../../src/from-tests/map.js';
import type { Action, ElFacts } from '../../src/from-tests/types.js';

const tgt = { target: { label: 'Name' }, how: 'query', from: 'getByLabelText("Name")' };
const el = (o: Partial<ElFacts> = {}): ElFacts => ({ tag: 'input', type: 'text', text: true, multiple: false, focused: false, files: false, ...o });
const fire = (name: string, init: Action['init'] = null, e: Partial<ElFacts> = {}): Action => ({ kind: 'fire', api: `fireEvent.${name}`, name, init, el: el(e), target: tgt });
const user = (name: string, args: unknown[] = [], e: Partial<ElFacts> = {}): Action => ({ kind: 'user', api: `user.${name}`, name, args, el: el(e), target: tgt });
const steps = (a: Action) => {
  const m = mapAction(a);
  if (!m.ok) throw new Error('refused: ' + m.reason);
  return m;
};
const T = tgt.target;

describe('mapping table: fireEvent', () => {
  it('click / dblClick -> approximate click / dblclick, modifiers carried', () => {
    expect(steps(fire('click', null, { tag: 'button' })).steps).toEqual([{ do: 'click', target: T }]);
    expect(steps(fire('click', null)).approx.length).toBe(1);
    expect(steps(fire('click', { shiftKey: true })).steps).toEqual([{ do: 'click', target: T, shift: true }]);
    expect(steps(fire('dblClick')).steps).toEqual([{ do: 'dblclick', target: T }]);
  });
  it('click with button/detail is refused', () => {
    expect(mapAction(fire('click', { button: 2 })).ok).toBe(false);
  });
  it('change on a text field -> clear + type; empty value -> clear only', () => {
    expect(steps(fire('change', { target: { value: 'Ada' } })).steps).toEqual([{ do: 'clear', target: T }, { do: 'type', target: T, text: 'Ada' }]);
    expect(steps(fire('input', { target: { value: '' } })).steps).toEqual([{ do: 'clear', target: T }]);
  });
  it('change on a select -> select; on a checkbox -> check/uncheck; with files -> upload', () => {
    expect(steps(fire('change', { target: { value: 'plus' } }, { tag: 'select', text: false })).steps).toEqual([{ do: 'select', target: T, option: 'plus' }]);
    expect(steps(fire('change', { target: { checked: true } }, { type: 'checkbox', text: false })).steps).toEqual([{ do: 'check', target: T }]);
    expect(steps(fire('change', { target: { checked: false } }, { type: 'checkbox', text: false })).steps).toEqual([{ do: 'uncheck', target: T }]);
    expect(steps(fire('change', { target: { files: [{ name: 'a.txt', type: 'text/plain', size: 3 }] } }, { type: 'file', text: false })).steps).toEqual([{ do: 'upload', target: T, files: [{ name: 'a.txt', type: 'text/plain', size: 3 }] }]);
  });
  it('change on a select without a value, and on a non-field, is refused', () => {
    expect(mapAction(fire('change', {}, { tag: 'select', text: false })).ok).toBe(false);
    expect(mapAction(fire('change', { target: { value: 'x' } }, { tag: 'div', text: false })).ok).toBe(false);
  });
  it('keyDown / keyUp -> keydown / keyup; needs a key', () => {
    expect(steps(fire('keyDown', { key: 'Enter' })).steps).toEqual([{ do: 'keydown', target: T, key: 'Enter' }]);
    expect(steps(fire('keyUp', { key: 'a', ctrlKey: true })).steps).toEqual([{ do: 'keyup', target: T, key: 'a', ctrl: true }]);
    expect(mapAction(fire('keyDown', { code: 'Enter' })).ok).toBe(false);
  });
  it('submit, focus exact; blur only when focused', () => {
    expect(steps(fire('submit')).steps).toEqual([{ do: 'submit', target: T }]);
    expect(steps(fire('focus')).steps).toEqual([{ do: 'focus', target: T }]);
    expect(steps(fire('blur', null, { focused: true })).steps).toEqual([{ do: 'blur', target: T }]);
    expect(mapAction(fire('blur', null, { focused: false })).ok).toBe(false);
  });
  it('mouse enter/over -> hover; leave/out -> unhover; others refused', () => {
    expect(steps(fire('mouseOver')).steps).toEqual([{ do: 'hover', target: T }]);
    expect(steps(fire('mouseLeave')).steps).toEqual([{ do: 'unhover', target: T }]);
    const m = mapAction(fire('wheel'));
    expect(m).toEqual({ ok: false, reason: 'fireEvent.wheel (no matching step)' });
  });
});

describe('mapping table: user-event', () => {
  it('click, dblClick, hover, unhover are exact', () => {
    for (const [m, d] of [['click', 'click'], ['dblClick', 'dblclick'], ['hover', 'hover'], ['unhover', 'unhover']] as const) {
      const r = steps(user(m, [], { tag: 'button', text: false }));
      expect(r.steps).toEqual([{ do: d, target: T }]);
      expect(r.approx).toEqual([]);
    }
  });
  it('type -> click, type, keydown+keyup; skipClick drops the click', () => {
    expect(steps(user('type', ['ab{Enter}', { skipClick: false }])).steps.map((s) => s.do)).toEqual(['click', 'type', 'keydown', 'keyup']);
    expect(steps(user('type', ['ab', { skipClick: true }])).steps.map((s) => s.do)).toEqual(['type']);
  });
  it('type refuses initialSelection, held modifiers and {Backspace}', () => {
    expect(mapAction(user('type', ['a', { initialSelection: true }])).ok).toBe(false);
    expect(mapAction(user('type', ['{Shift>}a{/Shift}', {}])).ok).toBe(false);
    expect(mapAction(user('type', ['ab{Backspace}', {}])).ok).toBe(false);
  });
  it('clear is approximate; selectOptions -> one select per value (several only on multiple)', () => {
    expect(steps(user('clear')).approx.length).toBe(1);
    expect(steps(user('selectOptions', [['a']], { tag: 'select', text: false })).steps).toEqual([{ do: 'select', target: T, option: 'a' }]);
    expect(mapAction(user('selectOptions', [['a', 'b']], { tag: 'select', text: false })).ok).toBe(false);
    expect(steps(user('selectOptions', [['a', 'b']], { tag: 'select', text: false, multiple: true })).steps).toHaveLength(2);
  });
  it('keyboard acts on the focused element; paste needs a text field and a string', () => {
    expect(steps(user('keyboard', ['{Enter}'], { text: false })).steps.map((s) => s.do)).toEqual(['keydown', 'keyup']);
    expect(steps(user('paste', ['hi'])).steps).toEqual([{ do: 'paste', target: T, text: 'hi' }]);
    expect(mapAction(user('paste', ['hi'], { text: false })).ok).toBe(false);
    expect(mapAction(user('paste', [null])).ok).toBe(false);
  });
  it('tab -> tab step (shift carried); upload -> upload; refusals', () => {
    expect(steps({ kind: 'user', api: 'user.tab', name: 'tab', args: [{ shift: true }] }).steps).toEqual([{ do: 'tab', shift: true }]);
    expect(steps({ kind: 'user', api: 'user.tab', name: 'tab', args: [{ shift: false }] }).steps).toEqual([{ do: 'tab' }]);
    expect(steps(user('upload', [[{ name: 'a.png', type: 'image/png', size: 5 }]], { type: 'file', text: false })).steps).toEqual([{ do: 'upload', target: T, files: [{ name: 'a.png', type: 'image/png', size: 5 }] }]);
    for (const m of ['tripleClick', 'pointer', 'copy', 'cut', 'deselectOptions']) expect(mapAction(user(m)).ok, m).toBe(false);
  });
});

describe('mapping table: other', () => {
  it('rerender / unmount / wait', () => {
    expect(steps({ kind: 'rerender', api: 'rerender', props: { a: 1 } }).steps).toEqual([{ do: 'rerender', props: { a: 1 } }]);
    expect(mapAction({ kind: 'rerender', api: 'rerender', refused: 'rerender with a different root (X)' })).toEqual({ ok: false, reason: 'rerender with a different root (X)' });
    expect(steps({ kind: 'unmount', api: 'unmount' }).steps).toEqual([{ do: 'unmount' }]);
    const w = steps({ kind: 'wait', api: 'real-time gap', ms: 250, gap: 160 });
    expect(w.steps).toEqual([{ do: 'wait', ms: 250 }]);
    expect(w.approx[0]).toMatch(/160ms/);
  });
  it('a wait outside the runner range is "step not supported", not emitted', () => {
    const m = mapAction({ kind: 'wait', api: 'x', ms: 20000 });
    expect(m.ok).toBe(false);
    if (!m.ok) expect(m.reason).toMatch(/step not supported/);
  });
  it('VTU setValue: select / checkbox / radio / text', () => {
    const sv = (value: unknown, e: Partial<ElFacts>): Action => ({ kind: 'vtu-setValue', api: 'setValue', value, el: el(e), target: tgt });
    expect(steps(sv('l', { tag: 'select', text: false })).steps).toEqual([{ do: 'select', target: T, option: 'l' }]);
    expect(steps(sv(true, { type: 'checkbox', text: false })).steps).toEqual([{ do: 'check', target: T }]);
    expect(steps(sv(false, { type: 'checkbox', text: false })).steps).toEqual([{ do: 'uncheck', target: T }]);
    expect(steps(sv(true, { type: 'radio', text: false })).steps).toEqual([{ do: 'check', target: T }]);
    expect(steps(sv('red', {})).steps).toEqual([{ do: 'clear', target: T }, { do: 'type', target: T, text: 'red' }]);
    expect(mapAction(sv('x', { tag: 'div', text: false })).ok).toBe(false);
  });
  it('an action with no element is refused', () => {
    expect(mapAction({ kind: 'fire', api: 'fireEvent.click', name: 'click', el: null, target: null }).ok).toBe(false);
  });
});
