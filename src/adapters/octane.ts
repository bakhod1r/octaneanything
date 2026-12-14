// The Octane target adapter: the one fixed port side. .tsrx (and .tsx/.jsx on
// this side) go through octane/compiler resolved from the target project.
import fs from 'node:fs';
import type { Plugin } from 'esbuild';
import type { BundleContext, SourceAdapter } from './types.js';
import { importFromProject } from '../project.js';

export interface OctaneDiagnostic {
  code: string;
  severity: string;
  message: string;
  filename?: string;
  start?: { line: number; column: number };
}

interface OctaneCompiler {
  compile(source: string, filename: string, options: Record<string, unknown>): { code: string; diagnostics?: OctaneDiagnostic[] };
}

export async function loadOctaneCompiler(root: string): Promise<OctaneCompiler> {
  return importFromProject<OctaneCompiler>(root, 'octane/compiler');
}

/** Compile one file; collects diagnostics. A parse error becomes a diagnostic of severity "error". */
export async function compileOctane(root: string, file: string): Promise<{ code: string | null; diagnostics: OctaneDiagnostic[] }> {
  const compiler = await loadOctaneCompiler(root);
  const source = fs.readFileSync(file, 'utf8');
  try {
    const r = compiler.compile(source, file, { mode: 'client', dev: true, hmr: false });
    return { code: r.code, diagnostics: r.diagnostics ?? [] };
  } catch (e) {
    return { code: null, diagnostics: [{ code: 'OCTANE_COMPILE_ERROR', severity: 'error', message: (e as Error).message, filename: file }] };
  }
}

export function octanePlugin(ctx: BundleContext): Plugin {
  return {
    name: 'octane-anything:octane',
    setup(build) {
      build.onLoad({ filter: /\.(tsrx|tsx|jsx)$/ }, async (args) => {
        // Packages ship plain JS, except Octane bindings (@octanejs/*) and any package
        // whose source is .tsrx: those go through the compiler like the port's own files.
        if (/[\\/]node_modules[\\/]/.test(args.path) && !/\.tsrx$/.test(args.path) && !/[\\/]node_modules[\\/]@octanejs[\\/]/.test(args.path)) return undefined;
        const r = await compileOctane(ctx.projectRoot, args.path);
        const errors = r.diagnostics.filter((d) => d.severity === 'error');
        if (r.code === null || errors.length) {
          return { errors: errors.map((d) => ({ text: `${d.code}: ${d.message}` })) };
        }
        return { contents: r.code, loader: 'ts' };
      });
    },
  };
}

export const octaneAdapter: SourceAdapter = {
  kind: 'octane',
  requires: ['octane'],
  leftoverImports: [],
  // octane stays external (one runtime instance); the source frameworks stay external so
  // gate sees and blocks them; everything else, @octanejs bindings included, is bundled.
  externals: [/^octane(\/|$)/, /^(react|react-dom|scheduler)(\/|$)/, /^(vue|@vue\/.*)$/, /^svelte(\/|$)/, /^solid-js(\/|$)/, /^@angular\//],
  detect: (file) => /\.tsrx$/.test(file),
  runtimeSource: () => `import { createRoot, act as octaneAct } from 'octane';
export function mount(container, props, Component) {
  const root = createRoot(container);
  root.render(Component, props);
  return {
    rerender(next) { root.render(Component, next); },
    unmount() { root.unmount(); },
  };
}
export function act(fn) {
  return octaneAct(async () => { await fn(); });
}
`,
  async plugins(ctx) {
    return [octanePlugin(ctx)];
  },
};
