import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import { createMcpServer, PROTOCOL_VERSIONS } from '../../src/mcp/server.js';
import type { Command } from '../../src/commands/index.js';
import { UsageError } from '../../src/unit.js';

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-mcp-'));
const unitDir = path.join(repo, 'octane-port', 'counter');
fs.mkdirSync(unitDir, { recursive: true });
fs.writeFileSync(path.join(unitDir, 'unit.json'), '{"name":"counter"}');
afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

function harness(commands: Record<string, Command>, textLimit?: number) {
  const input = new PassThrough();
  const output = new PassThrough();
  const server = createMcpServer({ commands, version: '9.9.9', textLimit });
  const done = server.serve(input, output);
  let buf = '';
  const lines: string[] = [];
  const waiters: Array<() => void> = [];
  output.on('data', (c: Buffer) => {
    buf += c.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      lines.push(buf.slice(0, i));
      buf = buf.slice(i + 1);
      waiters.splice(0).forEach((w) => w());
    }
  });
  const send = (m: unknown) => input.write((typeof m === 'string' ? m : JSON.stringify(m)) + '\n');
  async function next(): Promise<any> {
    while (!lines.length) await new Promise<void>((r) => waiters.push(r));
    return JSON.parse(lines.shift()!);
  }
  async function req(id: number, method: string, params?: unknown) {
    send({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    return next();
  }
  async function init(protocolVersion = '2025-06-18') {
    const r = await req(0, 'initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 't', version: '1' } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return r;
  }
  async function close() {
    input.end();
    await done;
    return lines;
  }
  return { send, next, req, init, close, raw: lines };
}

const ok = (text = 'all good', data: Record<string, unknown> = {}): Command => async () => ({ ok: true, text, data });

describe('mcp server', () => {
  it('handshake negotiates version', async () => {
    const h = harness({ diff: ok() });
    const r = await h.init();
    expect(r.result.protocolVersion).toBe('2025-06-18');
    expect(r.result.capabilities.tools).toBeDefined();
    expect(r.result.serverInfo).toEqual({ name: 'octane-anything', version: '9.9.9' });
    const r2 = await h.req(1, 'initialize', { protocolVersion: '1999-01-01' });
    expect(r2.result.protocolVersion).toBe(PROTOCOL_VERSIONS[0]);
    expect((await h.req(2, 'ping')).result).toEqual({});
    expect(await h.close()).toEqual([]);
  });

  it('rejects requests before initialize but allows ping', async () => {
    const h = harness({ diff: ok() });
    expect((await h.req(1, 'ping')).result).toEqual({});
    const r = await h.req(2, 'tools/list');
    // No code is specified; -32002 means "resource not found" in MCP, so -32600 is used.
    expect(r.error.code).toBe(-32600);
    await h.close();
  });

  it('lists only tools whose command exists, with annotations', async () => {
    const h = harness({ diff: ok(), gate: ok(), mcp: ok() });
    await h.init();
    const r = await h.req(1, 'tools/list');
    const names = r.result.tools.map((t: any) => t.name).sort();
    expect(names).toEqual(['diff', 'gate']);
    const diff = r.result.tools.find((t: any) => t.name === 'diff');
    expect(diff.annotations.readOnlyHint).toBe(true);
    expect(diff.inputSchema.type).toBe('object');
    expect(r.result.tools.find((t: any) => t.name === 'gate').annotations.readOnlyHint).toBe(false);
    await h.close();
  });

  it('successful call passes absolute unit and flags', async () => {
    let seen: any;
    const h = harness({
      gate: async (input) => {
        seen = input;
        return { ok: true, text: 'done', data: { checks: [] } };
      },
    });
    await h.init();
    const r = await h.req(1, 'tools/call', { name: 'gate', arguments: { repo, name: 'counter', seed: 7, noFuzz: true, acceptKnownDiffs: 'abcdef012345' } });
    expect(r.result.isError).toBe(false);
    expect(r.result.content[0]).toEqual({ type: 'text', text: 'done' });
    expect(r.result.structuredContent).toEqual({ ok: true, checks: [] });
    expect(seen).toEqual({ positional: [unitDir], flags: { seed: '7', 'no-fuzz': true, 'accept-known-diffs': 'abcdef012345' } });
    await h.close();
  });

  it('a not-verified gate is labelled NOT VERIFIED, not CHECK FAILED', async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-mcp-nv-'));
    const unitDir = path.join(repo, 'octane-port', 'u');
    fs.mkdirSync(unitDir, { recursive: true });
    fs.writeFileSync(path.join(unitDir, 'unit.json'), '{}');
    const h = harness({ gate: async () => ({ ok: false, text: 'Not verified: skipped', data: { outcome: 'not-verified', checks: [] } }) });
    await h.init();
    const r = await h.req(1, 'tools/call', { name: 'gate', arguments: { unit: unitDir, noFuzz: true } });
    expect(r.result.isError).toBe(false);
    expect(r.result.content[0].text).toMatch(/^NOT VERIFIED/);
    await h.close();
  });

  it('ok:false is a failed check, not a tool error', async () => {
    const h = harness({ diff: async () => ({ ok: false, text: '1 difference', data: { matched: 0 } }) });
    await h.init();
    const r = await h.req(1, 'tools/call', { name: 'diff', arguments: { unit: unitDir } });
    expect(r.result.isError).toBe(false);
    expect(r.result.structuredContent.ok).toBe(false);
    expect(r.result.content[0].text).toMatch(/^CHECK FAILED/);
    await h.close();
  });

  it('a throwing command yields isError', async () => {
    const h = harness({ diff: async () => { throw new UsageError('no recording'); } });
    await h.init();
    const r = await h.req(1, 'tools/call', { name: 'diff', arguments: { unit: unitDir } });
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toMatch(/usage error.*no recording/);
    expect(r.result.structuredContent).toMatchObject({ ok: false, error: 'no recording' });
    await h.close();
  });

  it('unknown tool, unknown method, bad args are JSON-RPC errors', async () => {
    const h = harness({ diff: ok() });
    await h.init();
    expect((await h.req(1, 'tools/call', { name: 'nope', arguments: {} })).error.code).toBe(-32602);
    expect((await h.req(2, 'resources/list')).error.code).toBe(-32601);
    expect((await h.req(3, 'tools/call', { name: 'diff', arguments: { bogus: 1, unit: unitDir } })).error.code).toBe(-32602);
    expect((await h.req(4, 'tools/call', { name: 'diff', arguments: { unit: path.join(repo, 'nothing') } })).error.code).toBe(-32602);
    await h.close();
  });

  it('rejects relative paths', async () => {
    const h = harness({ diff: ok(), map: ok() });
    await h.init();
    const r = await h.req(1, 'tools/call', { name: 'diff', arguments: { unit: 'octane-port/counter' } });
    expect(r.error.code).toBe(-32602);
    expect(r.error.message).toMatch(/absolute/);
    expect((await h.req(2, 'tools/call', { name: 'map', arguments: { repo: '.' } })).error.code).toBe(-32602);
    await h.close();
  });

  it('malformed JSON and invalid requests', async () => {
    const h = harness({});
    h.send('{not json');
    const r = await h.next();
    expect(r).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32700 } });
    h.send({ jsonrpc: '1.0', id: 5, method: 'ping' });
    expect((await h.next()).error.code).toBe(-32600);
    h.send([{ jsonrpc: '2.0', id: 6, method: 'ping' }]);
    expect((await h.next()).error.code).toBe(-32600);
    await h.close();
  });

  it('notifications get no response', async () => {
    const h = harness({});
    h.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    h.send({ jsonrpc: '2.0', method: 'notifications/whatever', params: {} });
    expect(await h.close()).toEqual([]);
  });

  it('truncates large text with a note', async () => {
    const h = harness({ diff: ok('x'.repeat(5000), { big: true }) }, 1000);
    await h.init();
    const r = await h.req(1, 'tools/call', { name: 'diff', arguments: { unit: unitDir } });
    const text: string = r.result.content[0].text;
    expect(text.startsWith('x'.repeat(1000))).toBe(true);
    expect(text).toMatch(/truncated: 4000 of 5000 bytes cut.*structuredContent/);
    expect(r.result.structuredContent.big).toBe(true);
    await h.close();
  });

  it('keeps stdout clean when a command prints', async () => {
    const h = harness({
      diff: async () => {
        console.log('noise from console.log');
        process.stdout.write('noise from stdout\n');
        return { ok: true, text: 'fine', data: {} };
      },
    });
    const origErr = process.stderr.write;
    const errs: string[] = [];
    const origOut = process.stdout.write;
    const outs: string[] = [];
    process.stderr.write = ((c: any) => (errs.push(String(c)), true)) as any;
    process.stdout.write = ((c: any) => (outs.push(String(c)), true)) as any;
    try {
      await h.init();
      const r = await h.req(1, 'tools/call', { name: 'diff', arguments: { unit: unitDir } });
      expect(r.result.content[0].text).toBe('fine');
    } finally {
      process.stderr.write = origErr;
      process.stdout.write = origOut;
    }
    expect(outs).toEqual([]);
    expect(errs.join('')).toMatch(/noise from console.log[\s\S]*noise from stdout/);
    const lines = await h.close();
    expect(lines).toEqual([]);
  });

  it('runs concurrent calls one at a time', async () => {
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    const slow: Command = async (input) => {
      active++;
      maxActive = Math.max(maxActive, active);
      order.push('start');
      await new Promise((r) => setTimeout(r, 20));
      order.push('end');
      active--;
      return { ok: true, text: String(input.positional[0]), data: {} };
    };
    const h = harness({ diff: slow, next: slow });
    await h.init();
    for (let i = 1; i <= 3; i++) h.send({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: i % 2 ? 'diff' : 'next', arguments: { unit: unitDir } } });
    const rs = [await h.next(), await h.next(), await h.next()];
    expect(rs.map((r) => r.id).sort()).toEqual([1, 2, 3]);
    expect(maxActive).toBe(1);
    expect(order).toEqual(['start', 'end', 'start', 'end', 'start', 'end']);
    await h.close();
  });

  it('accepts every listed version and answers unknown ones with the latest', async () => {
    expect(PROTOCOL_VERSIONS).toEqual(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);
    for (const v of PROTOCOL_VERSIONS) {
      const h = harness({ diff: ok() });
      expect((await h.init(v)).result.protocolVersion).toBe(v);
      await h.close();
    }
  });

  it('2025-11-25: argument validation failures are tool execution errors, unknown tool stays -32602', async () => {
    const h = harness({ diff: ok(), map: ok() });
    await h.init('2025-11-25');
    const rel = await h.req(1, 'tools/call', { name: 'diff', arguments: { unit: 'octane-port/counter' } });
    expect(rel.error).toBeUndefined();
    expect(rel.result.isError).toBe(true);
    expect(rel.result.content[0].text).toMatch(/invalid arguments.*absolute/);
    expect(rel.result.structuredContent).toMatchObject({ ok: false, errorKind: 'invalid arguments' });
    expect((await h.req(2, 'tools/call', { name: 'diff', arguments: { bogus: 1, unit: unitDir } })).result.isError).toBe(true);
    expect((await h.req(3, 'tools/call', { name: 'map', arguments: {} })).result.isError).toBe(true);
    expect((await h.req(4, 'tools/call', { name: 'nope', arguments: {} })).error.code).toBe(-32602);
    expect((await h.req(5, 'tools/call', { name: 'diff', arguments: [] })).error.code).toBe(-32602);
    await h.close();
  });

  it('rejects a null request id', async () => {
    const h = harness({});
    h.send({ jsonrpc: '2.0', id: null, method: 'ping' });
    expect(await h.next()).toMatchObject({ id: null, error: { code: -32600 } });
    await h.close();
  });

  it('2025-03-26: accepts batches; initialize may not be batched', async () => {
    const h = harness({ diff: ok('fine') });
    await h.init('2025-03-26');
    h.send([
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/whatever' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'diff', arguments: { unit: unitDir } } },
      { jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
    ]);
    const rs = await h.next();
    expect(Array.isArray(rs)).toBe(true);
    const byId = Object.fromEntries(rs.map((r: any) => [r.id, r]));
    expect(byId[1].result).toEqual({});
    expect(byId[2].result.content[0].text).toBe('fine');
    expect(byId[3].error.code).toBe(-32600);
    expect(rs).toHaveLength(3);
    h.send([{ jsonrpc: '2.0', method: 'notifications/whatever' }]);
    h.send([]);
    expect((await h.next()).error.code).toBe(-32600); // only the empty batch answers
    await h.close();
  });

  it('cancelled requests get no response, and a queued cancelled call never runs', async () => {
    const runs: string[] = [];
    let release!: () => void;
    const gateP = new Promise<void>((r) => (release = r));
    const h = harness({
      diff: async () => {
        runs.push('diff');
        await gateP;
        return { ok: true, text: 'diff done', data: {} };
      },
      next: async () => {
        runs.push('next');
        return { ok: true, text: 'next done', data: {} };
      },
    });
    await h.init();
    h.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'diff', arguments: { unit: unitDir } } });
    h.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'next', arguments: { unit: unitDir } } });
    await new Promise((r) => setTimeout(r, 10));
    h.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2, reason: 'test' } });
    h.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } });
    await new Promise((r) => setTimeout(r, 10));
    release();
    expect((await h.req(3, 'ping')).id).toBe(3);
    expect(await h.close()).toEqual([]);
    expect(runs).toEqual(['diff']);
  });
});
