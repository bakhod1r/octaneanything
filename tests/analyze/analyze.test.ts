import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analyze, formatAnalyze, readinessOf, type AnalyzeResult, type Unit } from '../../src/analyze/index.js';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fx = (name: string) => path.join(FIX, name);

function unit(r: AnalyzeResult, id: string): Unit {
  const u = r.units.find((x) => x.id === id);
  if (!u) throw new Error(`no unit ${id}; have ${r.units.map((x) => x.id).join(', ')}`);
  return u;
}
const codes = (u: Unit) => new Set(u.risks.map((r) => r.code));
const has = (r: AnalyzeResult, id: string, code: string) => expect(codes(unit(r, id)), `${id} should have ${code}`).toContain(code);
const lacks = (r: AnalyzeResult, id: string, code: string) => expect(codes(unit(r, id)), `${id} should not have ${code}`).not.toContain(code);

if (process.env.ANALYZE_DUMP) {
  it('dump', async () => {
    console.log(formatAnalyze(await analyze(fx(process.env.ANALYZE_DUMP!))));
  });
}

describe('react', () => {
  let r: AnalyzeResult;
  beforeAll(async () => {
    r = await analyze(fx('react'));
  });

  it('finds units: functions, forwardRef consts, memo default, classes, arrow consts', () => {
    const ids = r.units.map((u) => u.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'src/Button.tsx#Button',
        'src/Field.tsx#Field',
        'src/List.tsx#default',
        'src/Legacy.jsx#Legacy',
        'src/Server.tsx#default',
        'src/Client.tsx#Toggle',
        'src/Scene.tsx#Scene',
        'src/Panel.tsx#default',
        'src/cycle/A.tsx#A',
        'src/cycle/B.tsx#B',
      ]),
    );
    expect(unit(r, 'src/Field.tsx#Field').kind).toBe('forwardRef');
    expect(unit(r, 'src/Panel.tsx#default').kind).toBe('memo');
    expect(unit(r, 'src/Legacy.jsx#Legacy').kind).toBe('class');
    expect(ids).not.toContain('src/Panel.tsx#helper');
    expect(r.units.every((u) => u.source === 'react')).toBe(true);
  });

  it('skips tests, node_modules, gitignored dirs', () => {
    const files = new Set(r.units.map((u) => u.file));
    expect(files.has('src/Button.stories.tsx')).toBe(false);
    expect([...files].some((f) => f.startsWith('generated/') || f.includes('node_modules'))).toBe(false);
  });

  it('reports a parse failure under skipped instead of crashing', () => {
    const s = r.skipped.find((x) => x.file === 'src/Broken.tsx');
    expect(s?.reason).toMatch(/parse failed/);
  });

  it('flags each React risk where it occurs', () => {
    has(r, 'src/Legacy.jsx#Legacy', 'react-class-component');
    has(r, 'src/Legacy.jsx#Legacy', 'react-default-props');
    has(r, 'src/Legacy.jsx#Legacy', 'react-legacy-root');
    has(r, 'src/Field.tsx#Field', 'react-forward-ref');
    has(r, 'src/Field.tsx#Field', 'react-text-onchange');
    has(r, 'src/Field.tsx#Field', 'react-synthetic-event');
    has(r, 'src/Field.tsx#Field', 'react-hook-no-deps');
    has(r, 'src/Field.tsx#Field', 'react-and-guard');
    has(r, 'src/List.tsx#default', 'react-hook-in-loop');
    has(r, 'src/List.tsx#default', 'react-children-inspection');
    has(r, 'src/List.tsx#default', 'react-flush-sync');
    has(r, 'src/List.tsx#default', 'react-no-binding');
    has(r, 'src/Server.tsx#default', 'react-server-component');
    has(r, 'src/Client.tsx#Toggle', 'react-use-client');
    has(r, 'src/Scene.tsx#Scene', 'react-three-fiber');
  });

  it('does not flag the clean unit (negatives)', () => {
    const b = unit(r, 'src/Button.tsx#Button');
    // boolean guard, comparison guard, checkbox onChange, effect with deps
    expect(b.risks).toEqual([]);
    expect(b.readiness).toBe('ready');
    lacks(r, 'src/Client.tsx#Toggle', 'react-server-component');
    lacks(r, 'src/Scene.tsx#Scene', 'react-class-component');
    lacks(r, 'src/cycle/B.tsx#B', 'react-and-guard'); // `false && <A/>` is boolean
    lacks(r, 'src/Field.tsx#Field', 'react-hook-in-loop');
  });

  it('textarea and text input onChange both flagged; numeric guard is medium', () => {
    const f = unit(r, 'src/Field.tsx#Field');
    expect(f.risks.filter((x) => x.code === 'react-text-onchange')).toHaveLength(2);
    expect(f.risks.find((x) => x.code === 'react-and-guard')?.severity).toBe('medium');
    expect(f.risks.every((x) => x.file === 'src/Field.tsx' && x.line > 0)).toBe(true);
    expect(f.risks.find((x) => x.code === 'react-text-onchange')?.docs).toMatch(/Controlled components, native events/);
  });

  it('derives readiness from the worst risk', () => {
    expect(unit(r, 'src/Legacy.jsx#Legacy').readiness).toBe('blocked');
    expect(unit(r, 'src/Server.tsx#default').readiness).toBe('blocked');
    expect(unit(r, 'src/Field.tsx#Field').readiness).toBe('hard');
    expect(unit(r, 'src/Client.tsx#Toggle').readiness).toBe('ready');
    expect(readinessOf([])).toBe('ready');
    expect(readinessOf([{ code: 'x', severity: 'medium', message: '', file: '', line: 1 }])).toBe('needs-review');
  });

  it('reports libraries with their binding', () => {
    const libs = unit(r, 'src/List.tsx#default').libraries;
    expect(libs.find((l) => l.module === '@radix-ui/react-dialog')?.binding).toBe('@octanejs/radix');
    expect(libs.find((l) => l.module === 'react-fancy-unknown-widget')?.binding).toBeNull();
    expect(unit(r, 'src/Scene.tsx#Scene').libraries[0]?.binding).toBe('@octanejs/three');
    expect(r.bindings).toEqual({ taken: '2026-12-14', octaneVersion: '0.35.0' });
  });

  it('orders leaf-first, follows barrels, and reports the cycle', () => {
    const pos = (id: string) => r.order.indexOf(id);
    expect(unit(r, 'src/Field.tsx#Field').dependsOn).toEqual(['src/Button.tsx#Button']);
    expect(unit(r, 'src/List.tsx#default').dependsOn).toEqual(['src/Field.tsx#Field']);
    expect(unit(r, 'src/Panel.tsx#default').dependsOn).toEqual(['src/Button.tsx#Button']);
    expect(pos('src/Button.tsx#Button')).toBeLessThan(pos('src/Field.tsx#Field'));
    expect(pos('src/Field.tsx#Field')).toBeLessThan(pos('src/List.tsx#default'));
    expect(r.cycles).toEqual([['src/cycle/A.tsx#A', 'src/cycle/B.tsx#B']]);
  });

  it('recommends leaf units first with bridge commands', () => {
    const rec = r.summary.recommended;
    expect(rec[0]?.id).toBe('src/Button.tsx#Button');
    expect(rec[0]?.command).toBe(`octane-anything bridge ${r.repo.includes(' ') ? `'${r.repo}'` : r.repo} src/Button.tsx#Button`);
    expect(rec.some((x) => x.id.startsWith('src/cycle/'))).toBe(false);
    expect(rec.some((x) => x.readiness === 'blocked')).toBe(false);
  });

  it('puts risks of unit-less files under fileRisks', () => {
    expect(r.fileRisks.some((x) => x.file === 'src/main.tsx' && x.code === 'react-flush-sync')).toBe(true);
  });

  it('formats a human report', () => {
    const text = formatAnalyze(r);
    expect(text).toContain('Start here');
    expect(text).toContain('octane-anything bridge');
    expect(text).toContain('Import cycles');
    expect(text).toContain('src/Broken.tsx: parse failed');
    expect(text).toContain('[blocker] react-class-component');
  });

  it('honors include/exclude and source filter', async () => {
    const only = await analyze(fx('react'), { include: ['src/cycle/**'] });
    expect(only.units.map((u) => u.id).sort()).toEqual(['src/cycle/A.tsx#A', 'src/cycle/B.tsx#B']);
    const ex = await analyze(fx('react'), { exclude: ['src/cycle/**'] });
    expect(ex.units.some((u) => u.file.startsWith('src/cycle'))).toBe(false);
    expect(ex.units.some((u) => u.file === 'src/Button.stories.tsx')).toBe(true); // custom exclude replaces defaults
    const vue = await analyze(fx('react'), { source: 'vue' });
    expect(vue.units).toEqual([]);
  });
});

