import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { doctor, findCopies, runDoctor, satisfies, type DoctorCheck } from '../../src/commands/doctor.js';
import { input, installPkg, makeUnit, tempProject } from './fixture.js';

const BASE = { octane: '0.35.0', '@tsrx/oxc': '0.24.0' };
const run = (repo: string, node = '22.22.2') => runDoctor({ repo, root: repo, nodeVersion: node });
const get = (checks: DoctorCheck[], name: string) => {
  const c = checks.find((x) => x.name === name);
  if (!c) throw new Error(`no check ${name}; have ${checks.map((x) => x.name).join(', ')}`);
  return c;
};

describe('semver subset', () => {
  it('handles the ranges doctor reads', () => {
    expect(satisfies('22.22.2', '>=22.22.2')).toBe(true);
    expect(satisfies('22.22.1', '>=22.22.2')).toBe(false);
    expect(satisfies('6.0.3', '>=6.0 <6.1')).toBe(true);
    expect(satisfies('6.1.0', '>=6.0 <6.1')).toBe(false);
    expect(satisfies('5.9.2', '>=5.8 <6.0 || >=6.0 <6.1')).toBe(true);
    expect(satisfies('5.4.0', '^5.5.0')).toBe(false);
    expect(satisfies('5.9.0', '~5.9.0')).toBe(true);
  });
});

