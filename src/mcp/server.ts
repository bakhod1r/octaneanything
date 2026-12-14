// Minimal MCP server: JSON-RPC 2.0, newline-delimited, over a pair of streams.
import type { Readable, Writable } from 'node:stream';
import { createInterface } from 'node:readline';
import { format } from 'node:util';
import type { Command } from '../commands/index.js';
import { UsageError } from '../unit.js';
import { checkKnownKeys, InvalidParams, TOOLS, type ToolSpec } from './tools.js';

/**
 * Handshake-based ("legacy") versions, newest first. `initialize` answers with the client's
 * version when listed, else the first.
 */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
/**
 * Per-request-metadata ("modern") versions, newest first. A request whose
 * params._meta carries "io.modelcontextprotocol/protocolVersion" is served statelessly
 * under that version (2026-07-28 basic/versioning "Backward Compatibility": a dual-era
 * server selects its behavior from how the client opens).
 */
export const MODERN_PROTOCOL_VERSIONS = ['2026-07-28'];
/** Every version this server speaks; advertised by server/discover. */
export const SUPPORTED_VERSIONS = [...MODERN_PROTOCOL_VERSIONS, ...PROTOCOL_VERSIONS];
const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_CAPS = 'io.modelcontextprotocol/clientCapabilities';
const META_SERVER = 'io.modelcontextprotocol/serverInfo';
/** 2026-07-28 schema.ts: UNSUPPORTED_PROTOCOL_VERSION. */
export const UNSUPPORTED_PROTOCOL_VERSION = -32022;
/** The tool list is fixed for the life of the process; 2026-07-28 CacheableResult.ttlMs. */
const LIST_TTL_MS = 60 * 60 * 1000;
export const TEXT_LIMIT = 32 * 1024;

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;
/**
 * Request arrived before initialize. The spec names no code for this; -32002 is avoided because
 * MCP gives it a meaning (resource not found, 2025-11-25 and earlier) and 2026-07-28 tells new
 * implementations not to use -32000..-32019. A pre-initialize request is not valid in the
 * session's current state, so it is answered as an invalid request.
 */
export const NOT_INITIALIZED = INVALID_REQUEST;
/** Negotiated version that requires servers to accept JSON-RPC batches (removed again in 2025-06-18). */
const BATCH_VERSION = '2025-03-26';
/** From this version on, argument validation failures are tool execution errors (isError), not -32602. */
const ARGS_AS_TOOL_ERROR_FROM = '2025-11-25';
export interface McpServerOptions {
  commands: Record<string, Command>;
  version: string;
  tools?: ToolSpec[];
  textLimit?: number;
  /** Redirect process.stdout/console.log to stderr during a tool call. Default true. */
  guardStdout?: boolean;
}

type Id = string | number | null;
interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

export function capText(text: string, limit: number): string {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= limit) return text;
  let cut = Buffer.from(text, 'utf8').subarray(0, limit).toString('utf8');
  if (cut.endsWith('�')) cut = cut.slice(0, -1);
  const dropped = bytes - Buffer.byteLength(cut, 'utf8');
  return `${cut}\n\n[output truncated: ${dropped} of ${bytes} bytes cut. The full data is in structuredContent (same as the CLI's --json output).]`;
}

