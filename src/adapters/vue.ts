// Vue 3 source adapter: single-file components (.vue) compiled with the
// project's @vue/compiler-sfc, and plain defineComponent modules.
// Vue is bundled for the browser (its Node entry is the CJS full build).
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'esbuild';
import type { BundleContext, SourceAdapter } from './types.js';
import { importFromProject, sha256 } from '../project.js';

interface SfcCompiler {
  parse(src: string, o: Record<string, unknown>): { descriptor: SfcDescriptor; errors: unknown[] };
  compileScript(d: SfcDescriptor, o: Record<string, unknown>): { content: string };
  compileTemplate(o: Record<string, unknown>): { code: string; errors: unknown[] };
}
interface SfcDescriptor {
  script: { lang?: string } | null;
  scriptSetup: { lang?: string } | null;
  template: { content: string } | null;
  styles: { scoped?: boolean }[];
}

function vuePlugin(ctx: BundleContext): Plugin {
  return {
    name: 'octane-anything:vue',
    setup(build) {
      build.onLoad({ filter: /\.vue$/ }, async (args) => {
        const sfc = await importFromProject<SfcCompiler>(ctx.projectRoot, '@vue/compiler-sfc');
        const source = fs.readFileSync(args.path, 'utf8');
        const { descriptor, errors } = sfc.parse(source, { filename: args.path, sourceMap: false });
        if (errors.length) return { errors: errors.map((e) => ({ text: String((e as Error).message ?? e) })) };
        const id = sha256(path.relative(ctx.projectRoot, args.path)).slice(0, 8);
        const scoped = descriptor.styles.some((s) => s.scoped);
        const scopeId = scoped ? `data-v-${id}` : undefined;
        const lang = descriptor.scriptSetup?.lang ?? descriptor.script?.lang ?? 'js';
        let code: string;
        if (descriptor.script || descriptor.scriptSetup) {
          const script = sfc.compileScript(descriptor, {
            id,
            isProd: false,
            inlineTemplate: true,
            templateOptions: { compilerOptions: { scopeId } },
          });
          code = script.content.replace(/export default /, 'const __sfc__ = ');
        } else code = 'const __sfc__ = {};';
        if (!descriptor.scriptSetup && descriptor.template) {
          const t = sfc.compileTemplate({ id, source: descriptor.template.content, filename: args.path, scoped, compilerOptions: { scopeId } });
          if (t.errors.length) return { errors: t.errors.map((e) => ({ text: String((e as Error).message ?? e) })) };
          code += `\n${t.code.replace(/export function render/, 'function render')}\n__sfc__.render = render;`;
        }
        if (scopeId) code += `\n__sfc__.__scopeId = ${JSON.stringify(scopeId)};`;
        // Styles are not compared, so they are not compiled or injected.
        code += '\nexport default __sfc__;';
        return { contents: code, loader: lang === 'ts' ? 'ts' : 'js', resolveDir: path.dirname(args.path) };
      });
    },
  };
}

export const vueAdapter: SourceAdapter = {
  kind: 'vue',
  requires: ['vue', '@vue/compiler-sfc'],
  leftoverImports: [/^vue$/, /^@vue\//],
  residue: { attrs: ['^data-v-[0-9a-f]{8}$', '^data-v-app$'] },
  detect(file, source) {
    if (file.endsWith('.vue')) return true;
    return /from\s+['"]vue['"]/.test(source) && /defineComponent|\bh\(/.test(source);
  },
  // Props convention: `children` becomes the default slot; emits are observed as
  // on<Event> listener props (onSave, "onUpdate:modelValue").
  runtimeSource: () => `import { createApp, h, shallowReactive, nextTick } from 'vue';
export function mount(container, props, Component) {
  const state = shallowReactive({ ...props });
  const app = createApp({
    render() {
      const { children, ...rest } = state;
      const slots = children === undefined ? undefined : { default: typeof children === 'function' ? children : () => children };
      return h(Component, rest, slots);
    },
  });
  // Vue's development warnings are framework noise, not behavior.
  app.config.warnHandler = () => {};
  app.mount(container);
  return {
    rerender(next) {
      for (const k of Object.keys(state)) if (!(k in next)) delete state[k];
      Object.assign(state, next);
    },
    unmount() { app.unmount(); },
  };
}
export async function settle() {
  for (let i = 0; i < 3; i++) await nextTick();
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
}
`,
  async plugins(ctx) {
    return [vuePlugin(ctx)];
  },
  esbuild: () => ({
    bundleFrameworks: true,
    platform: 'browser',
    define: {
      'process.env.NODE_ENV': '"development"',
      __VUE_OPTIONS_API__: 'true',
      __VUE_PROD_DEVTOOLS__: 'false',
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
    },
  }),
};
