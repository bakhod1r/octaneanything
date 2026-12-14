#!/usr/bin/env node
// octane-anything command line.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { VERSION } from './version.js';
import { commands, type CommandResult } from './commands/index.js';
import { setProject, UsageError } from './unit.js';

export interface ParsedArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
}

export const VALUE_FLAGS = new Set(['seed', 'fresh', 'perturbed', 'accept-known-diffs', 'source', 'name', 'port', 'project', 'include', 'exclude', 'iterations', 'warmup', 'debounce', 'runner', 'only', 'approx', 'max', 'jobs', 'timeout', 'skip', 'min-confidence']);

/** Flags every command accepts. */
const GLOBAL_FLAGS = ['json', 'help', 'project'];

/** Flags each command accepts, besides the global ones. Anything else is an error. */
export const COMMAND_FLAGS: Record<string, string[]> = {
  doctor: [],
  analyze: ['source', 'include', 'exclude'],
  bridge: ['name', 'source', 'port', 'force', 'codemod', 'reset-scenarios'],
  record: ['allow-nondeterministic', 'from-tests', 'all', 'accept', 'dry-run', 'no-compositions', 'compositions', 'runner', 'only', 'approx'],
  diff: ['allow-compat'],
  fuzz: ['seed', 'fresh', 'perturbed', 'keep'],
  confidence: ['max', 'seed', 'jobs', 'timeout', 'fuzz', 'only', 'skip'],
  gate: ['seed', 'fresh', 'perturbed', 'accept-known-diffs', 'allow-compat', 'no-fuzz', 'ssr', 'no-original', 'min-confidence'],
  report: ['html', 'verify', 'seed'],
  map: [],
  next: [],
  selftest: ['source', 'keep', 'thorough'],
  mcp: [],
  enable: ['runtime-flag'],
  disable: ['cascade'],
  watch: ['gate', 'debounce'],
  bench: ['iterations', 'warmup'],
  ssr: ['no-original', 'accept-known-diffs'],
};

/** One line per command: its positional arguments and what it does (command help is built from this and COMMAND_FLAGS). */
export const COMMAND_USAGE: Record<string, { args: string; does: string }> = {
  doctor: { args: '[repo]', does: "check Node and the target project's packages" },
  analyze: { args: '<repo>', does: 'find components, order them leaf-first, flag porting risks' },
  bridge: { args: '<repo> <file>#<export>', does: 'create a unit: port stub, starter scenarios, TASK.md' },
  record: { args: '<unit> | --from-tests [<unit>]', does: 'run the original and write recording.jsonl; with --from-tests, generate scenarios from the project\'s own component tests' },
  diff: { args: '<unit>', does: 'replay the recording against the port' },
  fuzz: { args: '<unit>', does: 'random steps and perturbed props through both sides' },
  confidence: { args: '<unit>', does: 'mutate the port; report how many mutants the scenarios kill' },
  gate: { args: '<unit>', does: 'decide whether the port is done' },
  report: { args: '<unit>', does: 'write report/REPORT.md' },
  map: { args: '<repo>', does: 'every unit and its last result' },
  next: { args: '<unit>', does: 'the one next command to run' },
  selftest: { args: '', does: 'prove the checker catches planted wrong ports' },
  mcp: { args: '', does: 'stdio MCP server exposing these operations' },
  enable: { args: '<unit>', does: 'switch the app to the gated port (Vite plugin; writes octane-port/enabled.json only)' },
  disable: { args: '<unit>', does: 'switch back' },
  watch: { args: '<unit>', does: 'rerun diff (then gate) whenever the port or its inputs change' },
  bench: { args: '<unit>', does: 'bundle sizes and jsdom mount/update timings, original vs port' },
  ssr: { args: '<unit>', does: 'compare server HTML (original vs port) and check the port hydrates cleanly (opt-in; react, vue, svelte, solid)' },
};

