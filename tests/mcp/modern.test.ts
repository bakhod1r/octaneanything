// Protocol 2026-07-28 (per-request _meta, server/discover, resultType) next to the handshake versions.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createMcpServer, MODERN_PROTOCOL_VERSIONS, PROTOCOL_VERSIONS, SUPPORTED_VERSIONS, UNSUPPORTED_PROTOCOL_VERSION } from '../../src/mcp/server.js';
import { TOOLS } from '../../src/mcp/tools.js';
import type { Command } from '../../src/commands/index.js';

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-mcp-modern-'));
const unitDir = path.join(repo, 'octane-port', 'counter');
fs.mkdirSync(unitDir, { recursive: true });
fs.writeFileSync(path.join(unitDir, 'unit.json'), '{"name":"counter"}');
afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

const meta = (v = '2026-07-28', extra: Record<string, unknown> = {}) => ({
  'io.modelcontextprotocol/protocolVersion': v,
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 't', version: '1' },
  ...extra,
});
const ok = (data: Record<string, unknown> = {}): Command => async () => ({ ok: true, text: 'fine', data });

async function call(server: ReturnType<typeof createMcpServer>, msg: unknown): Promise<any> {
  const out = await server.handleLine(JSON.stringify(msg));
  return out === null ? null : JSON.parse(out);
}

