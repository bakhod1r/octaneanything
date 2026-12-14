import { describe, expect, it } from 'vitest';
import { MARKUP_ALLOWANCES, diffViews, serverViews } from '../../src/ssr/views.js';
import { compareServerHtml } from '../../src/ssr/index.js';
import { originalServerResidue, portServerResidue } from '../../src/ssr/residue.js';
import { render } from '../../src/normalize.js';

const orig = (html: string, source: 'react' | 'vue' | 'svelte' | 'solid' = 'react') => serverViews(html, originalServerResidue(source), { allowSource: source });
const port = (html: string, source = 'react') => serverViews(html, portServerResidue(), { allowSource: source });
const FORM = '<form><input aria-label="Name" value="Ann"/><input aria-label="Agree" type="checkbox" checked=""/><select aria-label="Plan"><option value="free">Free</option><option value="pro" selected="">Pro</option></select><textarea aria-label="Bio">Hi Ann</textarea></form>';

describe('three views', () => {
  it('structure ignores control value/checked/selected attributes and textarea content', () => {
    const v = orig(FORM);
    expect(render(v.structure)).toBe('<form><input aria-label="Name"></input><input aria-label="Agree" type="checkbox"></input><select aria-label="Plan"><option value="free">Free</option><option value="pro">Pro</option></select><textarea aria-label="Bio"></textarea></form>');
  });
  it('structure still sees an option value or a different label', () => {
    expect(diffViews('structure', orig(FORM), port(FORM.replace('value="pro"', 'value="max"'))).length).toBeGreaterThan(0);
  });
  it('state reads live properties of the parsed HTML', () => {
    const v = orig(FORM);
    expect(v.state.map((s) => [s.path, s.value ?? s.checked ?? s.selected])).toEqual([
      ['form > input:nth(0)', 'Ann'],
      ['form > input:nth(1)', true],
      ['form > select', 'pro'],
      ['form > select > option:nth(0)', false],
      ['form > select > option:nth(1)', true],
      ['form > textarea', 'Hi Ann'],
    ]);
  });
  it('state: a select value written as an attribute on <select> shows the first option (Vue/Solid server output)', () => {
    const vue = '<select aria-label="Plan" value="pro" data-v-48db88f7><option value="free" data-v-48db88f7>Free</option><option value="pro" data-v-48db88f7>Pro</option></select>';
    const octane = '<select aria-label="Plan" class="tsrx-4e0a8a7a"><option value="free" class="tsrx-4e0a8a7a">Free</option><option value="pro" class="tsrx-4e0a8a7a" selected>Pro</option></select>';
    const d = diffViews('state', orig(vue, 'vue'), port(octane, 'vue'));
    expect(d.map((x) => x.text)).toContain('select: state value: expected "free", got "pro"');
    // structure and (allow-listed) markup equal: the difference is reported only through state
    expect(diffViews('structure', orig(vue, 'vue'), port(octane, 'vue'))).toEqual([]);
    expect(diffViews('markup', orig(vue, 'vue'), port(octane, 'vue'))).toEqual([]);
  });
  it('state: Solid leaves <textarea value> empty before hydration', () => {
    const d = diffViews('state', orig('<textarea aria-label="Bio" value="Hi Ann"></textarea>', 'solid'), port('<textarea aria-label="Bio" class="tsrx-1a2b3c">Hi Ann</textarea>', 'solid'));
    expect(d.map((x) => x.text)).toEqual(['textarea: state value: expected "", got "Hi Ann"']);
  });
  it('state diffs carry a key a known difference can name', () => {
    const d = diffViews('state', orig('<input value="a">'), port('<input value="b">'));
    expect(d[0]!.key).toBe('ssr state value: input');
  });
  it('the message names the element in the client-diff style', () => {
    const d = diffViews('state', orig('<form><input id="email" value="a"></form>'), port('<form><input id="email" value=""></form>'));
    expect(d[0]!.text).toBe('form > input#email: state value: expected "a", got ""');
  });
});