/** What each flag means. A flag missing here still appears in its command's help (without text). */
export const FLAG_HELP: Record<string, string> = {
  json: 'print the result as JSON',
  help: 'print this help',
  project: 'the project (repo) directory; default: the nearest folder above the current one with octane-port/',
  source: 'the original\'s framework (react, vue, svelte, solid, angular, preact, custom, ...); with selftest, the one adapter to check',
  include: 'glob of files to include',
  exclude: 'glob of files to exclude',
  name: 'unit name (default: from the export name)',
  port: 'path of the port file to write (default: beside the original, .tsrx)',
  force: 'rewrite an existing unit\'s starter files',
  'reset-scenarios': 'with --force: overwrite an existing scenarios.jsonl (without it, the starter scenarios go to scenarios.suggested.jsonl)',
  codemod: 'React only: first pass from @octanejs/codemod instead of the plain stub',
  'allow-nondeterministic': 'record scenarios that differ between two runs of the original',
  'from-tests': 'generate scenarios from the project\'s own vitest/jest component tests',
  all: 'every unit (with --from-tests)',
  accept: 'append the verified generated scenarios to scenarios.jsonl (with --from-tests)',
  'dry-run': 'report what would be generated; write nothing (with --from-tests)',
  'no-compositions': 'refuse tests that render wrapper components instead of generating compositions',
  compositions: 'generate compositions for wrapper tests (default on)',
  runner: 'test runner for --from-tests: vitest or jest',
  only: 'with --from-tests: glob of test files; with confidence: mutation operators to run',
  approx: 'allow or refuse conversions that need an approximation (--from-tests)',
  'allow-compat': 'let the port load octane/react (ReactCompat)',
  seed: 'random seed (a run with the same seed repeats)',
  fresh: 'number of fresh random cases',
  perturbed: 'number of perturbed-props cases',
  keep: 'keep the generated work files (fuzz: the cases; selftest: the scratch repo)',
  max: 'maximum number of mutants',
  jobs: 'parallel jobs',
  timeout: 'milliseconds per scenario (mutant runs)',
  fuzz: 'also run the fuzz cases against each mutant',
  skip: 'mutation operators to skip',
  'accept-known-diffs': 'sha256 (8+ hex characters) of the reviewed known-diffs files, as printed by gate or ssr',
  'no-fuzz': 'skip the held-out fuzz check (gate cannot pass without it)',
  ssr: 'also run the SSR and hydration checks',
  'no-original': 'do not server-render the original',
  'min-confidence': 'require this mutation score (percent, 0 to 100)',
  html: 'also write report/report.html (re-runs the port)',
  verify: 'rerun the gate instead of trusting status/audit files',
  thorough: 'full held-out budget',
  'runtime-flag': 'also gate the port at run time with a flag',
  cascade: 'also disable units that depend on this one',
  gate: 'run the gate after each passing diff',
  debounce: 'milliseconds to wait for changes to settle',
  iterations: 'measured iterations',
  warmup: 'warm-up iterations',
};

/** Usage text of one command, built from COMMAND_FLAGS and VALUE_FLAGS (the tables the parser uses). */
export function commandHelp(command: string): string {
  const u = COMMAND_USAGE[command];
  const row = (flag: string) => {
    const left = `--${flag}${VALUE_FLAGS.has(flag) ? ' <value>' : ''}`;
    return `  ${left.padEnd(32)}${FLAG_HELP[flag] ?? ''}`.trimEnd();
  };
  const flags = COMMAND_FLAGS[command] ?? [];
  const lines = [`Usage: octane-anything ${command}${u?.args ? ' ' + u.args : ''} [flags]`, '', u?.does ?? ''];
  lines.push('', flags.length ? 'Flags:' : 'Flags: (none besides the global ones)', ...flags.map(row), '', 'Global flags:', ...GLOBAL_FLAGS.map(row));
  return lines.join('\n') + '\n';
}

function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}

export function suggest(word: string, options: string[]): string | null {
  let best: string | null = null;
  let score = Infinity;
  for (const o of options) {
    const d = distance(word, o);
    if (d < score) {
      score = d;
      best = o;
    }
  }
  return best !== null && score <= Math.max(2, Math.floor(word.length / 3)) ? best : null;
}

/** Unknown flags for a command, with a suggestion each. */
export function checkFlags(command: string, flags: Record<string, unknown>): string[] {
  const allowed = [...GLOBAL_FLAGS, ...(COMMAND_FLAGS[command] ?? [])];
  return Object.keys(flags)
    .filter((f) => !allowed.includes(f))
    .map((f) => {
      const s = suggest(f, allowed);
      return `unknown flag --${f} for "${command}"${s ? ` (did you mean --${s}?)` : ''}`;
    });
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else {
        const name = a.slice(2);
        if (VALUE_FLAGS.has(name) && i + 1 < argv.length) flags[name] = argv[++i]!;
        else flags[name] = true;
      }
    } else positional.push(a);
  }
  return { positional, flags };
}

