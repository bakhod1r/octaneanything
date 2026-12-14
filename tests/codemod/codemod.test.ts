// bridge --codemod: the real @octanejs/codemod from the project, plus fake codemods
// for the failure paths. bridge must never modify an existing project file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT, cli } from '../e2e/helpers.js';
import { bridge } from '../../src/commands/bridge.js';
import { codemodMarkerIn, isUnreviewedCodemod } from '../../src/codemod.js';
import { CACHE, ensureCache, linkCache, treeChanges, treeSums } from '../enable/helpers.js';

const skip = ensureCache();
if (skip) console.warn(`SKIPPED tests/codemod (real codemod parts): ${skip}`);

const FIX = path.join(ROOT, 'tests', 'codemod', 'fixtures');

function project(nodeModules: 'cache' | 'none' | ((nm: string) => void) = 'cache'): string {
  const p = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-codemod-'));
  fs.cpSync(path.join(FIX, 'src'), path.join(p, 'src'), { recursive: true });
  fs.copyFileSync(path.join(FIX, 'tsconfig.json'), path.join(p, 'tsconfig.json'));
  fs.writeFileSync(path.join(p, 'package.json'), JSON.stringify({ name: 'p', private: true, type: 'module' }));
  if (nodeModules === 'cache') linkCache(p);
  else if (typeof nodeModules === 'function') {
    const nm = path.join(p, 'node_modules');
    fs.mkdirSync(nm);
    nodeModules(nm);
  }
  return p;
}

/** node_modules with every cache package linked, except those listed. */
function cacheExcept(nm: string, except: string[]): void {
  const src = path.join(CACHE, 'node_modules');
  for (const e of fs.readdirSync(src)) {
    if (e.startsWith('.')) continue;
    if (e.startsWith('@')) {
      fs.mkdirSync(path.join(nm, e), { recursive: true });
      for (const s of fs.readdirSync(path.join(src, e))) if (!except.includes(`${e}/${s}`)) fs.symlinkSync(path.join(src, e, s), path.join(nm, e, s), 'dir');
    } else if (!except.includes(e)) fs.symlinkSync(path.join(src, e), path.join(nm, e), 'dir');
  }
}

function fakeCodemod(nm: string, body: string): void {
  const d = path.join(nm, '@octanejs', 'codemod');
  fs.mkdirSync(path.join(d, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: '@octanejs/codemod', version: '9.9.9', type: 'module', exports: { '.': { import: './dist/index.js' } }, dependencies: { octane: '0.36.0' } }));
  fs.writeFileSync(path.join(d, 'dist', 'index.js'), `export async function runCodemod(paths, opts) { ${body} }\n`);
}

const unitPrefix = (name: string) => (rel: string) => rel === 'node_modules' || rel === `octane-port/${name}` || rel === 'octane-port';

