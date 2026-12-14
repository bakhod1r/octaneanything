// Svelte 4 (4.2.x) source adapter. Class component API: new C({ target, props }),
// $set, $destroy, $on. Compiled with the project's svelte/compiler, generate: 'dom'.
//
// Which package: a user's project has one `svelte`; this adapter applies when its
// major is 4 (by installed version, not by name). A project that holds both majors
// side by side (this repository's tests) installs v4 under the npm alias `svelte4`
// (`svelte4@npm:svelte@^4`); then every `svelte` / `svelte/*` import of the
// original side is redirected to that package.
//
// TRAP guarded here: without the `browser` condition, `svelte` resolves to
// src/runtime/ssr.js, where onMount is a no-op: the component renders but its
// mount effects never run, with no error. The resolve hook refuses that build.
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'esbuild';
import type { SourceKind } from '../types.js';
import type { BundleContext, SourceAdapter } from './types.js';
import { findProjectRoot, importFromProject, packageVersion } from '../project.js';

interface Svelte4Compiler {
  VERSION: string;
  compile(src: string, o: Record<string, unknown>): { js: { code: string }; warnings: { code: string; message: string }[] };
}

const major = (v: string | null): number | null => (v ? Number(v.split('.')[0]) : null);

/** The package that holds Svelte 4 in this project: 'svelte' (major 4), the alias 'svelte4', or null. */
export function svelte4Package(root: string): 'svelte' | 'svelte4' | null {
  if (major(packageVersion(root, 'svelte')) === 4) return 'svelte';
  if (major(packageVersion(root, 'svelte4')) === 4) return 'svelte4';
  return null;
}

/** esbuild path of a resolved svelte runtime file that is the SSR build. */
export const SSR_RUNTIME = /[\\/]svelte4?[\\/]src[\\/]runtime[\\/]ssr\.js$|[\\/]svelte4?[\\/]ssr\.(m?js)$/;

export function svelte4Plugin(ctx: BundleContext): Plugin {
  return {
    name: 'octane-anything:svelte4',
    setup(build) {
      const pkg = svelte4Package(ctx.projectRoot);
      build.onStart(() =>
        pkg ? undefined : { errors: [{ text: 'source "svelte4": no Svelte 4 found in the project (svelte@4, or the alias svelte4@npm:svelte@4)' }] },
      );
      // Redirect svelte -> svelte4 (alias install) and refuse the SSR runtime.
      build.onResolve({ filter: /^svelte(\/.*)?$/ }, async (args) => {
        if (args.pluginData === 'oa-svelte4') return undefined;
        const spec = pkg === 'svelte4' ? args.path.replace(/^svelte/, 'svelte4') : args.path;
        const r = await build.resolve(spec, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: 'oa-svelte4' });
        if (r.errors.length) return { errors: r.errors };
        if (SSR_RUNTIME.test(r.path)) {
          return {
            errors: [{ text: `source "svelte4": "${args.path}" resolved to the SSR build (${r.path}); onMount would never run. The bundle needs the "browser" condition.` }],
          };
        }
        return { path: r.path, sideEffects: r.sideEffects };
      });
      build.onLoad({ filter: /\.svelte$/ }, async (args) => {
        const c = await importFromProject<Svelte4Compiler>(ctx.projectRoot, `${pkg ?? 'svelte'}/compiler`);
        if (major(c.VERSION) !== 4) return { errors: [{ text: `source "svelte4": compiler is svelte ${c.VERSION}, not 4.x` }] };
        const r = c.compile(fs.readFileSync(args.path, 'utf8'), { filename: args.path, generate: 'dom', dev: true, css: 'injected' });
        return { contents: r.js.code, loader: 'js', resolveDir: path.dirname(args.path) };
      });
    },
  };
}

export const svelte4Adapter: SourceAdapter = {
  kind: 'svelte4',
  requires: ['svelte'],
  leftoverImports: [/^svelte4?(\/|$)/],
  // svelte-<hash> scoping classes; whitespace between siblings kept as text. No comment anchors in v4.
  residue: { classes: ['^svelte-[a-z0-9]+$'], interElementWhitespace: true },
  // A .svelte file in a project whose installed Svelte is 4.x. (Register before the Svelte 5 adapter.)
  detect: (file) => /\.svelte$/.test(file) && svelte4Package(findProjectRoot(file)) !== null && major(packageVersion(findProjectRoot(file), 'svelte')) !== 5,
  // Props: plain keys -> component props ($set on rerender; removed keys sent as undefined,
  // since $set is partial). "$events": { name: handler } -> $on(name, e => handler(e.detail)).
  // "onbind:<prop>": called when the component writes a bind:-able prop outward.
  // children (string) -> default slot as one text node.
  runtimeSource: () => `import { tick } from 'svelte';
import { flush } from 'svelte/internal';
function textSlot(holder) {
  return () => {
    let node;
    return {
      c() { node = document.createTextNode(holder.text); holder.node = node; },
      m(target, anchor) { target.insertBefore(node, anchor || null); },
      p() {},
      d(detaching) { if (detaching && node.parentNode) node.parentNode.removeChild(node); },
    };
  };
}
function split(props) {
  const plain = {}, binds = {};
  let children, events = {};
  for (const [k, v] of Object.entries(props)) {
    if (k === 'children') children = v;
    else if (k === '$events') events = v || {};
    else if (k.startsWith('onbind:')) binds[k.slice(7)] = v;
    else plain[k] = v;
  }
  return { plain, events, binds, children };
}
export function mount(container, props, Component) {
  if (typeof Component !== 'function' || !Component.prototype || typeof Component.prototype.$set !== 'function') {
    throw new Error('source "svelte4": the export is not a Svelte 4 client component (no $set); was it compiled for SSR or by Svelte 5?');
  }
  const s = split(props);
  const holder = { text: s.children == null ? '' : String(s.children), node: null };
  const init = { ...s.plain };
  if (s.children != null) { init.$$slots = { default: [textSlot(holder)] }; init.$$scope = { ctx: [] }; }
  const inst = new Component({ target: container, props: init });
  const live = { events: s.events, binds: s.binds };
  const subscribed = new Set();
  const offs = [];
  const sub = (name) => { if (subscribed.has(name)) return; subscribed.add(name); offs.push(inst.$on(name, (e) => live.events[name]?.(e.detail))); };
  Object.keys(s.events).forEach(sub);
  const bound = new Set();
  const bindAll = () => {
    for (const name of Object.keys(live.binds)) {
      const i = inst.$$.props[name];
      if (i !== undefined && !bound.has(name)) { bound.add(name); inst.$$.bound[i] = (v) => live.binds[name]?.(v); }
    }
  };
  bindAll();
  let keys = new Set(Object.keys(s.plain));
  return {
    rerender(next) {
      const n = split(next);
      live.events = n.events; live.binds = n.binds;
      Object.keys(n.events).forEach(sub);
      bindAll();
      if (n.children != null && holder.node) holder.node.data = String(n.children);
      const patch = { ...n.plain };
      for (const k of keys) if (!(k in patch)) patch[k] = undefined;
      keys = new Set(Object.keys(n.plain));
      inst.$set(patch);
    },
    unmount() { offs.forEach((f) => f()); inst.$destroy(); },
  };
}
export async function settle() {
  flush();
  await tick();
  flush();
}
`,
  async plugins(ctx) {
    return [svelte4Plugin(ctx)];
  },
  esbuild: () => ({ bundleFrameworks: true, platform: 'browser', conditions: ['browser', 'development'] }),
};