export function createMcpServer(opts: McpServerOptions) {
  const tools = (opts.tools ?? TOOLS).filter((t) => typeof opts.commands[t.command] === 'function' && t.name !== 'mcp');
  const byName = new Map(tools.map((t) => [t.name, t]));
  const limit = opts.textLimit ?? TEXT_LIMIT;
  const guard = opts.guardStdout ?? true;
  let initialized = false;
  let negotiated: string | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  /** Requests being processed, keyed by JSON.stringify(id); the flag is set by notifications/cancelled. */
  const inFlight = new Map<string, { cancelled: boolean }>();

  async function callTool(params: Record<string, unknown>, state: { cancelled: boolean }, version: string | null): Promise<unknown> {
    const name = params.name;
    if (typeof name !== 'string') throw new InvalidParams('"name" must be a string');
    const tool = byName.get(name);
    if (!tool) throw new InvalidParams(`unknown tool "${name}"`);
    const args = params.arguments ?? {};
    if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new InvalidParams('"arguments" must be an object');
    const input = args as Record<string, unknown>;
    let cmdInput;
    try {
      checkKnownKeys(tool, input);
      cmdInput = tool.toArgs(input);
    } catch (e) {
      if (!(e instanceof InvalidParams)) throw e;
      // 2025-11-25 and 2026-07-28 server/tools "Error Handling": input validation errors are tool execution errors.
      if (version !== null && version >= ARGS_AS_TOOL_ERROR_FROM) {
        const msg = `invalid arguments for ${tool.name}: ${e.message}`;
        return {
          content: [{ type: 'text', text: capText(`TOOL ERROR (invalid arguments; no check result was produced): ${e.message}`, limit) }],
          structuredContent: { ok: false, error: msg, errorKind: 'invalid arguments' },
          isError: true,
        };
      }
      throw e; // older versions list "invalid arguments" as a protocol error (-32602)
    }
    // A call cancelled while queued is never started (the command itself cannot be interrupted).
    const run = () => (state.cancelled ? Promise.reject(new Error('cancelled')) : withStdoutGuard(guard, () => opts.commands[tool.command]!(cmdInput)));
    // One call at a time: commands share state under the unit directory.
    const p = queue.then(run, run);
    queue = p.catch(() => undefined);
    try {
      const r = await p;
      // Gate's three outcomes are mirrored as-is; a result whose data says fail or
      // not-verified is never presented as ok, whatever the command's ok flag says.
      const outcome = r.data.outcome;
      const ok = r.ok && outcome !== 'fail' && outcome !== 'not-verified';
      const head = ok
        ? ''
        : outcome === 'not-verified'
          ? `NOT VERIFIED (the tool ran correctly; the ${tool.name} result is not a pass because its held-out check was skipped or too small).\n\n`
          : `CHECK FAILED (the tool ran correctly; the ${tool.name} check did not pass).\n\n`;
      // enable/disable refusals: make every refusal message visible in the text.
      let body = r.text;
      if (Array.isArray(r.data.refusals)) {
        const missing = (r.data.refusals as { code?: unknown; message?: unknown }[]).filter((x) => typeof x?.message === 'string' && !body.includes(x.message as string));
        if (missing.length) body += (body ? '\n' : '') + missing.map((x) => `refused (${String(x.code)}): ${String(x.message)}`).join('\n');
      }
      return {
        content: [{ type: 'text', text: capText(head + body, limit) }],
        structuredContent: { ...r.data, ok },
        isError: false,
      };
    } catch (e) {
      const msg = (e as Error)?.message ?? String(e);
      const kind = e instanceof UsageError ? 'usage error' : 'tool error';
      return {
        content: [{ type: 'text', text: capText(`TOOL ERROR (${kind}; no check result was produced): ${msg}`, limit) }],
        structuredContent: { ok: false, error: msg, errorKind: kind },
        isError: true,
      };
    }
  }

  const instructions =
    'Tools check an Octane port against the original component. Pass absolute paths. A result with isError=false and structuredContent.ok=false is a failed check (fix the port), not a broken tool. For gate, structuredContent.outcome is "pass", "fail" or "not-verified"; only "pass" is a pass.';
  const serverInfo = { name: 'octane-anything', version: opts.version };
  const listTools = () =>
    tools.map((t) => ({
      name: t.name,
      title: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      annotations: { readOnlyHint: t.readOnly, destructiveHint: t.destructive ?? false, idempotentHint: t.readOnly, openWorldHint: false },
    }));

  /** 2026-07-28: stateless; every result carries resultType and identifies the server in _meta. */
  async function dispatchModern(method: string, params: Record<string, unknown>, state: { cancelled: boolean }, version: string): Promise<unknown> {
    const base = { resultType: 'complete', _meta: { [META_SERVER]: serverInfo } };
    switch (method) {
      case 'server/discover':
        return { ...base, supportedVersions: SUPPORTED_VERSIONS, capabilities: { tools: { listChanged: false } }, instructions, ttlMs: LIST_TTL_MS, cacheScope: 'public' };
      case 'tools/list':
        return { ...base, tools: listTools(), ttlMs: LIST_TTL_MS, cacheScope: 'public' };
      case 'tools/call': {
        const { _meta: _m, ...rest } = params;
        const r = (await callTool(rest, state, version)) as Record<string, unknown>;
        return { ...base, ...r };
      }
      default:
        // ping, initialize-era methods and everything else removed or not offered in 2026-07-28.
        throw Object.assign(new Error(`method not found: ${method}`), { rpc: METHOD_NOT_FOUND });
    }
  }

  async function dispatch(method: string, params: Record<string, unknown>, state: { cancelled: boolean }): Promise<unknown> {
    switch (method) {
      case 'initialize': {
        const want = params.protocolVersion;
        const protocolVersion = typeof want === 'string' && PROTOCOL_VERSIONS.includes(want) ? want : PROTOCOL_VERSIONS[0]!;
        initialized = true;
        negotiated = protocolVersion;
        return {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo,
          instructions,
        };
      }
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: listTools() };
      case 'tools/call':
        return callTool(params, state, negotiated);
      default:
        throw Object.assign(new Error(`method not found: ${method}`), { rpc: METHOD_NOT_FOUND });
    }
  }

  /** Handle one raw line. Returns the response line, or null when none is due. */
  async function handleLine(line: string): Promise<string | null> {
    if (!line.trim()) return null;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      return JSON.stringify(reply(null, undefined, { code: PARSE_ERROR, message: 'parse error' }));
    }
    if (Array.isArray(msg)) {
      // Batches: MUST be accepted in 2025-03-26 (basic/index "Batching"), absent before, removed in 2025-06-18.
      if (negotiated !== BATCH_VERSION) {
        return JSON.stringify(reply(null, undefined, { code: INVALID_REQUEST, message: `invalid request: JSON-RPC batches are not supported in protocol version ${negotiated ?? '(not initialized)'}` }));
      }
      if (msg.length === 0) return JSON.stringify(reply(null, undefined, { code: INVALID_REQUEST, message: 'invalid request: empty batch' }));
      const out = (await Promise.all(msg.map((m) => handleMessage(m, true)))).filter((r) => r !== null);
      return out.length ? JSON.stringify(out) : null;
    }
    const r = await handleMessage(msg, false);
    return r === null ? null : JSON.stringify(r);
  }

  async function handleMessage(msg: unknown, inBatch: boolean): Promise<object | null> {
    if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) {
      return reply(null, undefined, { code: INVALID_REQUEST, message: 'invalid request: expected a JSON-RPC object' });
    }
    const m = msg as Record<string, unknown>;
    const hasId = 'id' in m;
    const id = m.id as Id;
    // MCP requests MUST carry a string or integer id; null is not allowed (basic/index "Requests").
    if (m.jsonrpc !== '2.0' || typeof m.method !== 'string' || (hasId && typeof id !== 'string' && typeof id !== 'number')) {
      // Responses from the client (we send no requests) are ignored.
      if (!('method' in m) && ('result' in m || 'error' in m)) return null;
      return reply(hasId && (typeof id === 'string' || typeof id === 'number') ? id : null, undefined, { code: INVALID_REQUEST, message: 'invalid request' });
    }
    if (!hasId) {
      // Notifications never get a response. Only cancellation needs action.
      if (m.method === 'notifications/cancelled') {
        const rid = (m.params as Record<string, unknown> | undefined)?.requestId;
        const state = typeof rid === 'string' || typeof rid === 'number' ? inFlight.get(JSON.stringify(rid)) : undefined;
        if (state) state.cancelled = true;
      }
      return null;
    }
    const params = m.params ?? {};
    if (typeof params !== 'object' || params === null || Array.isArray(params)) {
      return reply(id, undefined, { code: INVALID_PARAMS, message: 'params must be an object' });
    }
    if (inBatch && m.method === 'initialize') {
      return reply(id, undefined, { code: INVALID_REQUEST, message: 'invalid request: initialize must not be part of a batch' });
    }
    // Era selection (2026-07-28 basic/versioning): a request carrying the per-request protocol
    // version in _meta is modern and served statelessly; `initialize` selects legacy semantics
    // for this stdio process. server/discover is modern-only.
    const p = params as Record<string, unknown>;
    const meta = p._meta && typeof p._meta === 'object' && !Array.isArray(p._meta) ? (p._meta as Record<string, unknown>) : null;
    const requested = meta?.[META_VERSION];
    if (m.method !== 'initialize' && (requested !== undefined || m.method === 'server/discover')) {
      if (inBatch) return reply(id, undefined, { code: INVALID_REQUEST, message: 'invalid request: JSON-RPC batches are not supported in protocol version 2026-07-28' });
      if (typeof requested !== 'string') {
        return reply(id, undefined, { code: INVALID_PARAMS, message: `invalid params: _meta["${META_VERSION}"] is required (a string)` });
      }
      if (!MODERN_PROTOCOL_VERSIONS.includes(requested)) {
        const legacy = PROTOCOL_VERSIONS.includes(requested) ? ` (${requested} is served only after an initialize handshake)` : '';
        return reply(id, undefined, {
          code: UNSUPPORTED_PROTOCOL_VERSION,
          message: `Unsupported protocol version${legacy}`,
          data: { supported: MODERN_PROTOCOL_VERSIONS, requested },
        });
      }
      const caps = meta?.[META_CAPS];
      if (typeof caps !== 'object' || caps === null || Array.isArray(caps)) {
        return reply(id, undefined, { code: INVALID_PARAMS, message: `invalid params: _meta["${META_CAPS}"] is required (an object)` });
      }
      return run(id, (state) => dispatchModern(m.method as string, p, state, requested));
    }
    if (!initialized && m.method !== 'initialize' && m.method !== 'ping') {
      return reply(id, undefined, { code: NOT_INITIALIZED, message: 'server not initialized: send initialize first' });
    }
    return run(id, (state) => dispatch(m.method as string, p, state));
  }

  async function run(id: Id, fn: (state: { cancelled: boolean }) => Promise<unknown>): Promise<object | null> {
    const key = JSON.stringify(id);
    const state = { cancelled: false };
    inFlight.set(key, state);
    let out: object;
    try {
      out = reply(id, await fn(state));
    } catch (e) {
      if (e instanceof InvalidParams) out = reply(id, undefined, { code: INVALID_PARAMS, message: e.message });
      else {
        const code = (e as { rpc?: number }).rpc;
        out = reply(id, undefined, { code: code ?? INTERNAL_ERROR, message: (e as Error)?.message ?? String(e) });
      }
    } finally {
      if (inFlight.get(key) === state) inFlight.delete(key);
    }
    // basic/utilities/cancellation: the receiver SHOULD NOT send a response for a cancelled request.
    return state.cancelled ? null : out;
  }

  /** Serve until input ends. Responses are written as they complete. */
  async function serve(input: Readable, output: Writable): Promise<void> {
    const write = output.write.bind(output);
    const rl = createInterface({ input, crlfDelay: Infinity });
    const pending = new Set<Promise<void>>();
    for await (const line of rl) {
      const p: Promise<void> = handleLine(line).then((out) => {
        if (out !== null) write(out + '\n');
      });
      pending.add(p);
      void p.finally(() => pending.delete(p));
    }
    await Promise.all(pending);
  }

  return { handleLine, serve, tools };
}