const HELP = `octane-anything ${VERSION}
Check an Octane port against the component it replaces.

Usage: octane-anything <command> [args] [--json]

  doctor [repo]                 check Node and the target project's packages
  analyze <repo>                find components, order them leaf-first, flag porting risks
  bridge <repo> <file>#<export> create a unit: port stub, starter scenarios, TASK.md
  record <unit>                 run the original, write recording.jsonl
  record --from-tests [<unit>] [--runner vitest|jest] [--only <glob>] [--accept] [--dry-run]  generate scenarios from the project's own component tests
  diff <unit>                   replay the recording against the port
  fuzz <unit>                   random steps and perturbed props through both sides
  gate <unit> [--min-confidence <pct>]  decide whether the port is done (optionally require a mutation score)
  confidence <unit> [--max N] [--seed N] [--jobs N] [--timeout MS] [--fuzz] [--only ops] [--skip ops]
                                mutate the port; report how many mutants the scenarios kill
  report <unit> [--html] [--verify]  write report/REPORT.md (--html: report/report.html, re-runs the port;
                                --verify: re-run the gate instead of trusting status/audit files)
  map <repo>                    every unit and its last result
  next <unit>                   the one next command to run
  selftest [--thorough]         prove the checker catches planted wrong ports (--thorough: full held-out budget)
  mcp                           stdio MCP server exposing these operations
  enable <unit> [--runtime-flag]  switch the app to the gated port (Vite plugin; writes octane-port/enabled.json only)
  disable <unit> [--cascade]    switch back
  watch <unit> [--gate]         re-run diff (then gate) whenever the port or its inputs change
  bench <unit>                  bundle sizes and jsdom mount/update timings, original vs port
  ssr <unit> [--no-original]    compare server HTML (original vs port) and check the port hydrates cleanly (opt-in; react, vue, svelte, solid)

octane-anything <command> --help (or help <command>) lists every flag of one command.

<unit> is a unit directory (octane-port/<name>) or a unit name, looked up in
<repo>/octane-port where <repo> is --project <repo> or the nearest folder above
the current directory that has an octane-port/ folder.
`;

export async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const [name, ...rest] = args.positional;
  const json = args.flags.json === true;
  const helpFor = name === 'help' ? rest[0] : name;
  if (helpFor && helpFor in COMMAND_FLAGS && (name === 'help' || args.flags.help)) {
    process.stdout.write(commandHelp(helpFor));
    return 0;
  }
  if (!name || name === 'help' || args.flags.help) {
    process.stdout.write(HELP);
    return name ? 0 : args.flags.help ? 0 : 1;
  }
  if (name === 'version' || args.flags.version) {
    process.stdout.write(VERSION + '\n');
    return 0;
  }
  const cmd = commands[name];
  const fail = (msg: string) => {
    if (json) process.stdout.write(JSON.stringify({ ok: false, error: msg }, null, 2) + '\n');
    else process.stderr.write(`error: ${msg}\n`);
    return 2;
  };
  if (!cmd) {
    const s = suggest(name, Object.keys(commands));
    if (json) return fail(`unknown command "${name}"${s ? ` (did you mean "${s}"?)` : ''}`);
    process.stderr.write(`unknown command "${name}"${s ? ` (did you mean "${s}"?)` : ''}\n\n${HELP}`);
    return 2;
  }
  const bad = checkFlags(name, args.flags);
  if (bad.length) return fail(bad.join('; '));
  if (typeof args.flags.project === 'string') setProject(args.flags.project);
  else if (args.flags.project === true) return fail('--project needs a directory');
  let result: CommandResult;
  try {
    result = await cmd({ positional: rest, flags: args.flags });
  } catch (e) {
    const msg = (e as Error).message;
    if (json) process.stdout.write(JSON.stringify({ ok: false, error: msg }, null, 2) + '\n');
    else process.stderr.write(`error: ${msg}\n`);
    if (!(e instanceof UsageError) && process.env.OCTANE_ANYTHING_DEBUG) process.stderr.write(String((e as Error).stack) + '\n');
    return e instanceof UsageError ? 2 : 1;
  }
  if (json) process.stdout.write(JSON.stringify({ ok: result.ok, ...result.data }, null, 2) + '\n');
  else if (result.text) process.stdout.write(result.text.endsWith('\n') ? result.text : result.text + '\n');
  return result.ok ? 0 : 1;
}

// Through npm's bin symlink argv[1] is node_modules/.bin/octane-anything: compare real paths.
const isMain = !!process.argv[1] && (() => {
  try {
    return fs.realpathSync(process.argv[1]!) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      process.stderr.write(String(e?.stack ?? e) + '\n');
      process.exitCode = 1;
    },
  );
}
