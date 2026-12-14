import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { canonicalStyle, useStyleDocument } from '../../src/normalize.js';

describe('canonicalStyle through the CSSOM', () => {
  beforeAll(() => useStyleDocument(new JSDOM('<div></div>').window.document as never));
  afterAll(() => useStyleDocument(undefined));

  it('jsdom reads a CSSOM-written outline:none back as "outline: medium"; both spellings compare equal', () => {
    const doc = new JSDOM('<div id="a"></div><div id="b"></div>').window.document;
    const a = doc.getElementById('a')!;
    a.style.outline = 'none'; // what React does
    const b = doc.getElementById('b')!;
    b.setAttribute('style', 'outline:none'); // a static attribute, as Octane emits it
    expect(a.getAttribute('style')).toBe('outline: medium;');
    expect(b.getAttribute('style')).toBe('outline:none');
    expect(canonicalStyle(a.getAttribute('style')!)).toBe(canonicalStyle(b.getAttribute('style')!));
  });
  it('different declared styles still differ', () => {
    expect(canonicalStyle('outline: none')).not.toBe(canonicalStyle('outline: 1px solid'));
    expect(canonicalStyle('color: red')).not.toBe(canonicalStyle('color: blue'));
    expect(canonicalStyle('outline: none')).not.toBe(canonicalStyle(''));
  });
  it('shorthand equals the longhands of the same value, spacing and order do not matter', () => {
    expect(canonicalStyle('margin: 0')).toBe(canonicalStyle('margin-left:0px; margin-top: 0; margin-right:0;margin-bottom:0'));
    expect(canonicalStyle('margin: 0')).not.toBe(canonicalStyle('margin: 1px'));
    expect(canonicalStyle('color:red;margin:0')).toBe(canonicalStyle(' margin : 0 ; color : red ;'));
  });
  it('keeps declarations the CSSOM drops, and !important', () => {
    expect(canonicalStyle('x-unknown: 1')).toBe('x-unknown: 1');
    expect(canonicalStyle('x-unknown: 1')).not.toBe(canonicalStyle('x-unknown: 2'));
    expect(canonicalStyle('color: red !important')).not.toBe(canonicalStyle('color: red'));
  });
});
