// Wave-B source adapters: Preact, Svelte 4, Solid 2 (experimental).
// Packages are optional: a block is skipped when its framework is not installed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { preactAdapter, preactMode } from '../../src/adapters/preact.js';
import { svelte4Adapter, svelte4Package, SSR_RUNTIME } from '../../src/adapters/svelte4.js';
import { rewriteEventKeys, runtimeEventKey, compilerEventKey, solidMajor } from '../../src/adapters/solid2.js';
import { bundleSide } from '../../src/bundle.js';
import { packageDir } from '../../src/project.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SOLID2_ROOT = path.join(ROOT, 'demo', 'solid2-counter');

describe('preact adapter', () => {
  it('chooses compat mode from react imports', () => {
    expect(preactMode("import { useState } from 'preact/hooks';")).toBe('core');
    expect(preactMode("import { useState } from 'react';")).toBe('compat');
  });
  it('detects preact imports', () => {
    expect(preactAdapter.detect('/x/A.tsx', "import { h } from 'preact';")).toBe(true);
    expect(preactAdapter.detect('/x/A.tsx', "import { signal } from '@preact/signals';")).toBe(true);
    expect(preactAdapter.detect('/x/A.vue', "import { h } from 'preact';")).toBe(false);
  });
  it('bundles preact with the unit and aliases react to preact/compat', () => {
    const o = preactAdapter.esbuild!({ projectRoot: ROOT, file: '/x/A.tsx', exportName: 'A' }) as Record<string, unknown>;
    expect(o.bundleFrameworks).toBe(true);
    expect(o.jsxImportSource).toBe('preact');
    expect(o.alias).toEqual({ react: 'preact/compat', 'react-dom': 'preact/compat' });
  });
});

describe.skipIf(svelte4Package(ROOT) === null)('svelte4 adapter', () => {
  it('finds Svelte 4 by installed version, not by name', () => {
    const pkg = svelte4Package(ROOT);
    expect(pkg === 'svelte' || pkg === 'svelte4').toBe(true);
  });
  it('recognises the SSR runtime path', () => {
    expect(SSR_RUNTIME.test('/p/node_modules/svelte/src/runtime/ssr.js')).toBe(true);
    expect(SSR_RUNTIME.test('/p/node_modules/svelte4/src/runtime/ssr.js')).toBe(true);
    expect(SSR_RUNTIME.test('/p/node_modules/svelte/src/runtime/index.js')).toBe(false);
  });
  it('refuses a bundle without the browser condition (onMount would silently never run)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-svelte4-'));
    const file = path.join(dir, 'A.svelte');
    fs.writeFileSync(file, "<script>import { onMount } from 'svelte'; let x = 0; onMount(() => { x = 1; });</script><p>{x}</p>\n");
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
    const noBrowser = { ...svelte4Adapter, esbuild: () => ({ bundleFrameworks: true, platform: 'neutral', conditions: ['development'] }) };
    await expect(bundleSide(noBrowser, { projectRoot: dir, file, exportName: 'default' }, 'original')).rejects.toThrow(/SSR build/);
    // With the adapter's own options the same file bundles.
    await expect(bundleSide(svelte4Adapter, { projectRoot: dir, file, exportName: 'default' }, 'original')).resolves.toBeTruthy();
  });
});

describe('solid2 adapter (experimental)', () => {
  it('rewrites compiled delegated-event keys to the runtime key', () => {
    const code = '_el$.$$click = () => go();\n_el$.$$clickData = 1;\n_el$.$$input = f;';
    expect(rewriteEventKeys(code, '$$', '_$$')).toBe('_el$._$$click = () => go();\n_el$._$$clickData = 1;\n_el$._$$input = f;');
    expect(rewriteEventKeys(code, '$$', '$$')).toBe(code);
  });
  it.skipIf(solidMajor(SOLID2_ROOT) !== 2)('reads the key pair from the installed compiler and runtime', async () => {
    expect(runtimeEventKey(SOLID2_ROOT)).toBe('_$$');
    expect(await compilerEventKey(SOLID2_ROOT)).toBe('$$');
  });
});
