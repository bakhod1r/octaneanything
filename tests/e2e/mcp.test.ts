// Spawns the real stdio server: initialize, tools/list, one read-only call.
import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { CLI, ROOT } from './helpers.js';

function session(messages: object[]): Promise<Record<string, unknown>[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, 'mcp'], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    const replies: Record<string, unknown>[] = [];
    const want = messages.filter((m) => 'id' in m).length;
    child.stdout.on('data', (d) => {
      buf += String(d);
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) replies.push(JSON.parse(line));
        if (replies.length === want) {
          child.stdin.end();
          resolve(replies);
        }
      }
    });
    child.on('error', reject);
    setTimeout(() => {
      child.kill();
      reject(new Error('mcp timeout'));
    }, 60_000);
    for (const m of messages) child.stdin.write(JSON.stringify(m) + '\n');
  });
}

describe('mcp server over stdio', () => {
  it('initializes, lists tools and runs map', async () => {
    const r = await session([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'map', arguments: { repo: ROOT } } },
    ]);
    expect((r[0]!.result as { serverInfo: { name: string } }).serverInfo.name).toContain('octane-anything');
    const tools = (r[1]!.result as { tools: { name: string }[] }).tools.map((t) => t.name);
    for (const t of ['record', 'diff', 'gate', 'bridge', 'analyze', 'map', 'next', 'report', 'doctor', 'selftest', 'fuzz', 'confidence']) expect(tools).toContain(t);
    const call = r[2]!.result as { isError: boolean; content: { text: string }[] };
    expect(call.isError).toBe(false);
    expect(call.content[0]!.text).toContain('counter');
  });
});