describe('vue', () => {
  let r: AnalyzeResult;
  beforeAll(async () => {
    r = await analyze(fx('vue'));
  });
  it('finds one unit per SFC plus defineComponent', () => {
    expect(r.units.map((u) => u.id).sort()).toEqual(['src/Options.vue#default', 'src/Plain.vue#default', 'src/Rich.vue#default', 'src/widget.ts#Widget']);
    expect(r.units.every((u) => u.source === 'vue')).toBe(true);
  });
  it('flags Vue hazards', () => {
    for (const c of ['vue-watch-flush', 'vue-provide-inject', 'vue-transition', 'vue-keep-alive', 'vue-teleport', 'vue-v-model-modifier', 'vue-template-ref', 'vue-custom-directive', 'vue-scoped-slot'])
      has(r, 'src/Rich.vue#default', c);
    for (const c of ['vue-mixin', 'vue-options-api', 'vue-custom-directive']) has(r, 'src/Options.vue#default', c);
    has(r, 'src/widget.ts#Widget', 'vue-provide-inject');
  });
  it('negatives: plain v-model, comments, script setup', () => {
    const p = unit(r, 'src/Plain.vue#default');
    for (const c of ['vue-transition', 'vue-v-model-modifier', 'vue-options-api', 'vue-custom-directive', 'vue-watch-flush', 'vue-template-ref']) lacks(r, 'src/Plain.vue#default', c);
    // A plain v-model is flagged (medium): it needs an interface map and usually an uncontrolled-input port.
    expect(p.risks.map((x) => x.code)).toContain('vue-v-model');
    expect(p.readiness).toBe('needs-review');
    lacks(r, 'src/Rich.vue#default', 'vue-options-api');
  });
  it('import graph through .vue imports; unterminated block skipped', () => {
    expect(unit(r, 'src/Rich.vue#default').dependsOn).toEqual(['src/Plain.vue#default']);
    expect(r.skipped.find((s) => s.file === 'src/Unclosed.vue')?.reason).toMatch(/unterminated <script>/);
    const line = unit(r, 'src/Rich.vue#default').risks.find((x) => x.code === 'vue-watch-flush')!.line;
    expect(line).toBe(6);
  });
});