describe.skipIf(!!skip)('bridge --codemod with the real codemod', () => {
  it('writes the codemod port with the marker and TASK.md notes; no existing file changes', async () => {
    const p = project();
    const before = treeSums(p, (r) => r === 'node_modules');
    const r = await bridge(p, 'src/Counter.tsx#Counter', { codemod: true });
    const after = treeSums(p, (r) => r === 'node_modules' || r.startsWith('octane-port/'));
    expect(treeChanges(before, after)).toEqual(['A src/Counter.tsrx']);
    const port = fs.readFileSync(path.join(p, 'src', 'Counter.tsrx'), 'utf8');
    expect(codemodMarkerIn(port)).toBe('0.2.29');
    expect(port.split('\n')[0]).toContain('octane-anything:codemod 0.2.29 unreviewed');
    expect(port).toContain("from 'octane'");
    expect(r.text).toContain('codemod 0.2.29 output, unreviewed');
    const task = fs.readFileSync(path.join(p, 'octane-port', 'counter', 'TASK.md'), 'utf8');
    for (const s of ['## Codemod first pass', '### Codemod notes', '### Rules that fired', '### Dependencies to install', '### React packages kept on React', 'onInput', 'pre-binds inline handlers']) expect(task).toContain(s);
    expect((r.data.codemod as { route: string }).route).toBe('in-place');
  });

  it('every fixture module: the codemod never writes to the project', async () => {
    const p = project();
    const before = treeSums(p);
    const { runCodemodOn } = await import('../../src/codemod.js');
    for (const f of fs.readdirSync(path.join(p, 'src'))) {
      if (f === 'Pager.tsx') continue; // needs react-paginate, not in the fixture cache
      const r = await runCodemodOn(p, path.join(p, 'src', f), false);
      expect('notInstalled' in r).toBe(false);
    }
    expect(treeChanges(before, treeSums(p))).toEqual([]);
  }, 120_000);

  it('re-bridge when the port exists: scratch route, port untouched, output beside the unit', async () => {
    const p = project();
    fs.writeFileSync(path.join(p, 'src', 'Counter.tsrx'), '// my own port\n');
    const before = treeSums(p, (r) => r === 'node_modules');
    const r = await bridge(p, 'src/Counter.tsx#Counter', { codemod: true });
    expect(treeChanges(before, treeSums(p, unitPrefix('counter')))).toEqual([]);
    expect((r.data.codemod as { route: string }).route).toBe('scratch');
    const cand = fs.readFileSync(path.join(p, 'octane-port', 'counter', 'codemod.tsrx'), 'utf8');
    expect(codemodMarkerIn(cand)).toBe('0.2.29');
    // byte-identical to what the in-place route gives on a project without the port
    const q = project();
    await bridge(q, 'src/Counter.tsx#Counter', { codemod: true });
    expect(cand).toBe(fs.readFileSync(path.join(q, 'src', 'Counter.tsrx'), 'utf8'));
    // and --force over an existing unit + port still changes nothing outside the unit
    const before2 = treeSums(p, unitPrefix('counter'));
    await bridge(p, 'src/Counter.tsx#Counter', { codemod: true, force: true });
    expect(treeChanges(before2, treeSums(p, unitPrefix('counter')))).toEqual([]);
  });

  it('warns when the codemod pins another octane than the project has', async () => {
    const p = project((nm) => {
      cacheExcept(nm, ['octane']);
      // A fake octane with a fixed version, independent of what this repository has installed.
      fs.mkdirSync(path.join(nm, 'octane'), { recursive: true });
      fs.writeFileSync(path.join(nm, 'octane', 'package.json'), JSON.stringify({ name: 'octane', version: '0.35.0', type: 'module', main: 'index.js' }));
      fs.writeFileSync(path.join(nm, 'octane', 'index.js'), 'export {};\n');
    });
    const r = await bridge(p, 'src/Counter.tsx#Counter', { codemod: true });
    expect((r.data.notes as string[]).some((n) => /built for octane 0\.36\.0, but this project has octane 0\.35/.test(n))).toBe(true);
    expect(fs.readFileSync(path.join(p, 'octane-port', 'counter', 'TASK.md'), 'utf8')).toContain('WARNING: @octanejs/codemod 0.2.29 is built for octane 0.36.0');
  });
});

