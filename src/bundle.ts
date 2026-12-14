// Bundle one side of a unit with esbuild, inside the target project so that
// bare imports (react, octane, ...) resolve from its node_modules at runtime.
import fs from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import { isBuiltin } from 'node:module';
import type { BundleContext, SourceAdapter } from './adapters/types.js';
import { sha256 } from './project.js';

export interface BundleResult {
  file: string;
  /** Every bare import left external, as written. */
  externals: string[];
  /** Local input files (absolute, outside node_modules). */
  inputs: string[];
  /** For each external import: the file that imports it and the chain from the component. */
  importers: { spec: string; file: string; chain: string[] }[];
  /** Each relative import of a local file and the file it resolved to (repo-relative). */
  resolutions: { from: string; spec: string; file: string }[];
}

/** Port side resolves .tsrx first; the original side never resolves .tsrx. */
const PORT_EXTENSIONS = ['.tsrx', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.json'];
const ORIGINAL_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.vue', '.svelte', '.json'];

const noTsrxOnOriginal: esbuild.Plugin = {
  name: 'octane-anything:no-tsrx',
  setup(build) {
    build.onResolve({ filter: /\.tsrx$/ }, (args) => ({
      errors: [{ text: `the original imports a .tsrx file (${args.path}); an original must import originals` }],
    }));
  },
};

const cssEmpty: esbuild.Plugin = {
  name: 'octane-anything:css',
  setup(build) {
    // Styling is not compared; CSS imports load as nothing so Node can run the bundle.
    build.onResolve({ filter: /\.(css|scss|sass|less|styl)(\?.*)?$/ }, (args) => ({ path: args.path, namespace: 'oa-empty' }));
    build.onLoad({ filter: /.*/, namespace: 'oa-empty' }, () => ({ contents: '', loader: 'js' }));
  },
};

export async function bundleSide(adapter: SourceAdapter, ctx: BundleContext, label: string): Promise<BundleResult> {
  const dir = path.join(ctx.projectRoot, 'node_modules', '.cache', 'octane-anything', sha256(ctx.file + '#' + ctx.exportName).slice(0, 12));
  fs.mkdirSync(dir, { recursive: true });
  const runtimeFile = path.join(dir, `${label}.runtime.mjs`);
  const runtime = ctx.adapterModule
    ? `export * from ${JSON.stringify(ctx.adapterModule)};\n`
    : adapter.runtimeSource(ctx);
  fs.writeFileSync(runtimeFile, runtime);
  if (!ctx.adapterModule) for (const [name, src] of Object.entries(adapter.extraFiles?.(ctx) ?? {})) fs.writeFileSync(path.join(dir, name), src);
  const entry = path.join(dir, `${label}.entry.mjs`);
  const imp = ctx.exportName === 'default'
    ? `import component from ${JSON.stringify(ctx.file)};`
    : `import { ${ctx.exportName} as component } from ${JSON.stringify(ctx.file)};`;
  fs.writeFileSync(entry, `import * as runtime from ${JSON.stringify(runtimeFile)};\n${imp}\nexport { runtime, component };\n`);
  const out = path.join(dir, `${label}.bundle.mjs`);
  const { bundleFrameworks, ...extra } = (adapter.esbuild?.(ctx) ?? {}) as Record<string, unknown> & { bundleFrameworks?: boolean };
  const options: esbuild.BuildOptions = {
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    target: 'es2022',
    outfile: out,
    write: false,
    metafile: true,
    logLevel: 'silent',
    // Inline source maps let the child tell framework console output (node_modules) from user code.
    sourcemap: 'external',
    packages: 'external',
    absWorkingDir: ctx.projectRoot,
    define: { 'process.env.NODE_ENV': '"development"' },
    resolveExtensions: label === 'port' ? PORT_EXTENSIONS : ORIGINAL_EXTENSIONS,
    loader: { '.svg': 'text', '.png': 'dataurl', '.jpg': 'dataurl', '.gif': 'dataurl' },
    ...extra,
    plugins: [cssEmpty, ...(label === 'port' ? [] : [noTsrxOnOriginal]), ...(await adapter.plugins(ctx)), ...((extra.plugins as esbuild.Plugin[]) ?? [])],
  };
  // Some frameworks must be bundled (browser build, one instance shared with the runtime module).
  if (bundleFrameworks) delete options.packages;
  else if (adapter.externals && !ctx.adapterModule) {
    delete options.packages;
    options.conditions = ['browser', 'import', 'module', 'default'];
    // Bundled CommonJS libraries require() the external framework: give the ESM bundle a require.
    options.banner = { js: "import { createRequire as __oaCreateRequire } from 'node:module';\nconst require = __oaCreateRequire(import.meta.url);" };
    options.mainFields = ['browser', 'module', 'main'];
    const keep = adapter.externals;
    options.plugins!.unshift({
      name: 'octane-anything:externals',
      setup(build) {
        build.onResolve({ filter: /^[^./]/ }, (args) => {
          if (args.path.startsWith('node:') || isBuiltin(args.path)) return { path: args.path, external: true };
          if (keep.some((re) => re.test(args.path))) return { path: args.path, external: true };
          return undefined;
        });
      },
    });
  }
  const result = await esbuild.build(options) as esbuild.BuildResult & { metafile: esbuild.Metafile; outputFiles: esbuild.OutputFile[] };
  // Source map paths are made absolute: Node resolves relative ones against the bundle's
  // real path, which is wrong when node_modules is a symlink into another project.
  const js = result.outputFiles.find((f) => f.path.endsWith('.mjs'))!;
  const mapFile = result.outputFiles.find((f) => f.path.endsWith('.map'));
  let code = js.text.replace(/\n\/\/# sourceMappingURL=.*\s*$/, '\n');
  // CommonJS default-export interop as app bundlers (Vite, webpack) do it: honour __esModule
  // even when the importing file is ESM ("type": "module"), where esbuild follows Node instead.
  code = code.replace(/__toESM\((\w+\(\)), 1\)/g, '__toESM($1)');
  if (mapFile) {
    const map = JSON.parse(mapFile.text) as { sources: string[]; sourceRoot?: string };
    map.sources = map.sources.map((src) => (/^[a-z-]+:/.test(src) ? src : path.resolve(path.dirname(out), src)));
    delete map.sourceRoot;
    code += `//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}\n`;
  }
  fs.writeFileSync(out, code);
  const externals = new Set<string>();
  const inputs: string[] = [];
  const parents = new Map<string, string>();
  const importers: BundleResult['importers'] = [];
  const resolutions: BundleResult['resolutions'] = [];
  const rel = (f: string) => path.relative(ctx.projectRoot, path.resolve(ctx.projectRoot, f)).split(path.sep).join('/');
  const entries = Object.entries(result.metafile.inputs);
  for (const [file, info] of entries) {
    for (const im of info.imports) if (!im.external && !parents.has(im.path)) parents.set(im.path, file);
  }
  for (const [file, info] of entries) {
    if (/\.(entry|runtime)\.mjs$/.test(file) || file.startsWith('oa-empty:')) continue;
    if (!/(^|[\\/])node_modules[\\/]/.test(file)) inputs.push(path.resolve(ctx.projectRoot, file));
    for (const im of info.imports) {
      const original = (im as { original?: string }).original;
      if (!im.external && original && original.startsWith('.') && !/(^|[\\/])node_modules[\\/]/.test(im.path)) {
        resolutions.push({ from: rel(file), spec: original, file: rel(im.path) });
      }
      if (!im.external) continue;
      externals.add(im.path);
      const chain: string[] = [];
      let cur: string | undefined = file;
      while (cur && !/\.entry\.mjs$/.test(cur) && chain.length < 20) {
        chain.unshift(rel(cur));
        cur = parents.get(cur);
      }
      importers.push({ spec: im.path, file: rel(file), chain });
    }
  }
  return { file: out, externals: [...externals], inputs, importers, resolutions };
}
