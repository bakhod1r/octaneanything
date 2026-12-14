// Solid 2.x source adapter. EXPERIMENTAL.
//
// Solid 2 moved render to @solidjs/web and createStore/reconcile/flush into
// solid-js. No matched compiler/runtime pair is pinnable today: @solidjs/web
// 2.0.5 reads delegated handlers from `el._$$click`, while the newest
// babel-preset-solid 2.x (2.0.0-rc.2) emits `el.$$click`. Clicks and typing then
// silently do nothing. This adapter:
//   1. reads the runtime's EVENT_KEY and the key the compiler emits (it compiles
//      a probe), and rewrites the compiled keys when they differ;
//   2. at mount, renders a probe button compiled by the same pipeline, clicks it,
//      and refuses to record when the handler did not run.
// Solid 2 and Solid 1 cannot share one node_modules (@solidjs/web peer-depends on
// solid-js 2): a project has one major; detection is by installed version.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Plugin } from 'esbuild';
import { jsxLooking } from './solid.js';
import type { SourceKind } from '../types.js';
import type { BundleContext, SourceAdapter } from './types.js';
import { findProjectRoot, packageDir, packageVersion } from '../project.js';

interface Babel {
  transformAsync(src: string, o: Record<string, unknown>): Promise<{ code: string } | null>;
}

const major = (v: string | null): number | null => (v ? Number(v.split('.')[0]) : null);

export function solidMajor(root: string): number | null {
  return major(packageVersion(root, 'solid-js'));
}

/** EVENT_KEY of the installed @solidjs/web client build ("_$$" in 2.0.x), or null. */
export function runtimeEventKey(root: string): string | null {
  const dir = packageDir(root, '@solidjs/web');
  if (!dir) return null;
  for (const f of ['dist/web.dev.js', 'dist/web.js']) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) continue;
    const m = /const EVENT_KEY\s*=\s*"([^"]*)"/.exec(fs.readFileSync(p, 'utf8'));
    if (m) return m[1]!;
  }
  return null;
}

async function compile(root: string, file: string, src: string): Promise<string> {
  const req = createRequire(path.join(root, 'package.json'));
  const babel = req('@babel/core') as Babel;
  const isTs = /\.[cm]?tsx$/.test(file);
  const out = await babel.transformAsync(src, {
    filename: file,
    babelrc: false,
    configFile: false,
    sourceMaps: 'inline',
    presets: [
      [req.resolve('babel-preset-solid'), { generate: 'dom', hydratable: false, dev: true }],
      ...(isTs ? [[req.resolve('@babel/preset-typescript'), { isTSX: true, allExtensions: true }]] : []),
    ],
  });
  return out?.code ?? '';
}

/** The delegated-event key prefix the compiler emits ("$$" for rc.2), from a probe compile. */
export async function compilerEventKey(root: string): Promise<string | null> {
  const code = await compile(root, 'probe.jsx', 'export const P = (p) => <button onClick={() => p.hit()}>x</button>;');
  const m = /\.([_$A-Za-z]*?)click\s*=/.exec(code);
  return m ? m[1]! : null;
}

/** Rewrite `.<from>name =` to `.<to>name =` (delegated handler and its Data slot). */
export function rewriteEventKeys(code: string, from: string, to: string): string {
  if (from === to) return code;
  const esc = from.replace(/[$]/g, '\\$');
  return code.replace(new RegExp(`\\.${esc}([A-Za-z]+)\\s*=`, 'g'), (_m, name: string) => `.${to}${name} =`);
}

