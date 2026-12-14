// Generated ids inside url(#id) are tokenized like id / idref attributes.
import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { normalizeChildren, scanIds, setResidue } from '../../src/normalize.js';
import { REACT_GENERATED_ID } from '../../src/adapters/react.js';
import { OCTANE_GENERATED_ID } from '../../src/runner/run.js';

const html = (id: string, ref = id) =>
  `<svg><defs><clipPath id="${id}-c"><rect/></clipPath><linearGradient id="${id}-g"/></defs>` +
  `<rect clip-path="url(#${ref}-c)" fill="url(#${id}-g)" stroke="url('#${id}-g')" mask="url(#plain)" style="filter: url(#${id}-g); color: red"/>` +
  `<path marker-start="url( #${id}-g )" marker-end="url(#${id}-g) none"/></svg>`;
const norm = (h: string, ids: string) => {
  setResidue({ generatedIds: [ids] });
  const d = new JSDOM(`<body><div id="r">${h}</div></body>`).window.document;
  scanIds([d.documentElement]);
  return JSON.stringify(normalizeChildren(d.getElementById('r')! as never));
};

describe('url(#id) references', () => {
  it('React and Octane generated ids give the same tokens in every url(#id) position', () => {
    const a = norm(html('_r_0_'), REACT_GENERATED_ID);
    const b = norm(html(':r0-in-0:'), OCTANE_GENERATED_ID);
    expect(a).toBe(b);
    expect(a).toContain('url(#‹id1›-c)');
    expect(a).toContain('#plain');
    expect(a).not.toContain('_r_0_');
  });
  it('a reference to another generated id stays different', () => {
    const ok = norm(html('_r_0_'), REACT_GENERATED_ID);
    const wrong = norm(html(':r0-in-0:', ':r1-in-0:'), OCTANE_GENERATED_ID);
    expect(wrong).not.toBe(ok);
  });
  it('an author id in url(#id) stays literal', () => {
    expect(norm('<svg><rect clip-path="url(#mine)"/></svg>', REACT_GENERATED_ID)).toContain('url(#mine)');
  });
});