describe('mcp 2026-07-28', () => {
  it('server/discover advertises modern and legacy versions with resultType and cache fields', async () => {
    const s = createMcpServer({ commands: { diff: ok() }, version: '9.9.9' });
    const r = await call(s, { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: meta() } });
    expect(r.result.resultType).toBe('complete');
    expect(r.result.supportedVersions).toEqual(SUPPORTED_VERSIONS);
    expect(r.result.supportedVersions[0]).toBe('2026-07-28');
    expect(r.result.capabilities.tools).toBeDefined();
    expect(r.result._meta['io.modelcontextprotocol/serverInfo']).toEqual({ name: 'octane-anything', version: '9.9.9' });
    expect(typeof r.result.ttlMs).toBe('number');
    expect(r.result.cacheScope).toBe('public');
  });

  it('no initialize needed; tools/list and tools/call carry resultType', async () => {
    const s = createMcpServer({ commands: { diff: ok({ matched: 1 }) }, version: '1' });
    const l = await call(s, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: meta() } });
    expect(l.result.resultType).toBe('complete');
    expect(l.result.tools.map((t: any) => t.name)).toEqual(['diff']);
    const c = await call(s, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { _meta: meta(), name: 'diff', arguments: { unit: unitDir } } });
    expect(c.result.resultType).toBe('complete');
    expect(c.result.isError).toBe(false);
    expect(c.result.structuredContent).toEqual({ ok: true, matched: 1 });
  });

  it('unsupported version: -32022 with supported and requested', async () => {
    const s = createMcpServer({ commands: { diff: ok() }, version: '1' });
    const r = await call(s, { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: meta('1900-01-01') } });
    expect(r.error.code).toBe(UNSUPPORTED_PROTOCOL_VERSION);
    expect(r.error.code).toBe(-32022);
    expect(r.error.data).toEqual({ supported: MODERN_PROTOCOL_VERSIONS, requested: '1900-01-01' });
  });

  it('missing required _meta fields: -32602', async () => {
    const s = createMcpServer({ commands: { diff: ok() }, version: '1' });
    const a = await call(s, { jsonrpc: '2.0', id: 1, method: 'server/discover' });
    expect(a.error.code).toBe(-32602);
    const b = await call(s, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } });
    expect(b.error.code).toBe(-32602);
  });

  it('ping is gone in 2026-07-28 but still works for legacy', async () => {
    const s = createMcpServer({ commands: { diff: ok() }, version: '1' });
    const r = await call(s, { jsonrpc: '2.0', id: 1, method: 'ping', params: { _meta: meta() } });
    expect(r.error.code).toBe(-32601);
    expect((await call(s, { jsonrpc: '2.0', id: 2, method: 'ping' })).result).toEqual({});
  });

  it('invalid arguments are an isError tool result', async () => {
    const s = createMcpServer({ commands: { diff: ok() }, version: '1' });
    const r = await call(s, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { _meta: meta(), name: 'diff', arguments: { unit: 'relative' } } });
    expect(r.result.isError).toBe(true);
    expect(r.result.resultType).toBe('complete');
  });

  it('a dual-era client falls back: legacy initialize still works in the same process', async () => {
    const s = createMcpServer({ commands: { diff: ok() }, version: '1' });
    const r = await call(s, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'x', version: '1' } } });
    expect(r.result.protocolVersion).toBe('2025-11-25');
    expect(r.result.resultType).toBeUndefined();
    expect(PROTOCOL_VERSIONS).not.toContain('2026-07-28');
    const l = await call(s, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(l.result.resultType).toBeUndefined();
  });

  it('a legacy-only request before initialize gets a non-modern error (so a dual-era client probing elsewhere is unaffected)', async () => {
    const s = createMcpServer({ commands: { diff: ok() }, version: '1' });
    expect((await call(s, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).error.code).toBe(-32600);
  });

  it('gate outcomes are mirrored; ok never true for fail or not-verified', async () => {
    for (const [outcome, head] of [['pass', ''], ['fail', 'CHECK FAILED'], ['not-verified', 'NOT VERIFIED']] as const) {
      const s = createMcpServer({ commands: { gate: async () => ({ ok: true, text: 'x', data: { outcome } }) }, version: '1' });
      const r = await call(s, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { _meta: meta(), name: 'gate', arguments: { unit: unitDir } } });
      expect(r.result.structuredContent.outcome).toBe(outcome);
      expect(r.result.structuredContent.ok).toBe(outcome === 'pass');
      if (head) expect(r.result.content[0].text.startsWith(head)).toBe(true);
      else expect(r.result.content[0].text).toBe('x');
    }
  });

  it('every planned command has a tool; tools appear only when registered', async () => {
    const names = TOOLS.map((t) => t.name);
    for (const n of ['doctor', 'analyze', 'bridge', 'record', 'diff', 'fuzz', 'gate', 'report', 'map', 'next', 'selftest', 'confidence', 'enable', 'disable', 'bench']) expect(names).toContain(n);
    expect(names).not.toContain('watch');
    const s = createMcpServer({ commands: { report: ok() }, version: '1' });
    expect(s.tools.map((t) => t.name)).toEqual(['report']);
    const report = TOOLS.find((t) => t.name === 'report')!;
    expect(report.toArgs({ unit: unitDir, html: true })).toEqual({ positional: [unitDir], flags: { html: true } });
  });

  it('enable/disable/bridge arguments map to the real flags; refusals and gate notes reach the text', async () => {
    const t = (n: string) => TOOLS.find((x) => x.name === n)!;
    expect(t('enable').toArgs({ unit: unitDir, runtimeFlag: true })).toEqual({ positional: [unitDir], flags: { 'runtime-flag': true } });
    expect(t('disable').toArgs({ unit: unitDir, cascade: true })).toEqual({ positional: [unitDir], flags: { cascade: true } });
    expect(t('bridge').toArgs({ repo, target: 'src/C.tsx#C', codemod: true }).flags).toEqual({ codemod: true });
    expect(t('enable').readOnly).toBe(false);
    expect(t('disable').readOnly).toBe(false);
    const refusals = [{ code: 'no-current-gate', message: 'unit counter has no current passing gate' }];
    const s = createMcpServer({ commands: { enable: async () => ({ ok: false, text: 'enable refused', data: { refusals } }), gate: async () => ({ ok: true, text: 'PASS (codemod output, unreviewed)', data: { outcome: 'pass' } }) }, version: '1' });
    const r = await call(s, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { _meta: meta(), name: 'enable', arguments: { unit: unitDir } } });
    expect(r.result.isError).toBe(false);
    expect(r.result.structuredContent.ok).toBe(false);
    expect(r.result.content[0].text).toContain('unit counter has no current passing gate');
    const g = await call(s, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { _meta: meta(), name: 'gate', arguments: { unit: unitDir } } });
    expect(g.result.content[0].text).toContain('codemod output, unreviewed');
  });
});