function solid2Plugin(ctx: BundleContext): Plugin {
  return {
    name: 'octane-anything:solid2',
    setup(build) {
      let keys: { from: string; to: string } | null = null;
      build.onStart(async () => {
        const m = solidMajor(ctx.projectRoot);
        if (m !== 2) return { errors: [{ text: `source "solid2": solid-js ${packageVersion(ctx.projectRoot, 'solid-js') ?? '(none)'} found; needs solid-js 2.x with @solidjs/web` }] };
        const to = runtimeEventKey(ctx.projectRoot);
        if (to === null) return { errors: [{ text: 'source "solid2": @solidjs/web not found or its EVENT_KEY could not be read' }] };
        const from = await compilerEventKey(ctx.projectRoot);
        if (from === null) return { errors: [{ text: 'source "solid2": babel-preset-solid emitted no delegated click handler for the probe' }] };
        keys = { from, to };
        return undefined;
      });
      build.onLoad({ filter: /\.[cm]?[jt]sx$|\.[cm]?js$/ }, async (args) => {
        // Skip packages, but compile the adapter's probe written in node_modules/.cache.
        if (/[\\/]node_modules[\\/]/.test(args.path) && !/[\\/]\.cache[\\/]octane-anything[\\/]/.test(args.path)) return undefined;
        // A plain .js project file is only compiled when it contains JSX.
        if (/\.[cm]?js$/.test(args.path) && (/[\\/]node_modules[\\/]/.test(args.path) || !jsxLooking(fs.readFileSync(args.path, 'utf8')))) return undefined;
        let code = await compile(ctx.projectRoot, args.path, fs.readFileSync(args.path, 'utf8'));
        if (keys) code = rewriteEventKeys(code, keys.from, keys.to);
        return { contents: code, loader: 'js' };
      });
    },
  };
}

const PROBE = `export function Probe(props) {
  return <button type="button" onClick={() => props.hit()}>probe</button>;
}
`;

export const solid2Adapter: SourceAdapter = {
  kind: 'solid2',
  requires: ['solid-js', '@solidjs/web', 'babel-preset-solid', '@babel/core', '@babel/preset-typescript'],
  leftoverImports: [/^solid-js(\/|$)/, /^@solidjs\//],
  detect(file, source) {
    if (!/\.[jt]sx$/.test(file)) return false;
    if (/from\s+['"]@solidjs\/web['"]/.test(source)) return true;
    return /from\s+['"]solid-js['"]/.test(source) && solidMajor(findProjectRoot(file)) === 2;
  },
  extraFiles: () => ({ 'solid2-probe.jsx': PROBE }),
  runtimeSource: () => `import { createComponent, createStore, reconcile, flush } from 'solid-js';
import { render, isServer } from '@solidjs/web';
import { Probe } from './solid2-probe.jsx';
// Self-check: a delegated click must reach its handler, else the compiler and
// runtime disagree on the event key and every recorded click would do nothing.
function probeEvents() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  let hit = false;
  const dispose = render(() => createComponent(Probe, { hit: () => { hit = true; } }), host);
  flush();
  host.querySelector('button')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  dispose();
  host.remove();
  if (!hit) {
    const msg = 'source "solid2" (experimental): a click on a probe did not reach its handler. The installed babel-preset-solid and @solidjs/web disagree on the delegated event key; refusing to record a component whose events do nothing.';
    // The runner records mount errors as observations; also say it on stderr so it is not missed.
    globalThis.process?.stderr?.write?.('octane-anything: ' + msg + '\\n');
    throw new Error(msg);
  }
}
let checked = false;
export function mount(container, props, Component) {
  if (isServer) throw new Error('source "solid2": the server build of @solidjs/web was bundled');
  if (!checked) { probeEvents(); checked = true; }
  const [store, setStore] = createStore({ ...props });
  let dispose = render(() => createComponent(Component, store), container);
  return {
    rerender(next) { setStore(reconcile({ ...next }, 'id')); },
    unmount() { if (dispose) { dispose(); dispose = null; } },
  };
}
export async function settle() {
  flush();
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  flush();
  await Promise.resolve();
}
`,
  async plugins(ctx) {
    return [solid2Plugin(ctx)];
  },
  // Solid 2 export maps list node before browser: platform 'node' would pick the server build.
  esbuild: () => ({ bundleFrameworks: true, platform: 'browser', conditions: ['development'] }),
};
