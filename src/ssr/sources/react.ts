// React 19: `prerender` from react-dom/static waits for Suspense data; renderToString cannot.
import type { ServerSource } from './types.js';

export const reactServer: ServerSource = {
  kind: 'react',
  packages: ['react', 'react-dom'],
  entry: (imp) => `import { prerender } from 'react-dom/static';
import { createElement } from 'react';
${imp}
export async function render(p) {
  const { prelude } = await prerender(createElement(C, p));
  const reader = prelude.getReader();
  const dec = new TextDecoder();
  let html = '';
  for (;;) { const { done, value } = await reader.read(); if (done) break; html += dec.decode(value, { stream: true }); }
  return { html: html + dec.decode() };
}`,
  plugins: () => [],
  esbuild: { jsx: 'automatic', jsxImportSource: 'react' },
};
