import { describe, expect, it } from 'vitest';
import { keysToSteps, parseKeys } from '../../src/from-tests/keys.js';

const t = { label: 'Name' };

describe('parseKeys', () => {
  it('splits characters and {key} tokens', () => {
    expect(parseKeys('ab{Enter}')).toEqual([{ char: 'a' }, { char: 'b' }, { key: 'Enter', mod: 'press', code: false }]);
  });
  it('reads hold/release/repeat/code forms and literal braces', () => {
    expect(parseKeys('{Shift>}a{/Shift}')).toEqual([{ key: 'Shift', mod: 'down', code: false }, { char: 'a' }, { key: 'Shift', mod: 'up', code: false }]);
    expect(parseKeys('{a>3}')[0]).toMatchObject({ mod: 'repeat' });
    expect(parseKeys('[KeyA]')[0]).toMatchObject({ code: true, key: 'KeyA' });
    expect(parseKeys('{{x')).toEqual([{ char: '{' }, { char: 'x' }]);
  });
});

describe('keysToSteps', () => {
  it('types plain characters into a text field as one type, then keydown+keyup for {Enter}', () => {
    expect(keysToSteps('ab{Enter}', t, true)).toEqual({
      ok: true,
      steps: [
        { do: 'type', target: t, text: 'ab' },
        { do: 'keydown', key: 'Enter', target: t },
        { do: 'keyup', key: 'Enter', target: t },
      ],
    });
  });
  it('presses characters one by one outside a text field', () => {
    const r = keysToSteps('a', t, false);
    expect(r).toEqual({ ok: true, steps: [{ do: 'keydown', key: 'a', target: t }, { do: 'keyup', key: 'a', target: t }] });
  });
  it('refuses a held modifier', () => {
    const r = keysToSteps('{Shift>}a{/Shift}', t, true);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/held across keys/);
  });
  it('refuses {Backspace} and the arrows in text, allows them elsewhere', () => {
    expect(keysToSteps('ab{Backspace}', t, true).ok).toBe(false);
    expect(keysToSteps('{ArrowLeft}', t, true).ok).toBe(false);
    expect(keysToSteps('{ArrowUp}', t, false)).toEqual({ ok: true, steps: [{ do: 'keydown', key: 'ArrowUp', target: t }, { do: 'keyup', key: 'ArrowUp', target: t }] });
  });
  it('refuses repeats and key codes; maps {Tab} to the tab step and {Space} to " "', () => {
    expect(keysToSteps('{a>3}', t, true).ok).toBe(false);
    expect(keysToSteps('[KeyA]', t, true).ok).toBe(false);
    expect(keysToSteps('{Tab}', t, false)).toEqual({ ok: true, steps: [{ do: 'tab' }] });
    expect(keysToSteps('{Space}', t, false)).toMatchObject({ steps: [{ key: ' ' }, { key: ' ' }] });
  });
  it('omits the target when there is none (focused element)', () => {
    expect(keysToSteps('{Enter}', undefined, false)).toEqual({ ok: true, steps: [{ do: 'keydown', key: 'Enter' }, { do: 'keyup', key: 'Enter' }] });
  });
});