describe('markup allow-list', () => {
  it('serialization differences the parser erases need no allowance: checked="" vs checked, <input/> vs <input>, quotes, >, style spacing', () => {
    const a = '<p title="a &quot;q&quot;" style="color:red;margin-top:2px">1 &gt; 0 "x"</p><input type="checkbox" checked=""/>';
    const b = '<p title=\'a "q"\' style="color: red; margin-top: 2px;">1 > 0 "x"</p><input type="checkbox" checked>';
    for (const view of ['structure', 'state', 'markup'] as const) expect(diffViews(view, orig(a), port(b))).toEqual([]);
  });
  it('each allowance hides exactly its attribute, only for its source', () => {
    for (const m of MARKUP_ALLOWANCES) {
      const withAttr =
        m.attr === 'text' ? '<textarea>x</textarea>' : m.tag === 'option' ? '<select><option value="a" selected>A</option></select>' : `<${m.tag} ${m.attr}="x"></${m.tag}>`;
      const without = m.attr === 'text' ? '<textarea></textarea>' : m.tag === 'option' ? '<select><option value="a">A</option></select>' : `<${m.tag}></${m.tag}>`;
      expect(m.reason.length).toBeGreaterThan(30);
      // allowed for its own source
      expect(diffViews('markup', serverViews(without, {}, { allowSource: m.source }), serverViews(withAttr, {}, { allowSource: m.source })), `${m.source} ${m.tag} ${m.attr}`).toEqual([]);
      // not allowed for another source (react)
      expect(diffViews('markup', serverViews(without, {}, { allowSource: 'react' }), serverViews(withAttr, {}, { allowSource: 'react' })).length, `react ${m.tag} ${m.attr}`).toBeGreaterThan(0);
    }
  });
  it('a non-allowed attribute difference is caught', () => {
    const d = diffViews('markup', orig('<p data-kind="demo">a</p>'), port('<p data-kind="Demo">a</p>'));
    expect(d[0]!.text).toContain('p: ');
    expect(d[0]!.text).toContain('data-kind');
  });
  it('a different input value attribute is caught in markup (not allow-listed for any source)', () => {
    expect(diffViews('markup', orig('<input value="a">'), port('<input value="b">')).length).toBeGreaterThan(0);
  });
});

describe('residue and whitespace regression (the spike over-normalized both)', () => {
  const ok = (html: string) => `<section>${html}</section>`;
  it('an author class named svelte-foo on a React original is content: the port omitting it is caught', () => {
    const { diffs } = compareServerHtml(ok('<p class="svelte-foo">a</p>'), ok('<p>a</p>'), 'react');
    expect(diffs.map((d) => d.text).join('\n')).toContain('svelte-foo');
  });
  it('the same class on both sides passes', () => {
    expect(compareServerHtml(ok('<p class="svelte-foo">a</p>'), ok('<p class="svelte-foo">a</p>'), 'react').diffs).toEqual([]);
  });
  it('a real Svelte hash class is residue for a Svelte original', () => {
    expect(compareServerHtml(ok('<p class="svelte-jg6org">a</p>'), ok('<p>a</p>'), 'svelte').diffs).toEqual([]);
  });
  it('a significant space between two inline elements: the port dropping it is caught', () => {
    const { diffs } = compareServerHtml(ok('<b>a</b> <i>b</i>'), ok('<b>a</b><i>b</i>'), 'react');
    expect(diffs.length).toBeGreaterThan(0);
  });
  it('a significant space the port adds is caught too', () => {
    expect(compareServerHtml(ok('<b>a</b><i>b</i>'), ok('<b>a</b> <i>b</i>'), 'react').diffs.length).toBeGreaterThan(0);
  });
  it('Svelte template whitespace between elements is not content', () => {
    expect(compareServerHtml(ok('<b>a</b> <i>b</i>'), ok('<b>a</b><i>b</i>'), 'svelte').diffs).toEqual([]);
  });
  it('different text, missing branch, wrong attribute, wrong control state and swapped order are caught', () => {
    const base = '<section><h2>T</h2><p class="zero">Zero</p><input aria-label="Agree" type="checkbox" checked><input aria-label="Name" value="Ann"></section>';
    const variants: Record<string, [string, string]> = {
      text: ['Zero', 'None'],
      'missing-branch': ['<p class="zero">Zero</p>', ''],
      attr: ['aria-label="Name"', 'aria-label="Nom"'],
      control: [' type="checkbox" checked', ' type="checkbox"'],
      order: ['<input aria-label="Agree" type="checkbox" checked><input aria-label="Name" value="Ann">', '<input aria-label="Name" value="Ann"><input aria-label="Agree" type="checkbox" checked>'],
    };
    for (const [name, [a, b]] of Object.entries(variants)) {
      expect(compareServerHtml(base, base.replace(a, b), 'react').diffs.length, name).toBeGreaterThan(0);
    }
  });
  it('known differences match by scenario, key and values, and nothing else', () => {
    const o = '<select aria-label="Plan" value="pro"><option value="free">Free</option><option value="pro">Pro</option></select>';
    const p = '<select aria-label="Plan"><option value="free">Free</option><option value="pro" selected>Pro</option></select>';
    const all = compareServerHtml(o, p, 'vue').diffs;
    const keys = all.map((d) => d.key);
    expect(keys).toContain('ssr state value: select');
    const known = all.map((d) => ({ scenario: 's', path: d.key, reason: 'r', expected: d.expected, got: d.got }));
    expect(compareServerHtml(o, p, 'vue', known, 's').diffs).toEqual([]);
    expect(compareServerHtml(o, p, 'vue', known, 'other').diffs.length).toBe(all.length);
    expect(compareServerHtml(o, p, 'vue', known.map((k) => ({ ...k, got: '"free"' })), 's').diffs.length).toBeGreaterThan(0);
  });
});
