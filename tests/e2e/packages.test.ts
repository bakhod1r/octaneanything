// Packages: a CommonJS React library on the original side, an Octane binding that
// ships .tsrx source on the port side, and audit lines of other kinds.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, ROOT } from './helpers.js';

function repo(): string {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-pkg-'));
  fs.writeFileSync(path.join(r, 'package.json'), '{"type":"module"}');
  // Own node_modules: links to the real packages, plus a fake Octane binding.
  const nm = path.join(r, 'node_modules');
  fs.mkdirSync(nm);
  for (const p of ['octane', 'react', 'react-dom', 'scheduler', 'react-paginate', 'prop-types', '@tsrx']) {
    if (fs.existsSync(path.join(ROOT, 'node_modules', p))) fs.symlinkSync(path.join(ROOT, 'node_modules', p), path.join(nm, p), 'dir');
  }
  const fake = path.join(nm, '@octanejs', 'fake-badge', 'src');
  fs.mkdirSync(fake, { recursive: true });
  fs.writeFileSync(path.join(nm, '@octanejs', 'fake-badge', 'package.json'), JSON.stringify({ name: '@octanejs/fake-badge', version: '0.0.0', type: 'module', exports: { '.': './src/index.tsrx' } }));
  fs.writeFileSync(path.join(fake, 'index.tsrx'), "export function Badge({ text }: { text: string }) @{ <b class=\"badge\">{text}</b> }\n");
  fs.mkdirSync(path.join(r, 'src'));
  return r;
}

function unit(r: string, name: string, base: string, sc: object[]): string {
  const dir = path.join(r, 'octane-port', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name, source: 'react', original: { file: `src/${base}.tsx`, export: base }, port: { file: `src/${base}.tsrx`, export: base } }));
  fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), sc.map((s) => JSON.stringify(s)).join('\n') + '\n');
  return dir;
}

describe('packages', () => {
  it('a CommonJS React component library mounts on the original side', () => {
    const r = repo();
    fs.writeFileSync(path.join(r, 'src', 'Pages.tsx'), `import ReactPaginate from 'react-paginate';
export function Pages({ count }: { count: number }) { return <ReactPaginate pageCount={count} pageRangeDisplayed={3} marginPagesDisplayed={1} />; }
`);
    fs.writeFileSync(path.join(r, 'src', 'Pages.tsrx'), "export function Pages({ count }: { count: number }) @{ <ul>{String(count)}</ul> }\n");
    const dir = unit(r, 'pages', 'Pages', [{ name: 'mount', props: { count: 5 } }]);
    const rec = cli(['record', dir]);
    expect(rec.code).toBe(0);
    expect(rec.out).not.toMatch(/throws on mount/);
    const line = fs.readFileSync(path.join(dir, 'recording.jsonl'), 'utf8').split('\n')[1]!;
    expect(line).toContain('"tag":"li"');
  });
  it('an @octanejs binding that ships .tsrx is compiled into the port bundle', () => {
    const r = repo();
    fs.writeFileSync(path.join(r, 'src', 'Tag.tsx'), `export function Tag({ text }: { text: string }) { return <b className="badge">{text}</b>; }\n`);
    fs.writeFileSync(path.join(r, 'src', 'Tag.tsrx'), "import { Badge } from '@octanejs/fake-badge';\nexport function Tag({ text }: { text: string }) @{ <Badge text={text} /> }\n");
    const dir = unit(r, 'tag', 'Tag', [{ name: 'mount', props: { text: 'hi' } }]);
    expect(cli(['record', dir]).code).toBe(0);
    const d = cli(['diff', dir]);
    expect(d.out).toContain('1/1 scenarios match');
  });
  it('map counts only gate lines of audit.jsonl', () => {
    const r = repo();
    fs.writeFileSync(path.join(r, 'src', 'Tag.tsx'), `export function Tag() { return <b>x</b>; }\n`);
    fs.writeFileSync(path.join(r, 'src', 'Tag.tsrx'), "export function Tag() @{ <b>{'x'}</b> }\n");
    const dir = unit(r, 'tag', 'Tag', [{ name: 'mount', props: {} }]);
    expect(cli(['record', dir]).code).toBe(0);
    const g = cli(['gate', dir, '--seed', '1']);
    expect(g.code).toBe(0);
    // A clean pass prints exactly one outcome line.
    expect(g.out.trimEnd().split('\n').slice(-1)[0]).toBe('Gate passed.');
    expect(g.out).not.toContain('Not verified');
    expect((cli(['gate', dir, '--seed', '1', '--json']).json() as { outcome: string }).outcome).toBe('pass');
    fs.appendFileSync(path.join(r, 'octane-port', 'audit.jsonl'), JSON.stringify({ kind: 'enable', at: new Date(Date.now() + 60_000).toISOString(), unit: 'tag', ok: false }) + '\n');
    const m = cli(['map', r, '--json']).json() as { units: { name: string; gateCurrent: boolean }[] };
    expect(m.units[0]!.gateCurrent).toBe(true);
  });
});
