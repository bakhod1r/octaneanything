import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { accessibleName, bestTarget, findAll, roleOf } from '../../src/runner/targets.js';

const root = () =>
  new JSDOM(`<body><div id="r">
    <label for="n">Name</label><input id="n">
    <label><input type="checkbox"> Agree</label>
    <button>Save</button><button aria-label="Close">x</button><button>Save</button>
    <a href="/x">Link</a><a>no href</a>
    <select aria-label="Plan"><option>A</option></select>
    <p data-testid="msg">Hello <b>there</b></p>
  </div></body>`).window.document.getElementById('r')!;

describe('targets', () => {
  it('computes roles and names', () => {
    const r = root();
    expect(roleOf(r.querySelector('input')!)).toBe('textbox');
    expect(roleOf(r.querySelector('a')!)).toBe('link');
    expect(roleOf(r.querySelectorAll('a')[1]!)).toBeNull();
    expect(roleOf(r.querySelector('select')!)).toBe('combobox');
    expect(accessibleName(r.querySelector('#n')!)).toBe('Name');
    expect(accessibleName(r.querySelector('[aria-label=Close]')!)).toBe('Close');
  });
  it('finds by role+name, label, text, testId and css', () => {
    const r = root();
    expect(findAll(r, { role: 'button', name: 'Save' })).toHaveLength(2);
    expect(findAll(r, { label: 'Name' })[0]!.id).toBe('n');
    expect(findAll(r, { label: 'Agree' })[0]!.getAttribute('type')).toBe('checkbox');
    expect(findAll(r, { text: 'there' })[0]!.tagName).toBe('B');
    expect(findAll(r, { testId: 'msg' })).toHaveLength(1);
    expect(findAll(r, { css: 'nope[' })).toEqual([]);
  });
  it('password inputs have no role; a form is named by aria-label, not its text', () => {
    const d = new JSDOM('<body><div id="r"><form aria-label="Login"><label>Pass <input type="password"></label><button>Go</button></form><form><button>Send</button></form></div></body>').window.document;
    const r = d.getElementById('r')!;
    expect(roleOf(r.querySelector('input')!)).toBeNull();
    expect(findAll(r, { label: 'Pass' })).toHaveLength(1);
    expect(accessibleName(r.querySelector('form')!)).toBe('Login');
    expect(accessibleName(r.querySelectorAll('form')[1]!)).toBe('');
  });
  it('picks the most readable unique locator', () => {
    const r = root();
    expect(bestTarget(r.querySelector('[aria-label=Close]')!, r)).toEqual({ role: 'button', name: 'Close' });
    expect(bestTarget(r.querySelectorAll('button')[2]!, r)).toEqual({ role: 'button', name: 'Save', nth: 1 });
    expect(bestTarget(r.querySelector('[data-testid]')!, r)).toEqual({ testId: 'msg' });
  });
});