describe('bridge --codemod failure paths', () => {
  it('refuses non-React sources before writing anything', async () => {
    const p = project('none');
    fs.writeFileSync(path.join(p, 'src', 'Thing.vue'), '<template><p>x</p></template>\n');
    const before = treeSums(p);
    await expect(bridge(p, 'src/Thing.vue#default', { codemod: true })).rejects.toThrow(/React sources only.*vue/);
    expect(treeChanges(before, treeSums(p))).toEqual([]);
  });

  it('not installed: plain stub plus the install command', async () => {
    const p = project((nm) => {
      fs.mkdirSync(path.join(nm, 'octane'));
      fs.writeFileSync(path.join(nm, 'octane', 'package.json'), JSON.stringify({ name: 'octane', version: '0.36.0' }));
    });
    const r = await bridge(p, 'src/Counter.tsx#Counter', { codemod: true });
    const port = fs.readFileSync(path.join(p, 'src', 'Counter.tsrx'), 'utf8');
    expect(port).toContain('octane-anything:stub');
    expect(isUnreviewedCodemod(path.join(p, 'src', 'Counter.tsrx'))).toBe(false);
    expect((r.data.notes as string[]).join('\n')).toContain('npm install --save-dev @octanejs/codemod');
    expect(fs.readFileSync(path.join(p, 'octane-port', 'counter', 'TASK.md'), 'utf8')).toContain('pinned "octane" dependency is 0.36.0');
  });

  it('codemod throws: stub, reason in TASK.md', async () => {
    const p = project((nm) => fakeCodemod(nm, `throw new Error('boom in transform');`));
    await bridge(p, 'src/Counter.tsx#Counter', { codemod: true });
    expect(fs.readFileSync(path.join(p, 'src', 'Counter.tsrx'), 'utf8')).toContain('octane-anything:stub');
    expect(fs.readFileSync(path.join(p, 'octane-port', 'counter', 'TASK.md'), 'utf8')).toContain('the codemod threw: boom in transform');
  });

  it('codemod refuses (rename-conflict): stub, reason in TASK.md', async () => {
    const p = project((nm) => fakeCodemod(nm, `return { files: [{ file: 'src/Counter.tsx', output: 'src/Counter.tsrx', changed: false, rules: {}, notes: [{ rule: 'rename-conflict', severity: 'error', line: 1, message: 'src/Counter.tsrx already exists' }], diagnostics: [], code: '' }], dependencies: [], missing: [], packages: [] };`));
    await bridge(p, 'src/Counter.tsx#Counter', { codemod: true });
    expect(fs.readFileSync(path.join(p, 'src', 'Counter.tsrx'), 'utf8')).toContain('octane-anything:stub');
    expect(fs.readFileSync(path.join(p, 'octane-port', 'counter', 'TASK.md'), 'utf8')).toContain('the codemod refused: src/Counter.tsrx already exists');
  });

  it('error-severity notes: the port is still written and every note is shown', async () => {
    const p = project((nm) =>
      fakeCodemod(
        nm,
        `return { files: [{ file: 'src/Counter.tsx', output: 'src/Counter.tsrx', changed: true, rules: { 'use-state': 1, unused: 0 }, notes: [{ rule: 'template-for', severity: 'error', line: 7, message: 'cannot prove key' }, { rule: 'effect', severity: 'warning', line: 3, message: 'check timing' }], diagnostics: [{ code: 'E1', severity: 'error', line: 2, message: 'compiler says no' }], code: "import { useState } from 'octane';\\nexport function Counter() @{ <p /> }\\n" }], dependencies: [{ name: '@octanejs/x', range: '^1.0.0' }], missing: [{ name: '@headlessui/react', islands: 2, blocked: 1, modules: 1 }], packages: [] };`,
      ),
    );
    const r = await bridge(p, 'src/Counter.tsx#Counter', { codemod: true });
    const port = fs.readFileSync(path.join(p, 'src', 'Counter.tsrx'), 'utf8');
    expect(codemodMarkerIn(port)).toBe('9.9.9');
    expect(r.text).toContain('2 with error severity');
    const task = fs.readFileSync(path.join(p, 'octane-port', 'counter', 'TASK.md'), 'utf8');
    for (const s of ['error `template-for` line 7: cannot prove key', 'warning `effect` line 3: check timing', 'error `compiler E1` line 2: compiler says no', '`use-state` x1', 'npm install @octanejs/x@^1.0.0', '@headlessui/react: 2 element(s) in a `ReactCompat` island, 1 use(s) need review', '--allow-compat']) expect(task).toContain(s);
    expect(task).not.toContain('`unused`');
  });
});

// The real pass rate: unedited codemod ports through record and a strict gate.
const SPECS = ['Counter#Counter', 'FancyInput#FancyInput', 'Theme#ThemeBox', 'TodoList#TodoList', 'RenderCount#RenderCount', 'Tabs#TabsDemo', 'Lazy#LazyBox', 'Note#Note', 'Toggle#Toggle', 'Accordion#Accordion'];

describe.skipIf(!!skip || process.env.OA_CODEMOD_PASS_RATE !== '1')('codemod pass rate (OA_CODEMOD_PASS_RATE=1)', () => {
  it('unedited codemod ports: record + gate --seed 2026', async () => {
    const results: string[] = [];
    let pass = 0;
    for (const spec of SPECS) {
      const p = project();
      const [file, exp] = spec.split('#') as [string, string];
      const r = await bridge(p, `src/${file}.tsx#${exp}`, { codemod: true });
      const unit = String(r.data.unit);
      const dir = path.join(p, 'octane-port', unit);
      const scen = path.join(dir, 'scenarios.jsonl');
      const starters = fs.readFileSync(scen, 'utf8').split('\n').filter((l) => l.trim() && !l.includes(':scope > body > textarea'));
      const extra = path.join(FIX, 'scenarios', `${file}.jsonl`);
      fs.writeFileSync(scen, [...starters, ...(fs.existsSync(extra) ? fs.readFileSync(extra, 'utf8').split('\n').filter((l) => l.trim()) : [])].join('\n') + '\n');
      // the marker is the review gate for enable; gate itself runs on the output as is
      const rec = cli(['record', dir], p);
      const g = cli(['gate', dir, '--seed', '2026'], p);
      const passed = g.code === 0 && g.out.includes('Gate passed.');
      if (passed) pass++;
      const why = (g.out + g.err).split('\n').filter((l) => /^(fail|error)|Gate|Not verified/.test(l)).join(' | ').slice(0, 300);
      results.push(`${file}: record ${rec.code} gate ${g.code} ${passed ? 'PASS' : 'FAIL'} ${passed ? '' : why}`);
    }
    console.log(`codemod pass rate ${pass}/${SPECS.length}\n` + results.join('\n'));
    expect(results.length).toBe(SPECS.length);
  }, 1_200_000);
});
