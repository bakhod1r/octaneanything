// Hydration residue rules, pinned to real server output (spike FINDINGS; strings re-captured from
// demo/ssr-*-widget with the versions in package.json). A rule that stops matching real output fails here.
import { describe, expect, it } from 'vitest';
import { render } from '../../src/normalize.js';
import { originalServerResidue, portServerResidue } from '../../src/ssr/residue.js';
import { serverViews } from '../../src/ssr/views.js';

const structure = (html: string, residue: ReturnType<typeof portServerResidue>) => render(serverViews(html, residue).structure);

describe('Octane (port side)', () => {
  const port = portServerResidue();
  it('drops the tsrx-<hash> scoped-style class, also from class=" tsrx-..."', () => {
    const html = '<!--3--><section class="widget tsrx-4e0a8a7a" data-kind="demo"><h2 class="tsrx-4e0a8a7a">Tasks</h2><ul class="tsrx-4e0a8a7a"><!--[f1--><li class=" tsrx-4e0a8a7a">Alpha</li><li class="done tsrx-4e0a8a7a">Beta</li><!--]--></ul></section>';
    expect(structure(html, port)).toBe('<section class="widget" data-kind="demo"><h2>Tasks</h2><ul><li>Alpha</li><li class="done">Beta</li></ul></section>');
  });
  it('drops anchor comments around text and branches', () => {
    expect(structure('<p class="count tsrx-4e0a8a7a">Count: <!--[-->0<!--]--></p><!--[--><p class="zero tsrx-4e0a8a7a">Zero</p><!--]-->', port)).toBe('<p class="count">Count: 0</p><p class="zero">Zero</p>');
  });
  it('drops the settled suspense seed script, streaming boundary templates and $OCTRC scripts', () => {
    const html = '<!--[$:0--><p>data</p><!--]--><script type="application/json" data-octane-suspense-seeds>{"0":["a"]}</script><template data-oct-b="0"><p>x</p></template><script>$OCTRC("0")</script>';
    expect(structure(html, port)).toBe('<p>data</p>');
  });
  it('keeps an author script that is not Octane residue', () => {
    expect(structure('<p>a</p><script>window.analytics = 1</script>', port)).toContain('<script>');
  });
  it('does not drop the source frameworks classes (svelte-*) or data attributes on the port side', () => {
    expect(structure('<p class="svelte-foo tsrx-1a2b3c" data-v-12345678 data-hk="0-1">a</p>', port)).toBe('<p class="svelte-foo" data-hk="0-1" data-v-12345678="">a</p>');
  });
});

describe('React (original)', () => {
  const r = originalServerResidue('react');
  it('merges text split by <!-- --> and drops $ markers', () => {
    expect(structure('<p class="count">Count: <!-- -->0</p><span style="color:red;margin-top:2px">0<!-- --> chars</span><!--$--><i>s</i><!--/$-->', r)).toBe('<p class="count">Count: 0</p><span style="color: red; margin-top: 2px">0 chars</span><i>s</i>');
  });
  it('drops the error-boundary <template data-msg> and $RC swap scripts', () => {
    expect(structure('<!--$!--><template data-msg="boom" data-dgst="1"></template><p>fallback</p><!--/$--><script>$RC("B:0","S:0")</script>', r)).toBe('<p>fallback</p>');
  });
  it('keeps svelte-* and tsrx-* classes (an author class named like a hash is content)', () => {
    expect(structure('<p class="svelte-foo tsrx-bar">a</p>', r)).toBe('<p class="svelte-foo tsrx-bar">a</p>');
  });
  it('keeps whitespace between inline elements', () => {
    expect(structure('<p><b>a</b> <i>b</i></p>', r)).toBe('<p><b>a</b> <i>b</i></p>');
  });
});

describe('Vue (original)', () => {
  const r = originalServerResidue('vue');
  it('drops data-v-<id> and <!--[--> fragments', () => {
    const html = '<section class="widget" data-kind="demo" data-v-48db88f7><ul data-v-48db88f7><!--[--><li class="" data-v-48db88f7>Alpha</li><li class="done" data-v-48db88f7>Beta</li><!--]--></ul></section>';
    expect(structure(html, r)).toBe('<section class="widget" data-kind="demo"><ul><li>Alpha</li><li class="done">Beta</li></ul></section>');
  });
  it('keeps other data-* attributes', () => {
    expect(structure('<p data-v-48db88f7 data-vx="1">a</p>', r)).toBe('<p data-vx="1">a</p>');
  });
});

describe('Svelte (original)', () => {
  const r = originalServerResidue('svelte');
  it('drops svelte-<hash> classes, <!--[--> / <!--[-1--> and the " " text between elements', () => {
    const html = '<!--[--><section class="widget" data-kind="demo"><h2>Tasks</h2> <p class="count svelte-jg6org">Count: 0</p> <!--[-1--><p class="zero">Zero</p><!--]--> <ul><!--[--><li class="svelte-jg6org">Alpha</li><li class="done svelte-jg6org">Beta</li><!--]--></ul></section><!--]-->';
    expect(structure(html, r)).toBe('<section class="widget" data-kind="demo"><h2>Tasks</h2><p class="count">Count: 0</p><p class="zero">Zero</p><ul><li>Alpha</li><li class="done">Beta</li></ul></section>');
  });
});

describe('Solid (original)', () => {
  const r = originalServerResidue('solid');
  it('drops data-hk, <!--$--> / <!--/--> and hydration scripts', () => {
    const html = '<section data-hk="00" class="widget"><p class="count">Count: <!--$-->0<!--/--></p><!--$--><p data-hk="010" class="zero">Zero</p><!--/--></section><script>_$HY.r["0"]=1;</script><script>_$HY.r["x"]=$R[0]=[]</script>';
    expect(structure(html, r)).toBe('<section class="widget"><p class="count">Count: 0</p><p class="zero">Zero</p></section>');
  });
  it('keeps an author script', () => {
    expect(structure('<p>a</p><script>window.analytics = 1</script>', r)).toContain('<script>');
  });
});
