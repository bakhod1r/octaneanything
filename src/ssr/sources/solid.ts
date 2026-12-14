// Solid 1.x: babel-preset-solid generate 'ssr', hydratable: true; renderToStringAsync waits for resources.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Plugin } from 'esbuild';
import type { BundleContext } from '../../adapters/types.js';
import type { ServerSource } from './types.js';

interface Babel {
  transformAsync(src: string, o: Record<string, unknown>): Promise<{ code: string } | null>;
}

function solidServerPlugin(ctx: BundleContext): Plugin {
  return {
    name: 'octane-anything:ssr-solid',
    setup(build) {
      const req = createRequire(path.join(ctx.projectRoot, 'package.json'));
      build.onLoad({ filter: /\.[cm]?[jt]sx$/ }, async (args) => {
        if (/[\\/]node_modules[\\/]/.test(args.path)) return undefined;
        const babel = req('@babel/core') as Babel;
        const isTs = /\.[cm]?tsx$/.test(args.path);
        const out = await babel.transformAsync(fs.readFileSync(args.path, 'utf8'), {
          filename: args.path,
          babelrc: false,
          configFile: false,
          presets: [
            [req.resolve('babel-preset-solid'), { generate: 'ssr', hydratable: true, dev: true }],
            ...(isTs ? [[req.resolve('@babel/preset-typescript'), { isTSX: true, allExtensions: true }]] : []),
          ],
        });
        return { contents: out?.code ?? '', loader: 'js', resolveDir: path.dirname(args.path) };
      });
    },
  };
}

export const solidServer: ServerSource = {
  kind: 'solid',
  packages: ['solid-js', 'babel-preset-solid'],
  entry: (imp) => `import { renderToStringAsync } from 'solid-js/web';
import { createComponent } from 'solid-js';
${imp}
export async function render(p) { return { html: await renderToStringAsync(() => createComponent(C, p)) }; }`,
  plugins: (ctx) => [solidServerPlugin(ctx)],
};
