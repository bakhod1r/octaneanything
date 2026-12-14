// confidence command, gate --min-confidence and the MCP tool, through the built CLI.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { cli, CLI, demoRepo } from './helpers.js';

type Check = { name: string; status: string; reason: string };
const confidenceCheck = (r: { json: () => Record<string, unknown> }) => (r.json().checks as Check[]).find((c) => c.name === 'confidence');

describe('confidence wiring', () => {
  const repo = demoRepo(['counter']);
  const dir = path.join(repo, 'octane-port', 'counter');

  it('confidence counter --json reports a score', () => {
    const r = cli(['confidence', dir, '--json', '--max', '6', '--seed', '7'], repo);
    const j = r.json();
    expect(r.code).toBe(0);
    expect(j.ok).toBe(true);
    expect((j.counts as { run: number }).run).toBe(6);
    expect(typeof j.score).toBe('number');
  });

  it('confidence rejects an unknown flag', () => {
    expect(cli(['confidence', dir, '--bogus'], repo).code).toBe(2);
  });

  it('gate --min-confidence passes at 0, fails above the score, refuses bad values', () => {
    const pass = cli(['gate', dir, '--no-fuzz', '--min-confidence', '0', '--json'], repo);
    expect(confidenceCheck(pass)?.status).toBe('pass');
    // Weaken the scenarios (mount only) so mutants survive, then demand 100%.
    const sc = path.join(dir, 'scenarios.jsonl');
    const orig = fs.readFileSync(sc, 'utf8');
    const rec = path.join(dir, 'recording.jsonl');
    const origRec = fs.readFileSync(rec, 'utf8');
    try {
      fs.writeFileSync(sc, orig.split('\n')[0] + '\n');
      expect(cli(['record', dir], repo).code).toBe(0);
      const fail = cli(['gate', dir, '--no-fuzz', '--min-confidence', '100', '--json'], repo);
      expect(confidenceCheck(fail)?.status).toBe('fail');
      expect(fail.json().outcome).toBe('fail');
    } finally {
      fs.writeFileSync(sc, orig);
      fs.writeFileSync(rec, origRec);
    }
    expect(cli(['gate', dir, '--no-fuzz', '--min-confidence', '101'], repo).code).toBe(2);
  });

  it('a skipped confidence check makes the gate not-verified, never a pass', () => {
    const r = demoRepo([]);
    fs.mkdirSync(path.join(r, 'demo', 'flat'), { recursive: true });
    fs.writeFileSync(path.join(r, 'demo', 'flat', 'Flat.tsx'), "export function Flat() { return <p>hi</p>; }\n");
    fs.writeFileSync(path.join(r, 'demo', 'flat', 'Flat.tsrx'), "export function Flat() @{\n  <p>hi</p>\n}\n");
    const d = path.join(r, 'octane-port', 'flat');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'unit.json'), JSON.stringify({ name: 'flat', source: 'react', original: { file: 'demo/flat/Flat.tsx', export: 'Flat' }, port: { file: 'demo/flat/Flat.tsrx', export: 'Flat' } }));
    fs.writeFileSync(path.join(d, 'scenarios.jsonl'), '{"name":"mount","props":{}}\n');
    expect(cli(['record', d], r).code).toBe(0);
    const g = cli(['gate', d, '--seed', '1', '--min-confidence', '50', '--json'], r);
    expect(confidenceCheck(g)?.status).toBe('skip');
    expect(g.json().outcome).not.toBe('pass');
    expect(g.code).not.toBe(0);
  });

  it('MCP lists confidence and can call it', () => {
    const msgs = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'confidence', arguments: { unit: dir, max: 3, seed: 7 } } },
    ];
    const out = spawnSync(process.execPath, [CLI, 'mcp'], { cwd: repo, input: msgs.map((m) => JSON.stringify(m)).join('\n') + '\n', encoding: 'utf8', timeout: 200_000 });
    const rs = out.stdout.trim().split('\n').map((l) => JSON.parse(l));
    const tools = (rs.find((x) => x.id === 2).result.tools as { name: string }[]).map((t) => t.name);
    expect(tools).toContain('confidence');
    const call = rs.find((x) => x.id === 3).result;
    expect(call.isError).toBe(false);
    expect(call.structuredContent.counts.run).toBe(3);
  });
});
