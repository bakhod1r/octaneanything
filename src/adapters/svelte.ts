// Svelte 5 source adapter. .svelte compiled with the project's svelte/compiler
// (generate: 'client'), .svelte.js/.svelte.ts rune modules through compileModule.
// Svelte is bundled with the browser condition: its default export is the server build.
import fs from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import type { Plugin } from 'esbuild';
import type { BundleContext, SourceAdapter } from './types.js';
import { findProjectRoot, importFromProject, packageVersion } from '../project.js';
import { UNWRAP_ATTR } from '../normalize.js';

interface SvelteCompiler {
  compile(src: string, o: Record<string, unknown>): { js: { code: string }; warnings: { code: string; message: string }[] };
  compileModule(src: string, o: Record<string, unknown>): { js: { code: string }; warnings: { code: string; message: string }[] };
}

function sveltePlugin(ctx: BundleContext): Plugin {
  return {
    name: 'octane-anything:svelte',
    setup(build) {
      build.onLoad({ filter: /\.svelte$/ }, async (args) => {
        const c = await importFromProject<SvelteCompiler>(ctx.projectRoot, 'svelte/compiler');
        const r = c.compile(fs.readFileSync(args.path, 'utf8'), { filename: args.path, generate: 'client', dev: true, css: 'external' });
        return { contents: r.js.code, loader: 'js', resolveDir: path.dirname(args.path) };
      });
      build.onLoad({ filter: /\.svelte\.(js|ts)$/ }, async (args) => {
        const c = await importFromProject<SvelteCompiler>(ctx.projectRoot, 'svelte/compiler');
        let src = fs.readFileSync(args.path, 'utf8');
        if (args.path.endsWith('.ts')) src = (await esbuild.transform(src, { loader: 'ts', format: 'esm' })).code;
        const r = c.compileModule(src, { filename: args.path, generate: 'client', dev: true });
        return { contents: r.js.code, loader: 'js', resolveDir: path.dirname(args.path) };
      });
    },
  };
}

// Props live in $state.raw behind a Proxy so a rerender updates the mounted
// component in place (state kept) and prop values are not deep-proxied.
const PROPS_HELPER = `export function createPropsBox(initial, onBind) {
  let current = $state.raw({ ...initial });
  const write = (k, v) => {
    current = { ...current, [k]: v };
    if (typeof k === 'string' && !k.startsWith('$$')) onBind(k, v);
  };
  const props = new Proxy({}, {
    get: (_, k) => current[k],
    has: (_, k) => k in current,
    ownKeys: () => Reflect.ownKeys(current),
    set: (_, k, v) => { write(k, v); return true; },
    getOwnPropertyDescriptor: (_, k) => (k in current ? { get: () => current[k], set: (v) => write(k, v), enumerable: true, configurable: true } : undefined),
  });
  return { props, set(next) { current = { ...next }; } };
}
`;

export const svelteAdapter: SourceAdapter = {
  kind: 'svelte',
  requires: ['svelte'],
  leftoverImports: [/^svelte(\/|$)/],
  // Svelte keeps the whitespace between sibling elements as text nodes.
  residue: { classes: ['^svelte-[a-z0-9]+$'], interElementWhitespace: true },
  // Svelte 4 projects (by installed version) belong to the svelte4 adapter.
  detect: (file) => /\.svelte$/.test(file) && Number((packageVersion(findProjectRoot(file), 'svelte') ?? '5').split('.')[0]) !== 4,
  extraFiles: () => ({ 'svelte-props.svelte.js': PROPS_HELPER }),
  // children: a string becomes a raw snippet; Svelte needs one root element, so
  // it is wrapped in a span the normalizer removes. Legacy createEventDispatcher
  // events arrive through the "$events" prop ({ name: handler }). A component's
  // write to a $bindable prop calls the "onbind:<prop>" prop, if given.
  runtimeSource: () => `import { mount as svelteMount, unmount as svelteUnmount, flushSync, tick, createRawSnippet } from 'svelte';
import { createPropsBox } from './svelte-props.svelte.js';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
function toProps(p) {
  if (typeof p.children !== 'string' && typeof p.children !== 'number') return p;
  const text = esc(p.children);
  return { ...p, children: createRawSnippet(() => ({ render: () => '<span ${UNWRAP_ATTR}="">' + text + '</span>' })) };
}
export function mount(container, props, Component) {
  const { $events, ...rest } = props;
  let box;
  box = createPropsBox(toProps(rest), (k, v) => box.props['onbind:' + k]?.(v));
  const instance = svelteMount(Component, { target: container, props: box.props, events: $events });
  return {
    rerender(next) { const { $events: _e, ...r } = next; box.set(toProps(r)); },
    unmount() { return svelteUnmount(instance); },
  };
}
export async function settle() {
  flushSync();
  await tick();
  flushSync();
}
`,
  async plugins(ctx) {
    return [sveltePlugin(ctx)];
  },
  esbuild: () => ({ bundleFrameworks: true, platform: 'browser', conditions: ['browser', 'development'] }),
};
