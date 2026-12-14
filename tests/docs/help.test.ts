// `<command> --help` is generated from COMMAND_FLAGS / VALUE_FLAGS, the tables the parser uses:
// every flag a command accepts is in its help, value flags show their argument, global help lists every command.
import { describe, expect, it } from 'vitest';
import { COMMAND_FLAGS, COMMAND_USAGE, VALUE_FLAGS, commandHelp, main } from '../../src/cli.js';
import { commands } from '../../src/commands/index.js';
import { cli } from '../e2e/helpers.js';

describe('command help', () => {
  it('every command in the registry has a COMMAND_FLAGS row and a usage line', () => {
    expect(Object.keys(commands).sort()).toEqual(Object.keys(COMMAND_FLAGS).sort());
    expect(Object.keys(COMMAND_FLAGS).filter((c) => !COMMAND_USAGE[c])).toEqual([]);
  });

  for (const [command, flags] of Object.entries(COMMAND_FLAGS)) {
    it(`${command} --help lists all of its flags (value flags with their argument) and the global ones`, () => {
      const text = commandHelp(command);
      for (const f of flags) expect(text, `--${f}`).toContain(VALUE_FLAGS.has(f) ? `--${f} <value>` : `--${f}`);
      for (const f of ['json', 'help', 'project']) expect(text).toContain(`--${f}`);
      expect(text).toContain(`octane-anything ${command}`);
    });
  }

  it('the CLI prints it for `<command> --help` and `help <command>` with exit 0, and global help lists every command', () => {
    const a = cli(['gate', '--help']);
    expect(a.code).toBe(0);
    expect(a.out).toBe(commandHelp('gate'));
    expect(cli(['help', 'ssr']).out).toBe(commandHelp('ssr'));
    const g = cli(['--help']);
    expect(g.code).toBe(0);
    for (const c of Object.keys(commands)) expect(g.out, c).toMatch(new RegExp(`^  ${c}\\b`, 'm'));
  });

  it('main is importable without side effects', () => {
    expect(typeof main).toBe('function');
  });
});
