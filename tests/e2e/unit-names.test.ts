// Unit names and bridge targets must stay inside the project (CLI and MCP).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { CLI, ROOT, cli } from './helpers.js';
import { assertUnitName, isPlainUnitName } from '../../src/unit.js';

const SRC = `export function C({ n }: { n: number }) { return <b>{n}</b>; }\n`;

function project(): { repo: string; outer: string } {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-names-'));
  const repo = path.join(outer, 'proj');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module","private":true}');
  fs.writeFileSync(path.join(repo, 'src', 'C.tsx'), SRC);
  fs.writeFileSync(path.join(outer, 'Secret.tsx'), SRC);
  return { repo, outer };
}

function mcpCall(args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, 'mcp'], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += String(d);
      for (const line of buf.split('\n')) {
        if (!line.trim()) continue;
        const m = JSON.parse(line);
        if (m.id === 2) {
          child.stdin.end();
          resolve({ isError: !!m.result?.isError || !!m.error, text: JSON.stringify(m.result ?? m.error) });
        }
      }
    });
    child.on('error', reject);
    setTimeout(() => (child.kill(), reject(new Error('timeout'))), 60_000);
    const send = (m: object) => child.stdin.write(JSON.stringify(m) + '\n');
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'bridge', arguments: args } });
  });
}

describe('plain unit names', () => {
  it('the shared rule', () => {
    for (const bad of ['', '.', '..', '../../evil', 'a/b', 'a\\b', 'a\0b']) expect(isPlainUnitName(bad)).toBe(false);
    for (const good of ['counter', 'my-unit_2', 'a.b']) expect(isPlainUnitName(good)).toBe(true);
    expect(() => assertUnitName('../x')).toThrow(/plain unit name/);
  });
  it('CLI bridge refuses a traversing --name and writes nothing outside', () => {
    const { repo, outer } = project();
    const r = cli(['bridge', repo, 'src/C.tsx#C', '--name', '../../evil']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/plain unit name/);
    expect(fs.readdirSync(outer).sort()).toEqual(['Secret.tsx', 'proj']);
    expect(fs.existsSync(path.join(repo, 'octane-port'))).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(outer), 'evil'))).toBe(false);
  });
  it('CLI bridge refuses a target outside the project root, also through a symlink', () => {
    const { repo, outer } = project();
    const r = cli(['bridge', repo, '../Secret.tsx#C']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/outside the project root/);
    fs.symlinkSync(path.join(outer, 'Secret.tsx'), path.join(repo, 'src', 'Link.tsx'));
    const r2 = cli(['bridge', repo, 'src/Link.tsx#C']);
    expect(r2.code).toBe(2);
    expect(r2.err).toMatch(/outside the project root/);
    expect(fs.existsSync(path.join(repo, 'octane-port'))).toBe(false);
  });
  it('MCP bridge refuses both', async () => {
    const { repo, outer } = project();
    const a = await mcpCall({ repo, target: 'src/C.tsx#C', name: '../../evil' });
    expect(a.isError).toBe(true);
    expect(a.text).toMatch(/plain unit name/);
    const b = await mcpCall({ repo, target: '../Secret.tsx#C' });
    expect(b.isError).toBe(true);
    expect(b.text).toMatch(/outside the project root/);
    expect(fs.readdirSync(outer).sort()).toEqual(['Secret.tsx', 'proj']);
    expect(fs.existsSync(path.join(repo, 'octane-port'))).toBe(false);
  });
  it('CLI bridge --port refuses relative ../, absolute, symlink-out and new file under a symlinked dir; writes nothing', () => {
    const { repo, outer } = project();
    const sink = path.join(outer, 'sink');
    fs.mkdirSync(sink);
    fs.symlinkSync(sink, path.join(repo, 'src', 'out'), 'dir');
    fs.symlinkSync(path.join(outer, 'victim.tsrx'), path.join(repo, 'src', 'dangling.tsrx'));
    fs.writeFileSync(path.join(outer, 'existing.tsrx'), 'KEEP');
    fs.symlinkSync(path.join(outer, 'existing.tsrx'), path.join(repo, 'src', 'ex.tsrx'));
    for (const port of ['../evil.tsrx', path.join(outer, 'abs.tsrx'), 'src/out/new.tsrx', 'src/ex.tsrx', 'src/dangling.tsrx']) {
      const r = cli(['bridge', repo, 'src/C.tsx#C', '--port', port]);
      expect(r.code, port).toBe(2);
      expect(r.err, port).toMatch(/outside the project root|dangling symlink/);
    }
    expect(fs.readdirSync(sink)).toEqual([]);
    expect(fs.existsSync(path.join(outer, 'evil.tsrx'))).toBe(false);
    expect(fs.existsSync(path.join(outer, 'abs.tsrx'))).toBe(false);
    expect(fs.existsSync(path.join(outer, 'victim.tsrx'))).toBe(false);
    expect(fs.readFileSync(path.join(outer, 'existing.tsrx'), 'utf8')).toBe('KEEP');
    expect(fs.existsSync(path.join(repo, 'octane-port'))).toBe(false);
  });
  it('CLI bridge --port inside the project still works (new subdir)', () => {
    const { repo } = project();
    const r = cli(['bridge', repo, 'src/C.tsx#C', '--port', 'ports/C.tsrx']);
    expect(r.err).not.toMatch(/outside the project/);
    expect(fs.existsSync(path.join(repo, 'ports', 'C.tsrx'))).toBe(true);
  });
  it('CLI bridge --name of an existing file gives a message, not EEXIST', () => {
    const { repo } = project();
    fs.mkdirSync(path.join(repo, 'octane-port'));
    fs.writeFileSync(path.join(repo, 'octane-port', 'audit.jsonl'), '');
    const r = cli(['bridge', repo, 'src/C.tsx#C', '--name', 'audit.jsonl']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/is a file, not a unit directory/);
    expect(r.err).not.toMatch(/EEXIST/);
    expect(fs.readFileSync(path.join(repo, 'octane-port', 'audit.jsonl'), 'utf8')).toBe('');
  });
});