describe('svelte', () => {
  let r: AnalyzeResult;
  beforeAll(async () => {
    r = await analyze(fx('svelte'));
  });
  it('one unit per .svelte; parse failure skipped', () => {
    expect(r.units.map((u) => u.id).sort()).toEqual(['src/Clean.svelte#default', 'src/Legacy.svelte#default', 'src/Runes.svelte#default']);
    expect(r.skipped.find((s) => s.file === 'src/Bad.svelte')?.reason).toMatch(/parse failed/);
  });
  it('flags Svelte hazards', () => {
    for (const c of ['svelte-store', 'svelte-reactive-statement', 'svelte-bind', 'svelte-action', 'svelte-transition', 'svelte-await', 'svelte-context', 'svelte-event-dispatcher'])
      has(r, 'src/Legacy.svelte#default', c);
    has(r, 'src/Runes.svelte#default', 'svelte-rune-derived');
    has(r, 'src/Runes.svelte#default', 'svelte-rune-effect');
  });
  it('negatives: runes are not stores, template literals are not stores', () => {
    lacks(r, 'src/Runes.svelte#default', 'svelte-store');
    lacks(r, 'src/Runes.svelte#default', 'svelte-reactive-statement');
    expect(unit(r, 'src/Clean.svelte#default').risks).toEqual([]);
    expect(unit(r, 'src/Clean.svelte#default').dependsOn).toEqual(['src/Runes.svelte#default']);
  });
});

describe('solid', () => {
  let r: AnalyzeResult;
  beforeAll(async () => {
    r = await analyze(fx('solid'));
  });
  it('detects solid by import, pragma, and package.json hint', () => {
    expect(r.units.map((u) => `${u.id}:${u.source}`).sort()).toEqual(['src/Clean.tsx#Clean:solid', 'src/Counter.tsx#Counter:solid', 'src/Pragma.jsx#Pragma:solid']);
  });
  it('flags Solid hazards', () => {
    for (const c of ['solid-props-destructure', 'solid-resource', 'solid-control-flow', 'solid-on-cleanup', 'solid-store', 'solid-directive'])
      has(r, 'src/Counter.tsx#Counter', c);
  });
  it('negatives', () => {
    expect(unit(r, 'src/Clean.tsx#Clean').risks).toEqual([]);
    lacks(r, 'src/Counter.tsx#Counter', 'react-text-onchange');
    expect(unit(r, 'src/Counter.tsx#Counter').dependsOn).toEqual(['src/Clean.tsx#Clean']);
  });
});