describe('doctor', () => {
  it('node version pass and fail', () => {
    const repo = tempProject(BASE);
    expect(get(run(repo).checks, 'node').status).toBe('pass');
    const f = get(run(repo, '20.11.0').checks, 'node');
    expect(f.status).toBe('fail');
    expect(f.fix).toBeTruthy();
  });

  it('octane and @tsrx/oxc present or missing, with fix commands', async () => {
    const good = run(tempProject(BASE)).checks;
    expect(get(good, 'octane').status).toBe('pass');
    expect(get(good, '@tsrx/oxc').status).toBe('pass');
    const repo = tempProject({});
    const bad = run(repo).checks;
    expect(get(bad, 'octane')).toMatchObject({ status: 'fail', fix: 'npm i -D octane' });
    expect(get(bad, '@tsrx/oxc').status).toBe('fail');
    fs.writeFileSync(path.join(repo, 'pnpm-lock.yaml'), '');
    expect(get(run(repo).checks, 'octane').fix).toBe('pnpm add -D octane');
    const r = await doctor(input([repo]));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/To fix:\n {2}pnpm add -D octane/);
  });

  it('flags duplicate octane copies, including scoped nesting', () => {
    const repo = tempProject(BASE);
    expect(get(run(repo).checks, 'octane copies').status).toBe('pass');
    installPkg(path.join(repo, 'node_modules', '@scope', 'lib'), 'octane', '0.34.0');
    installPkg(path.join(repo, 'node_modules', 'other'), 'octane', '0.33.0');
    expect(findCopies(repo, 'octane')).toHaveLength(3);
    const c = get(run(repo).checks, 'octane copies');
    expect(c.status).toBe('fail');
    expect(c.detail).toMatch(/3 copies/);
    expect(c.fix).toBe('npm dedupe');
  });

  it('skips sources with no unit and no dependency, never failing them', () => {
    const { checks, sources } = run(tempProject(BASE));
    for (const s of ['react', 'vue', 'svelte', 'solid', 'angular', 'vanilla', 'custom']) expect(get(checks, s).status).toBe('skip');
    expect(sources.every((s) => s.from === null)).toBe(true);
    expect(checks.some((c) => c.status === 'fail')).toBe(false);
  });

  it('detects sources from dependencies when there are no units', () => {
    const repo = tempProject({ ...BASE, react: '19.3.1', 'react-dom': '19.3.1' }, { dependencies: { react: '^19' } });
    const r = run(repo);
    expect(r.sources.find((s) => s.source === 'react')?.from).toBe('dependencies');
    expect(get(r.checks, 'react: react').status).toBe('pass');
    expect(get(r.checks, 'vue').status).toBe('skip');
  });

  it('uses unit sources over dependencies once units exist', () => {
    const repo = tempProject({ ...BASE, svelte: '5.1.0' }, { dependencies: { react: '^19' } });
    makeUnit(repo, { name: 'u', source: 'svelte' });
    const r = run(repo);
    expect(r.sources.find((s) => s.source === 'svelte')?.from).toBe('units');
    expect(get(r.checks, 'react').status).toBe('skip');
  });

  const per = (deps: Record<string, string>, source: string, extra?: (repo: string) => void) => {
    const repo = tempProject({ ...BASE, ...deps });
    extra?.(repo);
    makeUnit(repo, { name: 'u', source });
    return run(repo).checks;
  };

  it('react: >=19 and same react-dom', () => {
    expect(get(per({ react: '19.3.1', 'react-dom': '19.3.1' }, 'react'), 'react: react-dom').status).toBe('pass');
    expect(get(per({ react: '19.3.1', 'react-dom': '19.2.0' }, 'react'), 'react: react-dom')).toMatchObject({ status: 'fail', fix: 'npm i -D react-dom@19.3.1' });
    expect(get(per({ react: '18.3.1', 'react-dom': '18.3.1' }, 'react'), 'react: react').status).toBe('fail');
    expect(get(per({ react: '19.3.1' }, 'react'), 'react: react-dom').status).toBe('fail');
  });

  it('vue: 3 and matching compiler-sfc', () => {
    expect(get(per({ vue: '3.5.1', '@vue/compiler-sfc': '3.5.1' }, 'vue'), 'vue: @vue/compiler-sfc').status).toBe('pass');
    expect(get(per({ vue: '3.5.1', '@vue/compiler-sfc': '3.4.0' }, 'vue'), 'vue: @vue/compiler-sfc').status).toBe('fail');
    expect(get(per({ vue: '2.7.0', '@vue/compiler-sfc': '2.7.0' }, 'vue'), 'vue: vue').status).toBe('fail');
    expect(get(per({ vue: '3.5.1' }, 'vue'), 'vue: @vue/compiler-sfc').status).toBe('fail');
  });

  it('svelte: 5 pass, 4 warn, 3 fail, missing fail', () => {
    expect(get(per({ svelte: '5.61.0' }, 'svelte'), 'svelte: svelte').status).toBe('pass');
    expect(get(per({ svelte: '4.2.0' }, 'svelte'), 'svelte: svelte').status).toBe('warn');
    expect(get(per({ svelte: '3.0.0' }, 'svelte'), 'svelte: svelte').status).toBe('fail');
    expect(get(per({}, 'svelte'), 'svelte: svelte').status).toBe('fail');
  });

  it('solid: 1.x, babel 7, presets', () => {
    const ok = { 'solid-js': '1.9.21', 'babel-preset-solid': '1.9.19', '@babel/core': '7.29.19', '@babel/preset-typescript': '7.29.17' };
    const c = per(ok, 'solid');
    for (const n of ['solid-js', 'babel-preset-solid', '@babel/core', '@babel/preset-typescript']) expect(get(c, `solid: ${n}`).status).toBe('pass');
    expect(get(per({ ...ok, 'solid-js': '2.0.5' }, 'solid'), 'solid: solid-js').status).toBe('fail');
    expect(get(per({ ...ok, '@babel/core': '8.0.0' }, 'solid'), 'solid: @babel/core').status).toBe('fail');
    const { ['@babel/preset-typescript']: _, ...noTs } = ok;
    expect(get(per(noTs, 'solid'), 'solid: @babel/preset-typescript').status).toBe('fail');
  });

  it('angular: same versions, typescript range read from compiler-cli', () => {
    const ng = { '@angular/core': '22.3.3', '@angular/compiler': '22.3.3', '@angular/platform-browser': '22.3.3' };
    const withCli = (ts: string, range = '>=6.0 <6.1') => (repo: string) => {
      installPkg(repo, '@angular/compiler-cli', '22.3.3', { peerDependencies: { typescript: range } });
      installPkg(repo, 'typescript', ts);
    };
    const good = per(ng, 'angular', withCli('6.0.3'));
    expect(get(good, 'angular: typescript').status).toBe('pass');
    expect(get(good, 'angular: @angular/compiler-cli').status).toBe('pass');
    expect(get(good, 'angular: zone.js').status).toBe('skip');
    const badTs = get(per(ng, 'angular', withCli('5.9.2')), 'angular: typescript');
    expect(badTs.status).toBe('fail');
    expect(badTs.detail).toMatch(/>=6\.0 <6\.1/);
    expect(get(per(ng, 'angular', withCli('5.9.2', '>=5.8 <6.0')), 'angular: typescript').status).toBe('pass');
    expect(get(per({ ...ng, '@angular/compiler': '22.2.0' }, 'angular', withCli('6.0.3')), 'angular: @angular/compiler').status).toBe('fail');
  });

  it('vanilla and custom need nothing', () => {
    expect(get(per({}, 'vanilla'), 'vanilla').status).toBe('pass');
    expect(get(per({}, 'custom'), 'custom').status).toBe('pass');
  });

  it('unit health: parse error, missing files, unrecorded, stale, current', () => {
    const repo = tempProject(BASE);
    makeUnit(repo, { name: 'ok', source: 'vanilla', record: true });
    makeUnit(repo, { name: 'norec', source: 'vanilla' });
    makeUnit(repo, { name: 'stale', source: 'vanilla', record: 'stale' });
    makeUnit(repo, { name: 'noport', source: 'vanilla', port: 'missing' });
    const gone = makeUnit(repo, { name: 'noorig', source: 'vanilla', record: true });
    fs.unlinkSync(path.join(repo, 'src', 'noorig', 'C.tsx'));
    const bad = path.join(repo, 'octane-port', 'bad');
    fs.mkdirSync(bad);
    fs.writeFileSync(path.join(bad, 'unit.json'), '{oops');
    const c = run(repo).checks;
    expect(get(c, 'unit ok').status).toBe('pass');
    expect(get(c, 'unit norec').status).toBe('warn');
    expect(get(c, 'unit stale').status).toBe('warn');
    expect(get(c, 'unit noport').status).toBe('fail');
    expect(get(c, 'unit noorig').status).toBe('fail');
    expect(get(c, 'unit bad').status).toBe('fail');
    expect(gone).toBeTruthy();
  });

  it('ok only when no fail; warnings alone keep ok', async () => {
    const repo = tempProject({ ...BASE, svelte: '4.2.0' });
    makeUnit(repo, { name: 'u', source: 'svelte', record: true });
    const r = await doctor(input([repo]));
    expect((r.data.counts as Record<string, number>).warn).toBeGreaterThan(0);
    expect(r.ok).toBe(true);
  });
});
