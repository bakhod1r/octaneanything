import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { findAll } from '../../src/runner/targets.js';
import { deriveTarget, queryToTarget } from '../../src/from-tests/target-derive.js';

const page = (html: string) => {
  const d = new JSDOM(`<body><div id="root">${html}</div></body>`).window.document;
  return { doc: d, root: d.getElementById('root')! };
};

const ROWS = '<ul><li>milk <button>Delete</button></li><li>eggs <button>Delete</button></li><li>bread <button>Delete</button></li></ul>';

describe('deriveTarget', () => {
  it('within(rows[1]).getByRole("button", {name:"Delete"}) targets the SECOND row button (nth added)', () => {
    const { root } = page(ROWS);
    const el = root.querySelectorAll('li')[1]!.querySelector('button')!;
    const d = deriveTarget(el, root, { query: 'getByRole', args: ['button', { name: 'Delete' }], within: true });
    expect(d.target).toEqual({ role: 'button', name: 'Delete', nth: 1 });
    expect(d.how).toBe('query+nth');
    expect(findAll(root, d.target)[d.target.nth!]).toBe(el);
  });
  it('every row button gets its own nth', () => {
    const { root } = page(ROWS);
    root.querySelectorAll('button').forEach((el, i) => {
      const d = deriveTarget(el, root, { query: 'getByRole', args: ['button', { name: 'Delete' }], within: true });
      expect(d.target.nth).toBe(i);
    });
  });
  it('a unique query is reused as is, with no nth', () => {
    const { root } = page('<label for="n">Name</label><input id="n"><button>Add</button>');
    const d = deriveTarget(root.querySelector('input')!, root, { query: 'getByLabelText', args: ['Name'] });
    expect(d).toMatchObject({ target: { label: 'Name' }, how: 'query' });
  });
  it('a query the tool cannot express (regex, exact:false) falls back to the best derived target', () => {
    const { root } = page('<button>Create account</button>');
    const d = deriveTarget(root.querySelector('button')!, root, { query: 'getByText', args: [/create/i] });
    expect(d.target).toEqual({ role: 'button', name: 'Create account' });
    expect(d.how).toBe('derived');
  });
  it('a literal query that does not find the element in the tool resolver is not trusted', () => {
    const { root } = page('<div data-x="1"><span>hello</span></div>');
    // getByText("nope") never matches in the tool: fall back to a CSS path (flagged fragile)
    const el = root.querySelector('span')!;
    const d = deriveTarget(el, root, { query: 'getByText', args: ['nope'] });
    expect(d.target.text).not.toBe('nope');
  });
  it('an element with no query and nothing semantic gets a fragile css path', () => {
    const { root } = page('<div><p><i>x</i></p></div>');
    const d = deriveTarget(root.querySelector('i')!, root);
    expect(d.how).toBe('css-fragile');
    expect(d.target.css).toBeDefined();
    expect(findAll(root, d.target)).toEqual([root.querySelector('i')]);
  });
});

describe('queryToTarget', () => {
  it('maps the query kinds the tool can target', () => {
    expect(queryToTarget({ query: 'getByRole', args: ['button'] })).toEqual({ role: 'button' });
    expect(queryToTarget({ query: 'findByRole', args: ['button', { name: 'Go' }] })).toEqual({ role: 'button', name: 'Go' });
    expect(queryToTarget({ query: 'getAllByLabelText', args: ['Name'] })).toEqual({ label: 'Name' });
    expect(queryToTarget({ query: 'getByText', args: ['Hi'] })).toEqual({ text: 'Hi' });
    expect(queryToTarget({ query: 'queryByTestId', args: ['count'] })).toEqual({ testId: 'count' });
    expect(queryToTarget({ query: 'getByPlaceholderText', args: ['Search'] })).toEqual({ placeholder: 'Search' });
    expect(queryToTarget({ query: 'getByTitle', args: ['Reset'] })).toEqual({ title: 'Reset' });
    expect(queryToTarget({ query: 'getByAltText', args: ['logo'] })).toEqual({ alt: 'logo' });
    expect(queryToTarget({ query: 'getByDisplayValue', args: ['x'] })).toEqual({ value: 'x' });
  });
  it('returns null for regex, exact:false, extra role options, selector', () => {
    expect(queryToTarget({ query: 'getByText', args: [/x/] })).toBeNull();
    expect(queryToTarget({ query: 'getByText', args: ['x', { exact: false }] })).toBeNull();
    expect(queryToTarget({ query: 'getByRole', args: ['heading', { level: 2 }] })).toBeNull();
    expect(queryToTarget({ query: 'getByRole', args: ['button', { name: /x/ }] })).toBeNull();
    expect(queryToTarget({ query: 'getByText', args: ['x', { selector: 'p' }] })).toBeNull();
    expect(queryToTarget({ query: 'notAQuery', args: ['x'] })).toBeNull();
  });
});
