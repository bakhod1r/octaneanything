// Angular source adapter (AOT). The component and everything it imports from
// the project are compiled in memory with the project's @angular/compiler-cli
// (NgtscProgram, compilationMode "full"); esbuild bundles the emitted JS and
// leaves @angular/* external, loaded from the project at run time.
// Mount: createApplication + createComponent into a host tag the runtime creates.
// Zoneless by default; a unit's setup module can ask for zone.js.
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'esbuild';
import type { BundleContext, SourceAdapter } from './types.js';
import { importFromProject } from '../project.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

function real(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function angularPlugin(ctx: BundleContext): Plugin {
  return {
    name: 'octane-anything:angular',
    setup(build) {
      const emitted = new Map<string, string>();
      build.onStart(async () => {
        emitted.clear();
        const ngc = await importFromProject<Any>(ctx.projectRoot, '@angular/compiler-cli');
        const tsm = await importFromProject<Any>(ctx.projectRoot, 'typescript');
        const ts = tsm.default ?? tsm;
        const options: Any = {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          experimentalDecorators: true,
          useDefineForClassFields: false,
          skipLibCheck: true,
          strict: false,
          noEmitOnError: false,
          declaration: false,
          sourceMap: false,
          noEmit: false,
          compilationMode: 'full',
          strictTemplates: false,
        };
        const roots = [ctx.file, ...(ctx.setupModule ? [ctx.setupModule] : [])];
        const host = ngc.createCompilerHost({ options });
        const program = new ngc.NgtscProgram(roots, options, host);
        await program.compiler.analyzeAsync();
        const errors = [...program.getNgStructuralDiagnostics(), ...program.getNgSemanticDiagnostics()].filter(
          (d: Any) => d.category === ts.DiagnosticCategory.Error,
        );
        program.emit({
          emitCallback: ({ program: p, targetSourceFile, customTransformers }: Any) =>
            p.emit(
              targetSourceFile,
              (file: string, text: string, _bom: boolean, _err: unknown, sources: Any[]) => {
                if (!file.endsWith('.js')) return;
                for (const sf of sources ?? []) emitted.set(real(sf.fileName), text);
              },
              undefined,
              false,
              customTransformers,
            ),
        });
        if (errors.length) {
          return {
            errors: errors.map((d: Any) => ({ text: ts.flattenDiagnosticMessageText(d.messageText, '\n'), location: d.file ? { file: d.file.fileName } : null })),
          };
        }
        return undefined;
      });
      build.onLoad({ filter: /\.[cm]?tsx?$/ }, (args) => {
        const js = emitted.get(real(args.path));
        if (js == null) return undefined;
        return { contents: js, loader: 'js', resolveDir: path.dirname(args.path) };
      });
    },
  };
}

export const angularAdapter: SourceAdapter = {
  kind: 'angular',
  requires: ['@angular/core', '@angular/compiler', '@angular/compiler-cli', '@angular/platform-browser', 'typescript'],
  leftoverImports: [/^@angular\//],
  residue: { attrs: ['^_nghost-', '^_ngcontent-', '^ng-version$', '^ng-reflect-', '^ng-server-context$'] },
  detect: (file, source) => /\.ts$/.test(file) && /from\s+['"]@angular\/core['"]/.test(source) && /@Component\s*\(/.test(source),
  // Props: inputs by template name; outputs by template name or as on<Output> callbacks
  // ("saved" or "onSaved"); `children` (string) is projected into the default slot.
  // Setup module (unit.json "setup"): export providers, imports, content, zone.
  runtimeSource: (ctx) => `${ctx.setupModule ? `import * as setupModule from ${JSON.stringify(ctx.setupModule)};` : 'const setupModule = {};'}
const setup = setupModule.default ?? setupModule;
let ng, createApplication, ready;
async function init() {
  if (!ready) ready = (async () => {
    if (setup.zone) await import('zone.js');
    await import('@angular/compiler');
    ng = await import('@angular/core');
    ({ createApplication } = await import('@angular/platform-browser'));
  })();
  return ready;
}
const live = new Set();
export async function settle() {
  for (const h of live) {
    if (setup.zone) h.zone.run(() => h.appRef.tick());
    await h.appRef.whenStable();
    h.appRef.tick();
  }
  await new Promise((r) => setTimeout(r, 0));
}
function distribute(content, selectors) {
  if (!selectors || !selectors.length) return undefined;
  if (content == null) content = [];
  let nodes = content;
  if (typeof content === 'string' || typeof content === 'number') {
    const t = document.createElement('template');
    t.innerHTML = String(content);
    nodes = [...t.content.childNodes];
  }
  const slots = selectors.map(() => []);
  const wildcard = selectors.indexOf('*');
  for (const n of nodes) {
    let i = -1;
    if (n.nodeType === 1) i = selectors.findIndex((s) => s !== '*' && n.matches(s));
    if (i < 0) i = wildcard;
    if (i >= 0) slots[i].push(n);
  }
  return slots;
}
export async function mount(container, props, Component) {
  await init();
  const mirror = ng.reflectComponentType(Component);
  if (!mirror) throw new Error('export is not an Angular component (no ɵcmp)');
  const providers = [
    setup.zone ? ng.provideZoneChangeDetection({ eventCoalescing: false }) : ng.provideZonelessChangeDetection(),
    ...(setup.imports && setup.imports.length ? [ng.importProvidersFrom(...setup.imports)] : []),
    ...(setup.providers ?? []),
  ];
  const appRef = await createApplication({ providers });
  const zone = appRef.injector.get(ng.NgZone);
  const tag = /^[a-z][\\w-]*/i.exec(mirror.selector.split(',')[0].trim())?.[0] ?? 'div';
  const hostEl = document.createElement(tag);
  container.appendChild(hostEl);
  const { children, ...rest } = props;
  const content = children !== undefined ? children : setup.content;
  const slots = distribute(content, mirror.ngContentSelectors);
  // A comment anchor stays in the projection so empty content can be replaced later
  // (comments are not compared).
  const anchor = document.createComment('octane-anything');
  if (slots) { const w = mirror.ngContentSelectors.indexOf('*'); if (w >= 0) slots[w].unshift(anchor); }
  let projected = slots ? slots.flat() : [];
  let lastChildren = children;
  const ref = zone.run(() => ng.createComponent(Component, { environmentInjector: appRef.injector, hostElement: hostEl, projectableNodes: slots }));
  const inputs = new Map(mirror.inputs.map((i) => [i.templateName, i]));
  const outputs = new Map(mirror.outputs.map((o) => [o.templateName, o]));
  const subs = new Map();
  const current = {};
  const outputName = (k) => {
    if (outputs.has(k)) return k;
    if (/^on[A-Z]/.test(k)) { const n = k[2].toLowerCase() + k.slice(3); if (outputs.has(n)) return n; }
    return null;
  };
  const apply = (next) => zone.run(() => {
    for (const [k, v] of Object.entries(next)) {
      if (k === 'children') continue;
      const out = outputName(k);
      if (out) {
        if (current[k] === v) continue;
        current[k] = v;
        subs.get(out)?.unsubscribe();
        subs.delete(out);
        if (typeof v === 'function') subs.set(out, ref.instance[outputs.get(out).propName].subscribe(v));
      } else if (inputs.has(k)) {
        if (Object.is(current[k], v)) continue;
        current[k] = v;
        ref.setInput(k, v);
      } else {
        throw new Error('Unknown prop "' + k + '" for <' + tag + '>: inputs=[' + [...inputs.keys()] + '] outputs=[' + [...outputs.keys()] + ']');
      }
    }
  });
  apply(rest);
  appRef.attachView(ref.hostView);
  const h = { appRef, zone, ref };
  live.add(h);
  const keepHost = Component.ɵcmp && (Component.ɵcmp.hostAttrs != null || Component.ɵcmp.hostBindings != null);
  return {
    host: hostEl,
    keepHost,
    rerender(next) {
      const { children: c, ...r } = next;
      // Projected content follows the owner, as a parent template's content would.
      if (c !== lastChildren && projected.includes(anchor) && (typeof c === 'string' || typeof c === 'number')) {
        const t = document.createElement('template');
        t.innerHTML = String(c);
        const fresh = [...t.content.childNodes];
        const last = projected[projected.length - 1];
        const at = last.nextSibling;
        for (const n of fresh) last.parentNode?.insertBefore(n, at);
        for (const n of projected) if (n !== anchor) n.remove();
        projected = [anchor, ...fresh];
      }
      lastChildren = c;
      apply(r);
    },
    unmount() {
      for (const s of subs.values()) s.unsubscribe();
      live.delete(h);
      zone.run(() => { ref.destroy(); appRef.destroy(); });
      hostEl.remove();
    },
  };
}
`,
  async plugins(ctx) {
    return [angularPlugin(ctx)];
  },
  esbuild: () => ({
    tsconfigRaw: { compilerOptions: { experimentalDecorators: true, useDefineForClassFields: false } },
    conditions: ['browser', 'module', 'import', 'default'],
  }),
};
