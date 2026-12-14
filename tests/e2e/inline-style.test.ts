// Inline styles: React writes them through jsdom's CSSOM ("outline: medium" for outline:none), a static
// Octane style attribute keeps the text. Both must compare equal when the declared style is equal.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, ROOT } from './helpers.js';

describe('inline style serialization', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-style-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module","private":true}');
  fs.cpSync(path.join(ROOT, 'tests/fixtures/styles'), path.join(repo, 'demo'), { recursive: true });
  const dir = path.join(repo, 'octane-port', 'box');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name: 'box', source: 'react', original: { file: 'demo/Box.tsx', export: 'Box' }, port: { file: 'demo/Box.tsrx', export: 'Box' } }));
  fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), JSON.stringify({ name: 'mount', props: {}, steps: [] }) + '\n');
  const port = path.join(repo, 'demo', 'Box.tsrx');
  const good = fs.readFileSync(port, 'utf8');

  it('the original reads outline: medium, the port outline:none, and they match', () => {
    expect(cli(['record', dir]).code).toBe(0);
    expect(cli(['diff', dir]).out).toContain('1/1 scenarios match');
  });
  it('a port with a different outline, or a different color, is refused', () => {
    fs.writeFileSync(port, good.replace('outline:none', 'outline:1px solid'));
    expect(cli(['diff', dir]).code).toBe(1);
    fs.writeFileSync(port, good.replace('color:red', 'color:blue'));
    const r = cli(['diff', dir]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/color/);
    fs.writeFileSync(port, good);
    expect(cli(['diff', dir]).code).toBe(0);
  });
});
