// The README command table, the CLI's command table (COMMAND_FLAGS in src/cli.ts), its --help text
// and the MCP tool list must agree. A documented flag the CLI refuses, a command the README does not
// list, or a flag the CLI accepts that no README row mentions, fails here.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMMAND_FLAGS } from '../../src/cli.js';
import { TOOLS } from '../../src/mcp/tools.js';
import { ROOT } from '../e2e/helpers.js';

const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const GLOBAL = ['json', 'help', 'project'];
/** Flags the CLI accepts that are deliberately not a README table entry (each with the reason). */
const UNDOCUMENTED: Record<string, string[]> = {
  diff: ['allow-compat'], // README documents it under gate and in "What a pass means"
};

/** Rows of the README command table: command word, plus the text of the row. */
function rows(): { command: string; text: string }[] {
  const start = readme.indexOf('| Command | What it does |');
  const end = readme.indexOf('\n\n', start);
  return readme
    .slice(start, end)
    .split('\n')
    .slice(2)
    .map((line) => {
      const first = /^\|\s*`([^`]+)`/.exec(line);
      return { command: first ? first[1]!.split(/\s+/)[0]! : '', text: line };
    })
    .filter((r) => r.command);
}

const table = rows();

describe('README command table vs the CLI', () => {
  it('lists every command the CLI has', () => {
    const documented = new Set(table.map((r) => r.command));
    expect(Object.keys(COMMAND_FLAGS).filter((c) => !documented.has(c))).toEqual([]);
  });

  it('lists no command the CLI does not have', () => {
    expect(table.map((r) => r.command).filter((c) => !(c in COMMAND_FLAGS))).toEqual([]);
  });

  for (const command of Object.keys(COMMAND_FLAGS)) {
    const text = table.filter((r) => r.command === command).map((r) => r.text).join('\n');
    const allowed = new Set([...GLOBAL, ...COMMAND_FLAGS[command]!]);

    it(`${command}: every flag in its README row is accepted by the CLI`, () => {
      const mentioned = [...text.matchAll(/`?--([a-z][a-z-]*)/g)].map((m) => m[1]!);
      expect(mentioned.filter((f) => !allowed.has(f))).toEqual([]);
    });

    it(`${command}: every flag the CLI accepts is in its README row`, () => {
      const missing = COMMAND_FLAGS[command]!.filter((f) => !text.includes(`--${f}`) && !(UNDOCUMENTED[command] ?? []).includes(f));
      expect(missing).toEqual([]);
    });
  }
});

describe('README vs MCP tools', () => {
  it('names every MCP tool', () => {
    const row = table.find((r) => r.command === 'mcp')!.text;
    expect(TOOLS.map((t) => t.name).filter((n) => !row.includes(`\`${n}\``))).toEqual([]);
  });
});

describe('--help text vs the CLI', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'cli.ts'), 'utf8');
  const help = src.slice(src.indexOf('const HELP'), src.indexOf('export async function main'));

  it('mentions every command', () => {
    const missing = Object.keys(COMMAND_FLAGS).filter((c) => !new RegExp(`^  ${c}\\b`, 'm').test(help));
    expect(missing).toEqual([]);
  });
});

describe('docs mention the fake clock, generated ids and the observer version', () => {
  const how = fs.readFileSync(path.join(ROOT, 'docs', 'how-it-works.md'), 'utf8');
  const skill = fs.readFileSync(path.join(ROOT, 'skills', 'octane-anything', 'SKILL.md'), 'utf8');
  it('README, how-it-works and SKILL.md document `"clock": "fake"` and `advance`', () => {
    for (const t of [readme, how, skill]) {
      expect(t).toContain('"clock": "fake"');
      expect(t).toContain('advance');
    }
  });
  it('the fake-clock demo unit the docs name exists and uses the fake clock', () => {
    const unit = JSON.parse(fs.readFileSync(path.join(ROOT, 'octane-port', 'debounce-search', 'unit.json'), 'utf8'));
    expect(unit.clock).toBe('fake');
    expect(readme).toContain('demo/debounce-search');
  });
  it('how-it-works names the current OBSERVER_VERSION', () => {
    const v = /OBSERVER_VERSION\s*=\s*(\d+)/.exec(fs.readFileSync(path.join(ROOT, 'src', 'version.ts'), 'utf8'))![1]!;
    expect(how).toContain(`observer version ${v}`);
  });
});
