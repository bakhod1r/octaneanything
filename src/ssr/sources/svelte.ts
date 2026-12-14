// Svelte 5: generate 'server' + render() from svelte/server. dev must be false: a dev server
// compile crashes in internal/server/dev.js push_element (Symbol(filename)); found in the spike.
import fs from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import type { Plugin } from 'esbuild';
import type { BundleContext } from '../../adapters/types.js';
import { importFromProject } from '../../project.js';
import type { ServerSource } from './types.js';

interface SvelteCompiler {
  compile(src: string, o: Record<string, unknown>): { js: { code: string } };
  compileModule(src: string, o: Record<string, unknown>): { js: { code: string } };
}

function svelteServerPlugin(ctx: BundleContext): Plugin {
  return {
    name: 'octane-anything:ssr-svelte',
    setup(build) {
      build.onLoad({ filter: /\.svelte$/ }, async (args) => {
        const c = await importFromProject<SvelteCompiler>(ctx.projectRoot, 'svelte/compiler');
        try {
          const r = c.compile(fs.readFileSync(args.path, 'utf8'), { filename: args.path, generate: 'server', dev: false, css: 'external' });
          return { contents: r.js.code, loader: 'js', resolveDir: path.dirname(args.path) };
        } catch (e) {
          return { errors: [{ text: (e as Error).message }] };
        }
      });
      build.onLoad({ filter: /\.svelte\.(js|ts)$/ }, async (args) => {
        const c = await importFromProject<SvelteCompiler>(ctx.projectRoot, 'svelte/compiler');
        let src = fs.readFileSync(args.path, 'utf8');
        if (args.path.endsWith('.ts')) src = (await esbuild.transform(src, { loader: 'ts', format: 'esm' })).code;
        const r = c.compileModule(src, { filename: args.path, generate: 'server', dev: false });
        return { contents: r.js.code, loader: 'js', resolveDir: path.dirname(args.path) };
      });
    },
  };
}

export const svelteServer: ServerSource = {
  kind: 'svelte',
  packages: ['svelte'],
  entry: (imp) => `import { render as r } from 'svelte/server';
${imp}
export async function render(p) { const o = r(C, { props: p }); return { html: o.body }; }`,
  plugins: (ctx) => [svelteServerPlugin(ctx)],
};
