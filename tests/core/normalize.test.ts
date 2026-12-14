import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { canonicalClass, canonicalStyle, controlStates, normalizeChildren, render, setResidue, UNWRAP_ATTR } from '../../src/normalize.js';
import { vueAdapter } from '../../src/adapters/vue.js';
import { angularAdapter } from '../../src/adapters/angular.js';
import { svelteAdapter } from '../../src/adapters/svelte.js';

function dom(html: string) {
  const d = new JSDOM(`<!doctype html><body><div id="root">${html}</div></body>`);
  return d.window.document.getElementById('root')!;
}
const norm = (html: string) => render(normalizeChildren(dom(html)));

describe('normalizer', () => {
  it('drops comments and merges the text around them', () => {
    expect(norm('<p>a<!---->b<!--v-if--></p>')).toBe('<p>ab</p>');
  });
  it('drops empty and whitespace-only text nodes', () => {
    const root = dom('<div><span>x</span></div>');
    const div = root.firstElementChild!;
    div.insertBefore(root.ownerDocument.createTextNode(''), div.firstChild);
    div.appendChild(root.ownerDocument.createTextNode('  \n '));
    expect(render(normalizeChildren(root))).toBe('<div><span>x</span></div>');
  });
  it('sorts attributes and canonicalizes class and style', () => {
    expect(norm('<div title="t" class="b  a a" style="margin:0;color: red ;"></div>')).toBe('<div class="a b" style="color: red; margin: 0" title="t"></div>');
  });
  it('treats empty class and style as absent', () => {
    expect(norm('<p class="" style="">x</p>')).toBe('<p>x</p>');
  });
  it('strips residue only with the source adapter rules, and only those', () => {
    const html = '<p data-v-1a2b3c4d="" _ngcontent-ng-c1="" ng-version="22" class="svelte-abc123 note">x</p>';
    // No residue rules (the port side, or React): an author's svelte-* class and data-v-* attribute are kept.
    expect(norm(html)).toBe('<p _ngcontent-ng-c1="" class="note svelte-abc123" data-v-1a2b3c4d="" ng-version="22">x</p>');
    setResidue(vueAdapter.residue);
    expect(norm(html)).toBe('<p _ngcontent-ng-c1="" class="note svelte-abc123" ng-version="22">x</p>');
    setResidue(angularAdapter.residue);
    expect(norm(html)).toBe('<p class="note svelte-abc123" data-v-1a2b3c4d="">x</p>');
    setResidue(svelteAdapter.residue);
    expect(norm(html)).toBe('<p _ngcontent-ng-c1="" class="note" data-v-1a2b3c4d="" ng-version="22">x</p>');
    setResidue(undefined);
  });
  it('keeps a space that separates inline content, drops formatting whitespace', () => {
    expect(norm('<p><b>Total</b> <i>0</i></p>')).toBe('<p><b>Total</b> <i>0</i></p>');
    expect(norm('<p><b>Total</b><i>0</i></p>')).toBe('<p><b>Total</b><i>0</i></p>');
    expect(norm('<div>\n  <p>a</p>\n  <p>b</p>\n</div>')).toBe('<div><p>a</p><p>b</p></div>');
    expect(norm('<p>a   \n b</p>')).toBe('<p>a b</p>');
    expect(norm('<pre>a   b</pre>')).toBe('<pre>a   b</pre>');
    setResidue(svelteAdapter.residue);
    expect(norm('<p><b>Total</b> <i>0</i></p>')).toBe('<p><b>Total</b><i>0</i></p>');
    setResidue(undefined);
  });
  it('drops reflected form state attributes but keeps button-like input values', () => {
    expect(norm('<input value="a"><input type="checkbox" checked><input type="submit" value="Go"><select><option selected>x</option></select>')).toBe(
      '<input></input><input type="checkbox"></input><input type="submit" value="Go"></input><select><option>x</option></select>',
    );
  });
  it('skips <style> and stylesheet links inside the component (styling is not compared)', () => {
    expect(norm('<div><style>p{color:red}</style><link rel="stylesheet" href="a.css"><p>x</p></div>')).toBe('<div><p>x</p></div>');
  });
  it('splices adapter wrapper elements', () => {
    expect(norm(`<b>a<span ${UNWRAP_ATTR}="">b</span>c</b>`)).toBe('<b>abc</b>');
  });
  it('reads live control state from properties', () => {
    const root = dom('<input value="a"><input type="checkbox"><select><option>x</option><option>y</option></select><button disabled>b</button>');
    (root.querySelector('input') as HTMLInputElement).value = 'typed';
    (root.querySelector('select') as HTMLSelectElement).value = 'y';
    const s = controlStates(root);
    expect(s[0]).toMatchObject({ value: 'typed', disabled: false });
    expect(s[1]).toMatchObject({ checked: false });
    expect(s[2]).toMatchObject({ value: 'y' });
    expect(s[4]).toMatchObject({ selected: true });
    expect(s[5]).toMatchObject({ disabled: true });
  });
  it('reads indeterminate, readOnly, required, multiple, selection and open', () => {
    const root = dom('<input type="checkbox"><input readonly required value="abc"><select multiple><option>x</option></select><details open><summary>s</summary></details>');
    (root.querySelector('input') as HTMLInputElement).indeterminate = true;
    const f = root.querySelectorAll('input')[1] as HTMLInputElement;
    f.focus(); // selection is only observed on the focused element
    f.setSelectionRange(1, 2);
    const s = controlStates(root);
    expect(s[0]).toMatchObject({ checked: false, indeterminate: true });
    expect(s[1]).toMatchObject({ readOnly: true, required: true, selection: [1, 2] });
    expect(s[2]).toMatchObject({ multiple: true });
    expect(s.find((c) => c.path === 'details')).toMatchObject({ open: true });
  });
  it('class and style helpers', () => {
    expect(canonicalClass(' z a  z ')).toBe('a z');
    expect(canonicalStyle('background: url(a;b.png); color:red')).toBe('background: url(a;b.png); color: red');
  });
});

describe('whitespace (red-team round 2, item 4)', () => {
  it('collapses ASCII white space only, never U+00A0', () => {
    expect(norm('<p>Total:   5</p>')).not.toBe(norm('<p>Total: 5</p>'));
    expect(norm('<p>Total:   5</p>')).toBe(norm('<p>Total: 5</p>'));
  });
  it('preserves white space under an inline white-space: pre* style, on the element or an ancestor', () => {
    expect(norm('<span style="white-space: pre">a    b</span>')).not.toBe(norm('<span style="white-space: pre">a b</span>'));
    expect(norm('<div style="white-space:pre-wrap"><b>a    b</b></div>')).not.toBe(norm('<div style="white-space:pre-wrap"><b>a b</b></div>'));
    expect(norm('<div style="white-space:pre"><b style="white-space: normal">a    b</b></div>')).toBe(norm('<div style="white-space:pre"><b style="white-space: normal">a b</b></div>'));
  });
});
