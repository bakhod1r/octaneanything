// Preact 10.x source adapter. Core mode (imports from 'preact' / 'preact/hooks')
// and compat mode (a codebase importing 'react' aliased to preact/compat): the
// alias is always installed, so a unit may mix both. Preact is bundled with the
// unit (one copy: hooks need the runtime and the component to share it), and
// every action runs inside act() from preact/test-utils (without it useEffect
// waits for rAF/timers).
//
// Events: core Preact is native like Octane (onChange fires on blur). Under
// compat, onChange fires per keystroke like React.
import type { Plugin } from 'esbuild';
import type { SourceKind } from '../types.js';
import type { BundleContext, SourceAdapter } from './types.js';
import { findProjectRoot, packageDir, packageVersion } from '../project.js';

const PREACT_IMPORT = /from\s+['"]preact(\/[^'"]*)?['"]|from\s+['"]@preact\/signals(\/[^'"]*)?['"]/;
const REACT_IMPORT = /from\s+['"]react(-dom)?(\/[^'"]*)?['"]/;

/** compat when the entry imports react (aliased to preact/compat). */
export function preactMode(source: string): 'core' | 'compat' {
  return REACT_IMPORT.test(source) ? 'compat' : 'core';
}

/** Installed Preact major in the project, or null. */
export function preactMajor(root: string): number | null {
  const v = packageVersion(root, 'preact');
  return v ? Number(v.split('.')[0]) : null;
}

function guardPlugin(ctx: BundleContext): Plugin {
  return {
    name: 'octane-anything:preact-guard',
    setup(build) {
      build.onStart(() => {
        const major = preactMajor(ctx.projectRoot);
        if (major === null) return { errors: [{ text: 'source "preact": package preact is not installed in the project' }] };
        if (major !== 10) return { errors: [{ text: `source "preact": preact ${packageVersion(ctx.projectRoot, 'preact')} found; this adapter supports Preact 10.x only (11 was not run)` }] };
        return undefined;
      });
    },
  };
}

export const preactAdapter: SourceAdapter = {
  kind: 'preact',
  requires: ['preact'],
  leftoverImports: [/^preact(\/|$)/, /^@preact\//],
  // A preact import, or a react import in a project that has preact and no react (compat codebase).
  detect(file, source) {
    if (!/\.(tsx|jsx|ts|js|mjs)$/.test(file)) return false;
    if (PREACT_IMPORT.test(source)) return true;
    if (!REACT_IMPORT.test(source)) return false;
    const root = findProjectRoot(file);
    return packageDir(root, 'preact') !== null && packageDir(root, 'react') === null;
  },
  runtimeSource: () => `import { h, render } from 'preact';
import { act as preactAct } from 'preact/test-utils';
export async function mount(container, props, Component) {
  const draw = (p) => { const { children, ...rest } = p; render(h(Component, rest, children), container); };
  await preactAct(() => draw(props));
  return {
    async rerender(next) { await preactAct(() => draw(next)); },
    async unmount() { await preactAct(() => render(null, container)); },
  };
}
export function act(fn) {
  return preactAct(async () => { await fn(); });
}
export async function settle() {
  await preactAct(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
`,
  async plugins(ctx) {
    return [guardPlugin(ctx)];
  },
  esbuild: () => ({
    bundleFrameworks: true,
    platform: 'browser',
    conditions: ['browser', 'development'],
    jsx: 'automatic',
    jsxImportSource: 'preact',
    // compat: react and react-dom (and their subpaths, e.g. react/jsx-runtime,
    // react-dom/client) resolve to preact/compat.
    alias: { react: 'preact/compat', 'react-dom': 'preact/compat' },
    loader: { '.js': 'jsx', '.svg': 'text', '.png': 'dataurl', '.jpg': 'dataurl', '.gif': 'dataurl' },
  }),
};
