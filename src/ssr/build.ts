// esbuild bundles for the SSR check, written next to the other bundles in the project's
// node_modules/.cache/octane-anything so bare imports resolve from the project at run time.
// bundleSide in src/bundle.ts is not reused: its output names are shared with gate, which
// may run at the same time, and it cannot add a hydrate entry (see report: "should be shared").
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isBuiltin } from 'node:module';
import * as esbuild from 'esbuild';
import type { BundleContext } from '../adapters/types.js';
import { octaneAdapter } from '../adapters/index.js';
import { octanePlugin } from '../adapters/octane.js';
import { sha256 } from '../project.js';
import type { ServerSource } from './sources/types.js';
import { permissionFlags, type PortSandbox } from './sandbox.js';

const PORT_EXTENSIONS = ['.tsrx', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.json'];
const ORIGINAL_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.vue', '.svelte', '.json'];

const cssEmpty: esbuild.Plugin = {
  name: 'octane-anything:ssr-css',
  setup(build) {
    build.onResolve({ filter: /\.(css|scss|sass|less|styl)(\?.*)?$/ }, (args) => ({ path: args.path, namespace: 'oa-empty' }));
    build.onLoad({ filter: /.*/, namespace: 'oa-empty' }, () => ({ contents: '', loader: 'js' }));
  },
};

const noTsrxOnOriginal: esbuild.Plugin = {
  name: 'octane-anything:ssr-no-tsrx',
  setup(build) {
    build.onResolve({ filter: /\.tsrx$/ }, (args) => ({ errors: [{ text: `the original imports a .tsrx file (${args.path}); an original must import originals` }] }));
  },
};

function cacheDir(ctx: BundleContext, tag: string): string {
  const dir = path.join(ctx.projectRoot, 'node_modules', '.cache', 'octane-anything', `ssr-${tag}-${sha256(ctx.file + '#' + ctx.exportName).slice(0, 12)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const importLine = (ctx: BundleContext) =>
  ctx.exportName === 'default' ? `import C from ${JSON.stringify(ctx.file)};` : `import { ${ctx.exportName} as C } from ${JSON.stringify(ctx.file)};`;

export interface Built {
  file: string;
  inputs: string[];
}

function inputsOf(meta: esbuild.Metafile, root: string): string[] {
  return Object.keys(meta.inputs)
    .filter((f) => !/(^|[\\/])node_modules[\\/]/.test(f) && !f.startsWith('oa-empty:') && !/\.entry\.mjs$/.test(f))
    .map((f) => path.resolve(root, f));
}

/** Server bundle: Node ESM exporting render(props) -> { html }. Every package stays external. */
export async function bundleServer(ctx: BundleContext, spec: ServerSource, side: 'original' | 'port'): Promise<Built> {
  const dir = cacheDir(ctx, `server-${side}`);
  const entry = path.join(dir, 'server.entry.mjs');
  fs.writeFileSync(entry, spec.entry(importLine(ctx)));
  const out = path.join(dir, 'server.bundle.mjs');
  const extra = (spec.esbuild ?? {}) as esbuild.BuildOptions;
  const r = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'es2022',
    packages: 'external',
    outfile: out,
    metafile: true,
    logLevel: 'silent',
    absWorkingDir: ctx.projectRoot,
    resolveExtensions: side === 'port' ? PORT_EXTENSIONS : ORIGINAL_EXTENSIONS,
    loader: { '.svg': 'text', '.png': 'dataurl', '.jpg': 'dataurl', '.gif': 'dataurl' },
    ...extra,
    define: { 'process.env.NODE_ENV': '"development"', ...(extra.define ?? {}) },
    plugins: [cssEmpty, ...(side === 'port' ? [] : [noTsrxOnOriginal]), ...spec.plugins(ctx)],
  });
  return { file: out, inputs: inputsOf(r.metafile!, ctx.projectRoot) };
}

/**
 * Client bundle of the port: exports `runtime` (mount, hydrate, act) and `component`.
 * Same externals and plugin as the Octane adapter's bundle, plus hydrateRoot.
 */
export async function bundlePortClient(ctx: BundleContext): Promise<Built> {
  const dir = cacheDir(ctx, 'client-port');
  const runtimeFile = path.join(dir, 'client.runtime.mjs');
  fs.writeFileSync(
    runtimeFile,
    `import { createRoot, hydrateRoot, act as octaneAct } from 'octane';
export function mount(container, props, Component) {
  const root = createRoot(container);
  root.render(Component, props);
  return { rerender(next) { root.render(Component, next); }, unmount() { root.unmount(); } };
}
export function hydrate(container, props, Component, onRecoverableError) {
  const root = hydrateRoot(container, Component, props, { onRecoverableError });
  return { rerender(next) { root.render(Component, next); }, unmount() { root.unmount(); } };
}
export function act(fn) { return octaneAct(async () => { await fn(); }); }
`,
  );
  const entry = path.join(dir, 'client.entry.mjs');
  const imp = ctx.exportName === 'default' ? `import component from ${JSON.stringify(ctx.file)};` : `import { ${ctx.exportName} as component } from ${JSON.stringify(ctx.file)};`;
  fs.writeFileSync(entry, `import * as runtime from ${JSON.stringify(runtimeFile)};\n${imp}\nexport { runtime, component };\n`);
  const out = path.join(dir, 'client.bundle.mjs');
  const keep = octaneAdapter.externals ?? [];
  const r = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['browser', 'module', 'main'],
    conditions: ['browser', 'import', 'module', 'default'],
    target: 'es2022',
    outfile: out,
    // Stack frames map back to the port's own files: the fake clock decides whose timer a call is by them.
    sourcemap: 'external',
    write: false,
    metafile: true,
    logLevel: 'silent',
    absWorkingDir: ctx.projectRoot,
    define: { 'process.env.NODE_ENV': '"development"' },
    resolveExtensions: PORT_EXTENSIONS,
    loader: { '.svg': 'text', '.png': 'dataurl', '.jpg': 'dataurl', '.gif': 'dataurl' },
    banner: { js: "import { createRequire as __oaCreateRequire } from 'node:module';\nconst require = __oaCreateRequire(import.meta.url);" },
    plugins: [
      {
        name: 'octane-anything:ssr-externals',
        setup(build) {
          build.onResolve({ filter: /^[^./]/ }, (args) => {
            if (args.path.startsWith('node:') || isBuiltin(args.path)) return { path: args.path, external: true };
            if (keep.some((re) => re.test(args.path))) return { path: args.path, external: true };
            return undefined;
          });
        },
      },
      cssEmpty,
      octanePlugin(ctx),
    ],
  });
  // Inline map with absolute sources (as the runner's bundles have): frames resolve to the port's own files.
  const js = r.outputFiles!.find((f) => f.path.endsWith('.mjs'))!;
  const mapFile = r.outputFiles!.find((f) => f.path.endsWith('.map'));
  let code = js.text.replace(/\n\/\/# sourceMappingURL=.*\s*$/, '\n');
  if (mapFile) {
    const map = JSON.parse(mapFile.text) as { sources: string[]; sourceRoot?: string };
    map.sources = map.sources.map((src) => (/^[a-z-]+:/.test(src) ? src : path.resolve(path.dirname(out), src)));
    delete map.sourceRoot;
    code += `//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}\n`;
  }
  fs.writeFileSync(out, code);
  return { file: out, inputs: inputsOf(r.metafile!, ctx.projectRoot) };
}

// ------------------------------------------------------------------ child scripts

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL_ROOT = path.resolve(HERE, '..', '..');

/** Absolute path of a runnable child script: dist/ssr/<name>.js when running from dist, else bundled from src/ssr/<name>.ts. */
export async function childScript(name: 'server-child' | 'hydrate-child'): Promise<string> {
  const js = path.join(HERE, `${name}.js`);
  if (fs.existsSync(js)) return js;
  const ts = path.join(HERE, `${name}.ts`);
  const dir = path.join(TOOL_ROOT, 'node_modules', '.cache', 'octane-anything', 'ssr-child');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${name}.mjs`);
  await esbuild.build({ entryPoints: [ts], bundle: true, format: 'esm', platform: 'node', packages: 'external', outfile: out, logLevel: 'silent', target: 'es2022' });
  return out;
}

export interface ChildOutcome {
  code: number | null;
  stderr: string;
  out: unknown | null;
}

/** Run a child script with a job object; the child writes JSON to job.out. With a sandbox (port side) the permission model applies when active. */
export async function runChild(script: string, job: Record<string, unknown>, cwd: string, timeoutMs: number, sandbox?: PortSandbox): Promise<ChildOutcome> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-ssr-'));
  try {
    const outFile = path.join(tmp, 'out.json');
    const jobFile = path.join(tmp, 'job.json');
    // Under the permission model Node's module loader readlinks symlinked ancestors (macOS /var, /tmp), which is denied: hand it the real path.
    const bundle = sandbox && typeof job.bundle === 'string' ? fs.realpathSync(job.bundle) : job.bundle;
    fs.writeFileSync(jobFile, JSON.stringify({ ...job, ...(bundle ? { bundle } : {}), out: outFile }));
    const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [...(sandbox ? permissionFlags(sandbox, tmp) : []), '--enable-source-maps', script, jobFile], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_ENV: 'development' } });
      let err = '';
      child.stderr.on('data', (d) => { err += String(d); });
      child.stdout.on('data', () => {});
      const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
      child.on('close', (c) => { clearTimeout(timer); resolve({ code: c, stderr: err }); });
    });
    let out: unknown | null = null;
    if (fs.existsSync(outFile)) out = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    return { code, stderr, out };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
