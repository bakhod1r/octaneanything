// SolidJS 1.x source adapter. JSX compiled with the project's babel-preset-solid
// (generate: 'dom'); esbuild's JSX transform is wrong for Solid. solid-js is
// bundled with the browser condition (its node entry is the SSR build).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Plugin } from 'esbuild';
import type { BundleContext, SourceAdapter } from './types.js';
import { findProjectRoot, packageVersion } from '../project.js';

interface Babel {
  transformAsync(src: string, o: Record<string, unknown>): Promise<{ code: string } | null>;
}

/** Does plain-JS source contain JSX tags? (a `<Tag ...>`, `</Tag>` or `<>`) */
export function jsxLooking(src: string): boolean {
  return /<\/?[A-Za-z][\w.:-]*(\s[^<>]*)?\/?>|<>|<\/>/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''));
}

function solidPlugin(ctx: BundleContext): Plugin {
  return {
    name: 'octane-anything:solid',
    setup(build) {
      const req = createRequire(path.join(ctx.projectRoot, 'package.json'));
      build.onLoad({ filter: /\.[cm]?[jt]sx$|\.[cm]?js$/ }, async (args) => {
        if (/[\\/]node_modules[\\/]/.test(args.path)) return undefined;
        // A plain .js project file is only compiled when it contains JSX (Solid JSX in .js).
        if (/\.[cm]?js$/.test(args.path) && !jsxLooking(fs.readFileSync(args.path, 'utf8'))) return undefined;
        const babel = req('@babel/core') as Babel;
        const isTs = /\.[cm]?tsx$/.test(args.path);
        const out = await babel.transformAsync(fs.readFileSync(args.path, 'utf8'), {
          filename: args.path,
          babelrc: false,
          configFile: false,
          sourceMaps: 'inline',
          presets: [
            [req.resolve('babel-preset-solid'), { generate: 'dom', hydratable: false, dev: true }],
            ...(isTs ? [[req.resolve('@babel/preset-typescript'), { isTSX: true, allExtensions: true }]] : []),
          ],
        });
        return { contents: out?.code ?? '', loader: 'js' };
      });
    },
  };
}

export const solidAdapter: SourceAdapter = {
  kind: 'solid',
  requires: ['solid-js', 'babel-preset-solid', '@babel/core', '@babel/preset-typescript'],
  leftoverImports: [/^solid-js(\/|$)/],
  // solid-js 2 projects (by installed version) belong to the solid2 adapter.
  detect: (file, source) => /\.[jt]sx$/.test(file) && /from\s+['"]solid-js(\/[^'"]*)?['"]/.test(source) && Number((packageVersion(findProjectRoot(file), 'solid-js') ?? '1').split('.')[0]) !== 2,
  // A Solid component runs once: props live in a store that rerender reconciles,
  // so the mounted component sees new values without remounting.
  runtimeSource: () => `import { render, createComponent } from 'solid-js/web';
import { createStore, reconcile } from 'solid-js/store';
export function mount(container, props, Component) {
  const [store, setStore] = createStore({ ...props });
  let dispose = render(() => createComponent(Component, store), container);
  return {
    rerender(next) { setStore(reconcile({ ...next }, { merge: true })); },
    unmount() { if (dispose) { dispose(); dispose = null; } },
  };
}
export async function settle() {
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  await Promise.resolve();
}
`,
  async plugins(ctx) {
    return [solidPlugin(ctx)];
  },
  esbuild: () => ({
    bundleFrameworks: true,
    platform: 'node',
    conditions: ['browser', 'development'],
    mainFields: ['browser', 'module', 'main'],
  }),
};
