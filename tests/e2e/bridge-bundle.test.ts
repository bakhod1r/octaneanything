// bridge: a bundle failure prints the real esbuild error and exits 1; JSX in .js bundles for React/Preact/Solid
// project files; analyze does not call an unbundlable file "ready".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, ROOT } from './helpers.js';

describe('bridge and analyze: bundling problems', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-bb-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module","private":true}');
  fs.mkdirSync(path.join(repo, 'src'));
  const w = (f: string, t: string) => fs.writeFileSync(path.join(repo, 'src', f), t);
  w('Missing.tsx', "import { thing } from 'no-such-pkg';\nexport function Missing() { return <p>{thing}</p>; }\n");
  w('Bare.js', 'export function Bare() { return <p>x</p>; }\n');
  w('Jsx.js', "import * as React from 'react';\nexport function Jsx() { return <p>jsx in js</p>; }\n");
  w('Sol.js', "import { createSignal } from 'solid-js';\nexport function Sol() { const [n] = createSignal(3); return <p>solid {n()}</p>; }\n");

  it('prints the real error for a missing package, writes the unit, exits 1', () => {
    const r = cli(['bridge', repo, 'src/Missing.tsx#Missing', '--name', 'missing']);
    expect(r.code).toBe(1);
    expect(r.out + r.err).toContain('Could not resolve "no-such-pkg"');
    expect(r.out).not.toMatch(/could not bundle the original:\s*\n/);
    expect(fs.existsSync(path.join(repo, 'octane-port', 'missing', 'unit.json'))).toBe(true);
  });

  it('JSX in a .js file of a React original bundles and records', () => {
    const b = cli(['bridge', repo, 'src/Jsx.js#Jsx', '--name', 'jsx']);
    expect(b.code, b.out + b.err).toBe(0);
    expect(b.out).not.toMatch(/does not bundle/);
    const r = cli(['record', path.join(repo, 'octane-port', 'jsx')]);
    expect(r.code, r.out + r.err).toBe(0);
    expect(fs.readFileSync(path.join(repo, 'octane-port', 'jsx', 'recording.jsonl'), 'utf8')).toContain('jsx in js');
  });

  it('JSX in a .js file of a Solid original bundles and records', () => {
    const b = cli(['bridge', repo, 'src/Sol.js#Sol', '--name', 'sol', '--source', 'solid']);
    expect(b.code, b.out + b.err).toBe(0);
    const r = cli(['record', path.join(repo, 'octane-port', 'sol')]);
    expect(r.code, r.out + r.err).toBe(0);
    expect(fs.readFileSync(path.join(repo, 'octane-port', 'sol', 'recording.jsonl'), 'utf8')).toContain('solid');
  });

  it('a .js file with JSX that bridge cannot detect as React: real error, exit 1; --source react works', () => {
    const r = cli(['bridge', repo, 'src/Bare.js#Bare', '--name', 'bare']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('JSX syntax extension is not currently enabled');
    const f = cli(['bridge', repo, 'src/Bare.js#Bare', '--name', 'bare2', '--source', 'react']);
    expect(f.code, f.out + f.err).toBe(0);
  });

  it('analyze does not call the unbundlable file ready', () => {
    const r = cli(['analyze', path.join(repo, 'src'), '--json']);
    const data = JSON.parse(r.out) as { units: { export: string; readiness: string }[] };
    const by = Object.fromEntries(data.units.map((u) => [u.export, u.readiness]));
    expect(by.Bare).toBe('blocked');
    expect(by.Jsx).toBe('ready');
  });
});
