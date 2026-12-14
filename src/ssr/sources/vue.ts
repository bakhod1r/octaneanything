// Vue 3: SFC compiled with ssr: true, rendered with @vue/server-renderer.
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'esbuild';
import type { BundleContext } from '../../adapters/types.js';
import { importFromProject, sha256 } from '../../project.js';
import type { ServerSource } from './types.js';

interface Sfc {
  parse(src: string, o: Record<string, unknown>): { descriptor: Descriptor; errors: unknown[] };
  compileScript(d: Descriptor, o: Record<string, unknown>): { content: string };
  compileTemplate(o: Record<string, unknown>): { code: string; errors: unknown[] };
}
interface Descriptor {
  script: { lang?: string } | null;
  scriptSetup: { lang?: string } | null;
  template: { content: string } | null;
  styles: { scoped?: boolean }[];
}

function vueServerPlugin(ctx: BundleContext): Plugin {
  return {
    name: 'octane-anything:ssr-vue',
    setup(build) {
      build.onLoad({ filter: /\.vue$/ }, async (args) => {
        const sfc = await importFromProject<Sfc>(ctx.projectRoot, '@vue/compiler-sfc');
        const { descriptor, errors } = sfc.parse(fs.readFileSync(args.path, 'utf8'), { filename: args.path, sourceMap: false });
        if (errors.length) return { errors: errors.map((e) => ({ text: String((e as Error).message ?? e) })) };
        // Same id formula as the client adapter, so data-v-<id> matches its residue rule.
        const id = sha256(path.relative(ctx.projectRoot, args.path)).slice(0, 8);
        const scoped = descriptor.styles.some((s) => s.scoped);
        const scopeId = scoped ? `data-v-${id}` : undefined;
        const lang = descriptor.scriptSetup?.lang ?? descriptor.script?.lang ?? 'js';
        let code: string;
        if (descriptor.script || descriptor.scriptSetup) {
          const s = sfc.compileScript(descriptor, { id, isProd: false, inlineTemplate: true, templateOptions: { ssr: true, ssrCssVars: [], compilerOptions: { scopeId } } });
          code = s.content.replace(/export default /, 'const __sfc__ = ');
        } else code = 'const __sfc__ = {};';
        if (!descriptor.scriptSetup && descriptor.template) {
          const t = sfc.compileTemplate({ id, source: descriptor.template.content, filename: args.path, scoped, ssr: true, compilerOptions: { scopeId } });
          if (t.errors.length) return { errors: t.errors.map((e) => ({ text: String((e as Error).message ?? e) })) };
          code += `\n${t.code.replace(/export function ssrRender/, 'function ssrRender')}\n__sfc__.ssrRender = ssrRender;`;
        }
        if (scopeId) code += `\n__sfc__.__scopeId = ${JSON.stringify(scopeId)};`;
        code += '\nexport default __sfc__;';
        return { contents: code, loader: lang === 'ts' ? 'ts' : 'js', resolveDir: path.dirname(args.path) };
      });
    },
  };
}

export const vueServer: ServerSource = {
  kind: 'vue',
  packages: ['vue', '@vue/compiler-sfc', '@vue/server-renderer'],
  entry: (imp) => `import { createSSRApp } from 'vue';
import { renderToString } from '@vue/server-renderer';
${imp}
export async function render(p) { return { html: await renderToString(createSSRApp(C, p)) }; }`,
  plugins: (ctx) => [vueServerPlugin(ctx)],
  esbuild: { define: { __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false' } },
};
