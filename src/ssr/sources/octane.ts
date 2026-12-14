// Octane: compile(src, file, { mode: 'server' }) + `prerender` from octane/static (settled: async content included).
import fs from 'node:fs';
import type { Plugin } from 'esbuild';
import type { BundleContext } from '../../adapters/types.js';
import { loadOctaneCompiler } from '../../adapters/octane.js';
import type { ServerSource } from './types.js';

function octaneServerPlugin(ctx: BundleContext): Plugin {
  return {
    name: 'octane-anything:ssr-octane',
    setup(build) {
      build.onLoad({ filter: /\.(tsrx|tsx|jsx)$/ }, async (args) => {
        if (/[\\/]node_modules[\\/]/.test(args.path) && !/\.tsrx$/.test(args.path) && !/[\\/]node_modules[\\/]@octanejs[\\/]/.test(args.path)) return undefined;
        const compiler = await loadOctaneCompiler(ctx.projectRoot);
        try {
          const r = compiler.compile(fs.readFileSync(args.path, 'utf8'), args.path, { mode: 'server', dev: true, hmr: false });
          const errors = (r.diagnostics ?? []).filter((d) => d.severity === 'error');
          if (errors.length) return { errors: errors.map((d) => ({ text: `${d.code}: ${d.message}` })) };
          return { contents: r.code, loader: 'ts' };
        } catch (e) {
          return { errors: [{ text: (e as Error).message }] };
        }
      });
    },
  };
}

export const octaneServer: ServerSource = {
  kind: 'octane',
  packages: ['octane'],
  entry: (imp) => `import { prerender } from 'octane/static';
${imp}
export async function render(p) { const r = await prerender(C, p); return { html: r.html }; }`,
  plugins: (ctx) => [octaneServerPlugin(ctx)],
  esbuild: { define: { __OCTANE_PROFILE_ENABLED__: 'false', 'process.env.NODE_ENV': '"development"' } },
};
