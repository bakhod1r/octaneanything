// `mcp` command: stdio MCP server over the command registry.
// The registry is injected (setRegistry) so this module never imports commands/index.ts.
import type { Command, CommandResult } from '../commands/index.js';
import { VERSION } from '../version.js';
import { createMcpServer } from './server.js';

export { createMcpServer, PROTOCOL_VERSIONS, TEXT_LIMIT, capText } from './server.js';
export { TOOLS } from './tools.js';

let registry: Record<string, Command> | null = null;

export function setRegistry(commands: Record<string, Command>): void {
  registry = commands;
}

export const mcp: Command = async (): Promise<CommandResult> => {
  if (!registry) throw new Error('mcp: command registry not set (call setRegistry(commands) first)');
  const server = createMcpServer({ commands: registry, version: VERSION });
  process.stderr.write(`octane-anything ${VERSION} MCP server on stdio (${server.tools.map((t) => t.name).join(', ')})\n`);
  await server.serve(process.stdin, process.stdout);
  return { ok: true, text: '', data: {} };
};