function reply(id: Id, result: unknown, error?: RpcError): object {
  return error ? { jsonrpc: '2.0', id, error } : { jsonrpc: '2.0', id, result };
}

let guardDepth = 0;
const saved: { write?: typeof process.stdout.write; log?: typeof console.log; info?: typeof console.info; debug?: typeof console.debug } = {};

/** While fn runs, anything aimed at process.stdout goes to stderr instead. */
async function withStdoutGuard<T>(on: boolean, fn: () => Promise<T>): Promise<T> {
  if (!on) return fn();
  if (guardDepth++ === 0) {
    saved.write = process.stdout.write;
    saved.log = console.log;
    saved.info = console.info;
    saved.debug = console.debug;
    const toErr = ((chunk: unknown, ...rest: unknown[]) => (process.stderr.write as (...a: unknown[]) => boolean)(chunk, ...rest)) as typeof process.stdout.write;
    process.stdout.write = toErr;
    console.log = console.info = console.debug = (...a: unknown[]) => {
      process.stderr.write(format(...a) + '\n');
    };
  }
  try {
    return await fn();
  } finally {
    if (--guardDepth === 0) {
      process.stdout.write = saved.write!;
      console.log = saved.log!;
      console.info = saved.info!;
      console.debug = saved.debug!;
    }
  }
}
