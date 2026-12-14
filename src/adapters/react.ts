// React source adapter: React 18/19 client roots, wrapped in React.act.
import type { SourceAdapter } from './types.js';

/** Regex source of the ids React's useId generates (18: ":r0:"; 19: "\u00abr0\u00bb", "_r_0_"). */
export const REACT_GENERATED_ID = ':r[0-9a-z]+:|\u00abr[0-9a-z]+\u00bb|_r_[0-9a-z]+_';

export const reactAdapter: SourceAdapter = {
  kind: 'react',
  requires: ['react', 'react-dom'],
  // useId: React 18 ":r0:", React 19 "«r0»" and "_r_0_".
  residue: { generatedIds: [REACT_GENERATED_ID] },
  leftoverImports: [/^react$/, /^react\//, /^react-dom(\/|$)/],
  // React itself stays external (one copy, from the project); libraries are bundled so
  // CommonJS component libraries get esbuild's default-export interop.
  externals: [/^(react|react-dom|scheduler)(\/|$)/],
  detect(file, source) {
    if (!/\.(tsx|jsx|ts|js|mjs)$/.test(file)) return false;
    if (/from\s+['"]react(-dom)?(\/[^'"]*)?['"]/.test(source) || /require\(['"]react['"]\)/.test(source)) return true;
    // A .tsx/.jsx file with JSX and no other framework import is React (automatic JSX runtime).
    return /\.(tsx|jsx)$/.test(file) && /<[A-Za-z]/.test(source) && !/from\s+['"](solid-js|preact|vue|@angular\/)/.test(source);
  },
  runtimeSource: () => `import * as React from 'react';
import { createRoot } from 'react-dom/client';
export function mount(container, props, Component) {
  const root = createRoot(container);
  root.render(React.createElement(Component, props));
  return {
    rerender(next) { root.render(React.createElement(Component, next)); },
    unmount() { root.unmount(); },
  };
}
export function act(fn) {
  return React.act(async () => { await fn(); });
}
`,
  async plugins() {
    return [];
  },
  // '.js' parses as JSX: many React libraries and projects keep JSX in plain .js files.
  esbuild: () => ({ jsx: 'automatic', jsxImportSource: 'react', loader: { '.js': 'jsx', '.svg': 'text', '.png': 'dataurl', '.jpg': 'dataurl', '.gif': 'dataurl' } }),
};