describe('angular', () => {
  let r: AnalyzeResult;
  beforeAll(async () => {
    r = await analyze(fx('angular'));
  });
  it('finds @Component classes with selectors', () => {
    expect(r.units.map((u) => u.id).sort()).toEqual(['src/app/hero.component.ts#HeroComponent', 'src/app/simple.component.ts#SimpleComponent']);
    expect(unit(r, 'src/app/hero.component.ts#HeroComponent').selector).toBe('app-hero');
  });
  it('flags Angular hazards, including the external template', () => {
    const id = 'src/app/hero.component.ts#HeroComponent';
    for (const c of ['angular-di', 'angular-rxjs', 'angular-onpush', 'angular-view-child', 'angular-content-child', 'angular-lifecycle', 'angular-ngmodule', 'angular-external-template', 'angular-async-pipe', 'angular-pipe', 'angular-structural-directive', 'angular-custom-directive', 'angular-content-projection', 'angular-forms'])
      has(r, id, c);
    const tplRisk = unit(r, id).risks.find((x) => x.code === 'angular-async-pipe')!;
    expect(tplRisk.file).toBe('src/app/hero.component.html');
    expect(tplRisk.line).toBe(1);
  });
  it('negatives: standalone inline template with @if and ||', () => {
    const id = 'src/app/simple.component.ts#SimpleComponent';
    for (const c of ['angular-ngmodule', 'angular-pipe', 'angular-structural-directive', 'angular-di', 'angular-onpush', 'angular-external-template']) lacks(r, id, c);
    expect(unit(r, id).dependsOn).toEqual(['src/app/hero.component.ts#HeroComponent']);
    expect(r.fileRisks.some((x) => x.code === 'angular-custom-directive' && x.file === 'src/app/highlight.directive.ts')).toBe(true);
  });
});

describe('vanilla', () => {
  let r: AnalyzeResult;
  beforeAll(async () => {
    r = await analyze(fx('vanilla'));
  });
  it('finds custom elements and mount functions, conservatively', () => {
    const ce = unit(r, 'src/counter-el.js#CounterEl');
    expect(ce.kind).toBe('custom-element');
    expect(ce.selector).toBe('counter-el');
    expect(ce.confidence).toBe('high');
    const m = unit(r, 'src/mount.js#mount');
    expect(m.kind).toBe('mount');
    expect(m.confidence).toBe('medium');
    expect(r.units.some((u) => u.file === 'src/util.js')).toBe(false);
  });
  it('flags vanilla hazards and negatives', () => {
    for (const c of ['vanilla-global-dom', 'vanilla-global-listener', 'vanilla-module-state']) has(r, 'src/counter-el.js#CounterEl', c);
    for (const c of ['vanilla-global-dom', 'vanilla-global-listener', 'vanilla-module-state']) lacks(r, 'src/mount.js#mount', c);
    expect(unit(r, 'src/quiet.js#render').risks).toEqual([]); // const at module level is not state
  });
});

describe('mixed repo', () => {
  it('detects each source in one repo', async () => {
    const r = await analyze(fx('mixed'));
    const by = Object.fromEntries(r.units.map((u) => [u.file, u.source]));
    expect(by).toEqual({ 'src/Card.tsx': 'react', 'src/Badge.vue': 'vue', 'src/Chip.svelte': 'svelte', 'src/Pill.tsx': 'solid', 'src/tag.ts': 'vanilla' });
    expect(r.summary.bySource).toEqual({ react: 1, vue: 1, svelte: 1, solid: 1, angular: 0, vanilla: 1, preact: 0, svelte4: 0, solid2: 0 });
  });
});

describe('robustness', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'octane-analyze-'));
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await writeFile(path.join(dir, 'src', 'Huge.tsx'), `export const X = () => <div />;\n${'// pad\n'.repeat(100_000)}`);
    await writeFile(path.join(dir, 'src', 'Bin.ts'), 'export const a = 1;\u0000');
    const many = Array.from({ length: 400 }, (_, i) => `export function C${i}() { return <i>{${i}}</i>; }`).join('\n');
    await writeFile(path.join(dir, 'src', 'Many.tsx'), `import React from 'react';\n${many}\n`);
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  it('bounds file size, skips binaries, handles many units', async () => {
    const r = await analyze(dir);
    expect(r.skipped.find((s) => s.file === 'src/Huge.tsx')?.reason).toMatch(/larger than/);
    expect(r.skipped.find((s) => s.file === 'src/Bin.ts')?.reason).toMatch(/binary/);
    expect(r.units).toHaveLength(400);
  });
  it('rejects a missing repo path', async () => {
    await expect(analyze(path.join(dir, 'nope'))).rejects.toThrow(/not a directory/);
  });
});
