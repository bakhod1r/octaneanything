#!/usr/bin/env node
// pack-check: prove the published package works on its own.
// npm pack -> install the tarball into a fresh temp project with react, react-dom,
// octane and @tsrx/oxc -> copy the counter demo in -> run doctor, bridge, record,
// diff, gate, and ssr (the SSR demo) through the INSTALLED binary. A file missing from "files", a broken
// "bin", or a runtime import of a devDependency fails here.
// Never publishes. Needs the network for npm install: offline exits 3 ("skipped").
// Exit codes: 0 all passed, 1 a step failed, 2 usage/setup problem, 3 skipped (offline).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const keep = process.argv.includes('--keep');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function run(cmd, args, cwd, { allowFail = false, quiet = false } = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, npm_config_fund: 'false', npm_config_audit: 'false', npm_config_update_notifier: 'false' } });
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  if (!quiet) process.stdout.write(`$ ${cmd} ${args.join(' ')}  (in ${cwd})\n${out.trim() ? out.trimEnd() + '\n' : ''}`);
  if (r.status !== 0 && !allowFail) {
    const e = new Error(`${cmd} ${args.join(' ')} exited ${r.status}`);
    e.output = out;
    throw e;
  }
  return { status: r.status, out };
}

// Offline? One registry round-trip with a short timeout.
const ping = spawnSync('npm', ['ping', '--fetch-timeout=8000', '--fetch-retries=0'], { encoding: 'utf8' });
if (ping.status !== 0) {
  console.log('pack-check SKIPPED: the npm registry is not reachable (offline?). Nothing was checked.');
  process.exit(3);
}

if (!fs.existsSync(path.join(ROOT, 'dist', 'cli.js'))) {
  console.error('pack-check: dist/cli.js is missing; run `npm run build` first.');
  process.exit(2);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-pack-check-'));
const steps = [];
let failed = false;
try {
  // 1. pack (no publish; --dry-run is NOT used so the real tarball is tested)
  const packDir = path.join(work, 'pack');
  fs.mkdirSync(packDir);
  const packed = run('npm', ['pack', '--json', '--pack-destination', packDir], ROOT, { quiet: true });
  const info = JSON.parse(packed.out.slice(packed.out.indexOf('[')))[0];
  const tarball = path.join(packDir, info.filename);
  console.log(`packed ${info.filename}: ${info.files.length} files, ${info.size} bytes`);
  if (!info.files.some((f) => f.path === 'dist/from-tests/runtime/recorder.cjs')) throw new Error('the tarball does not contain dist/from-tests/runtime/recorder.cjs');
  steps.push({ step: 'pack', ok: true });

  // 2. fresh project
  const proj = path.join(work, 'project');
  fs.mkdirSync(proj);
  fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'pack-check-project', private: true, type: 'module' }, null, 2));
  const dev = pkg.devDependencies ?? {};
  const peers = ['react', 'react-dom', 'octane', '@tsrx/oxc'].map((n) => (dev[n] ? `${n}@${dev[n]}` : n));
  run('npm', ['install', '--no-audit', '--no-fund', tarball, ...peers], proj);
  steps.push({ step: 'install', ok: true });

  // 3. one demo original + port, and its scenarios
  fs.mkdirSync(path.join(proj, 'demo', 'counter'), { recursive: true });
  for (const f of ['Counter.tsx', 'Counter.tsrx']) fs.copyFileSync(path.join(ROOT, 'demo', 'counter', f), path.join(proj, 'demo', 'counter', f));
  for (const f of ['tsconfig.json']) if (fs.existsSync(path.join(ROOT, f))) fs.copyFileSync(path.join(ROOT, f), path.join(proj, f));

  // 4. the installed binary, not this checkout
  const bin = path.join(proj, 'node_modules', '.bin', 'octane-anything');
  if (!fs.existsSync(bin)) throw new Error('node_modules/.bin/octane-anything is missing: check "bin" in package.json');
  const oa = (args, opts) => run(bin, args, proj, opts);
  const check = (name, args, ok) => {
    const r = oa(args, { allowFail: true });
    // A bin that silently does nothing (exit 0, no output) is a failure, not a pass.
    const silent = !r.out.trim();
    if (silent) console.log(`  (no output at all from: octane-anything ${args.join(' ')})`);
    const pass = !silent && ok(r);
    steps.push({ step: name, ok: pass });
    if (!pass) failed = true;
    return r;
  };
  check('doctor', ['doctor', '.'], (r) => r.status === 0);
  check('bridge', ['bridge', '.', 'demo/counter/Counter.tsx#Counter', '--name', 'counter'], (r) => r.status === 0);
  const unitDir = path.join(proj, 'octane-port', 'counter');
  if (!fs.existsSync(unitDir)) throw new Error('bridge created no unit directory; the remaining steps cannot run');
  fs.copyFileSync(path.join(ROOT, 'octane-port', 'counter', 'scenarios.jsonl'), path.join(unitDir, 'scenarios.jsonl'));
  check('record', ['record', 'counter'], (r) => r.status === 0);
  check('diff', ['diff', 'counter'], (r) => r.status === 0);
  check('gate', ['gate', 'counter', '--seed', '2026', '--json'], (r) => {
    try {
      return JSON.parse(r.out.slice(r.out.indexOf('{'))).outcome === 'pass';
    } catch {
      return false;
    }
  });

  // 5. ssr: the child scripts are located differently outside this repo (see childScript in src/ssr/build.ts).
  // Copy the SSR React demo (original + port + its unit) and run the installed binary on it.
  const ssrUnit = 'ssr-react-widget';
  fs.mkdirSync(path.join(proj, 'demo', ssrUnit), { recursive: true });
  for (const f of ['Widget.jsx', 'Widget.tsrx']) fs.copyFileSync(path.join(ROOT, 'demo', ssrUnit, f), path.join(proj, 'demo', ssrUnit, f));
  fs.mkdirSync(path.join(proj, 'octane-port', ssrUnit), { recursive: true });
  for (const f of ['unit.json', 'scenarios.jsonl']) fs.copyFileSync(path.join(ROOT, 'octane-port', ssrUnit, f), path.join(proj, 'octane-port', ssrUnit, f));
  check('ssr', ['ssr', ssrUnit], (r) => {
    const lines = r.out.split('\n');
    const count = (tag) => lines.filter((l) => new RegExp(`^\\s*pass\\s+\\(${tag}\\)`).test(l)).length;
    // all three checks (server HTML, hydration, behavior) passed, in every scenario, and nothing failed or was skipped
    return r.status === 0 && count('a') > 0 && count('a') === count('b') && count('b') === count('c') && !/^\s*(fail|skip)\s/m.test(r.out) && /SSR check passed\./.test(r.out);
  });
} catch (e) {
  failed = true;
  steps.push({ step: 'setup', ok: false, error: e.message });
  console.error(`pack-check: ${e.message}`);
  if (e.output) console.error(e.output.slice(-3000));
} finally {
  console.log('\npack-check results:');
  for (const s of steps) console.log(`  ${s.ok ? 'ok  ' : 'FAIL'} ${s.step}${s.error ? ': ' + s.error : ''}`);
  if (keep) console.log(`kept ${work}`);
  else fs.rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
