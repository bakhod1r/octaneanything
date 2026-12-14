// The MCP tool table: one entry per command, declared as data.
import fs from 'node:fs';
import path from 'node:path';
import type { CommandInput } from '../commands/index.js';
import { isPlainUnitName } from '../unit.js';

/**
 * Thrown for bad tool arguments. The server answers with an isError tool result under
 * protocol 2025-11-25 and 2026-07-28 (input validation errors are tool execution errors
 * there), and with JSON-RPC -32602 under the older handshake versions.
 */
export class InvalidParams extends Error {}

export type JsonSchema = Record<string, unknown>;

export interface ToolSpec {
  name: string;
  command: string;
  description: string;
  inputSchema: JsonSchema;
  readOnly: boolean;
  /** Tool may undo or overwrite earlier work (annotation destructiveHint). Default false. */
  destructive?: boolean;
  toArgs(input: Record<string, unknown>): CommandInput;
}

const PORT_DIR = 'octane-port';

const unitProps = {
  unit: { type: 'string', description: 'Absolute path to the unit directory (the folder holding unit.json, usually <repo>/octane-port/<name>).' },
  repo: { type: 'string', description: 'Absolute path to the project root. Use together with "name" instead of "unit".' },
  name: { type: 'string', description: 'Unit name under <repo>/octane-port. Use together with "repo".' },
};
const unitNote = ' Identify the unit with an absolute "unit" path, or with "repo" (absolute) plus "name".';
const repoProp = { repo: { type: 'string', description: 'Absolute path to the project root.' } };
const count = (d: string) => ({ type: 'integer', minimum: 0, description: d });

function str(input: Record<string, unknown>, key: string): string | undefined {
  const v = input[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' || v === '') throw new InvalidParams(`"${key}" must be a non-empty string`);
  return v;
}

function absolute(p: string, key: string): string {
  if (!path.isAbsolute(p)) {
    throw new InvalidParams(`"${key}" must be an absolute path (got "${p}"); the MCP server's working directory is not your project`);
  }
  return path.normalize(p);
}

export function resolveRepo(input: Record<string, unknown>, required: boolean): string | undefined {
  const r = str(input, 'repo');
  if (r === undefined) {
    if (required) throw new InvalidParams('"repo" is required: an absolute path to the project root');
    return undefined;
  }
  return absolute(r, 'repo');
}

/** Resolve to an absolute unit directory that contains unit.json. */
export function resolveUnit(input: Record<string, unknown>): string {
  const unit = str(input, 'unit');
  const name = str(input, 'name');
  let dir: string;
  if (unit !== undefined) {
    dir = absolute(unit, 'unit');
  } else {
    const repo = str(input, 'repo');
    if (repo === undefined || name === undefined) {
      throw new InvalidParams('give "unit" (absolute unit directory) or both "repo" (absolute project root) and "name"');
    }
    if (!isPlainUnitName(name)) throw new InvalidParams(`"name" must be a plain unit name (got ${JSON.stringify(name)})`);
    dir = path.join(absolute(repo, 'repo'), PORT_DIR, name);
  }
  if (!fs.existsSync(path.join(dir, 'unit.json'))) throw new InvalidParams(`no unit at ${dir} (no unit.json there)`);
  return dir;
}

function num(input: Record<string, unknown>, key: string, flags: Record<string, string | boolean>): void {
  const v = input[key];
  if (v === undefined || v === null) return;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new InvalidParams(`"${key}" must be a non-negative integer`);
  flags[key] = String(v);
}

function bool(input: Record<string, unknown>, key: string, flags: Record<string, string | boolean>, flag = key): void {
  const v = input[key];
  if (v === undefined || v === null) return;
  if (typeof v !== 'boolean') throw new InvalidParams(`"${key}" must be a boolean`);
  if (v) flags[flag] = true;
}

const unitSchema = (extra: Record<string, unknown> = {}): JsonSchema => ({
  type: 'object',
  properties: { ...unitProps, ...extra },
  additionalProperties: false,
});

export const TOOLS: ToolSpec[] = [
  {
    name: 'doctor',
    command: 'doctor',
    readOnly: true,
    description:
      'Check the environment before porting: Node version, packages the detected sources need, duplicate octane copies. Each problem comes with a fix command. Call first in a new project or when other tools fail with environment errors. ok=true means nothing blocks the work.',
    inputSchema: { type: 'object', properties: { ...repoProp }, additionalProperties: false },
    toArgs(input) {
      const repo = resolveRepo(input, false);
      return { positional: repo ? [repo] : [], flags: {} };
    },
  },
  {
    name: 'analyze',
    command: 'analyze',
    readOnly: true,
    description:
      'List the components in a project, their import graph, a leaf-first porting order, and source-specific porting risks. Does not change any file. Call to pick what to port next.',
    inputSchema: { type: 'object', properties: { ...repoProp }, required: ['repo'], additionalProperties: false },
    toArgs(input) {
      return { positional: [resolveRepo(input, true)!], flags: {} };
    },
  },
  {
    name: 'bridge',
    command: 'bridge',
    readOnly: false,
    description:
      'Create a unit for one component: octane-port/<name>/ with unit.json, a port stub, starter scenarios and TASK.md. Writes files. Call once per component before record. Then edit scenarios.jsonl and the port, and run record.',
    inputSchema: {
      type: 'object',
      properties: {
        ...repoProp,
        target: { type: 'string', description: 'Component to port as <file>#<export>, file relative to repo, e.g. "src/Counter.tsx#Counter".' },
        name: { type: 'string', description: 'Optional unit name (defaults from the export).' },
        source: { type: 'string', description: 'Optional source kind override (as accepted by the CLI --source flag).' },
        codemod: { type: 'boolean', description: 'React only: first pass from @octanejs/codemod installed in the project; never overwrites an existing port.' },
      },
      required: ['repo', 'target'],
      additionalProperties: false,
    },
    toArgs(input) {
      const repo = resolveRepo(input, true)!;
      const target = str(input, 'target');
      if (!target || !target.includes('#')) throw new InvalidParams('"target" must look like <file>#<export>');
      const flags: Record<string, string | boolean> = {};
      const name = str(input, 'name');
      const source = str(input, 'source');
      if (name) flags.name = name;
      if (source) flags.source = source;
      bool(input, 'codemod', flags);
      return { positional: [repo, target], flags };
    },
  },
  {
    name: 'record',
    command: 'record',
    readOnly: false,
    description:
      'Run every scenario against the ORIGINAL component and write recording.jsonl, the reference the port is judged against. Writes files. Call after bridge and whenever scenarios.jsonl or the original changes. ok=false means some scenario failed or behaved nondeterministically; read the text.' + unitNote,
    inputSchema: unitSchema({ allowNondeterministic: { type: 'boolean', description: 'Keep scenarios whose original output differs between two runs.' } }),
    toArgs(input) {
      const flags: Record<string, string | boolean> = {};
      bool(input, 'allowNondeterministic', flags, 'allow-nondeterministic');
      return { positional: [resolveUnit(input)], flags };
    },
  },
  {
    name: 'record_from_tests',
    command: 'record',
    readOnly: false,
    description:
      'Generate scenarios from the project\'s own component tests (vitest or jest), verify each against the original and write scenarios.from-tests.jsonl plus a report. accept=true appends verified scenarios to scenarios.jsonl. Writes files unless dryRun=true.',
    inputSchema: {
      type: 'object',
      properties: {
        ...repoProp,
        unit: { type: 'string', description: 'Optional absolute unit directory or unit name; omit to cover every unit.' },
        runner: { type: 'string', enum: ['vitest', 'jest'] },
        only: { type: 'string', description: 'Glob limiting test files.' },
        approx: { type: 'string', enum: ['allow', 'refuse'] },
        noCompositions: { type: 'boolean' },
        accept: { type: 'boolean' },
        dryRun: { type: 'boolean' },
      },
      required: ['repo'],
      additionalProperties: false,
    },
    toArgs(input) {
      const flags: Record<string, string | boolean> = { 'from-tests': true };
      const repo = resolveRepo(input, true);
      if (repo) flags.project = repo;
      for (const [k, f] of [['runner', 'runner'], ['only', 'only'], ['approx', 'approx']] as const) {
        const v = str(input, k);
        if (v !== undefined) flags[f] = v;
      }
      bool(input, 'noCompositions', flags, 'no-compositions');
      bool(input, 'accept', flags, 'accept');
      bool(input, 'dryRun', flags, 'dry-run');
      const unit = str(input, 'unit');
      return { positional: unit ? [unit] : [], flags };
    },
  },
  {
    name: 'diff',
    command: 'diff',
    readOnly: true,
    description:
      'Replay the recorded scenarios against the PORT and compare with the original. Does not change the port. Call after every edit to the port. ok=true means every scenario matched; ok=false lists the first differences (a failed check, not a tool error).' + unitNote,
    inputSchema: unitSchema(),
    toArgs(input) {
      return { positional: [resolveUnit(input)], flags: {} };
    },
  },
  {
    name: 'fuzz',
    command: 'fuzz',
    readOnly: false,
    description:
      'Drive both original and port with random steps and perturbed props to find differences the scenarios miss. Read-only unless keep=true, which appends failing cases to scenarios.jsonl. ok=true means no case differed. Pass a seed to reproduce a run.' + unitNote,
    inputSchema: unitSchema({
      seed: count('Random seed; same seed, same cases.'),
      fresh: count('Number of fresh random cases (default 50).'),
      perturbed: count('Number of perturbed cases from existing scenarios (default 50).'),
      keep: { type: 'boolean', description: 'Append failing cases to scenarios.jsonl (writes a file; re-record afterwards).' },
    }),
    toArgs(input) {
      const flags: Record<string, string | boolean> = {};
      for (const k of ['seed', 'fresh', 'perturbed']) num(input, k, flags);
      bool(input, 'keep', flags);
      return { positional: [resolveUnit(input)], flags };
    },
  },
  {
    name: 'confidence',
    command: 'confidence',
    readOnly: false,
    description:
      'Mutation-test the port: apply small bugs (mutants) to the port and replay the recorded scenarios; report the share killed and the survivors with suggestions for scenarios that would catch them. Writes report/confidence.* in the unit folder. ok=true when at least one valid mutant ran (a low score is data, not a failure). Pass a seed to reproduce.' + unitNote,
    inputSchema: unitSchema({
      max: count('Maximum number of mutants to run.'),
      seed: count('Seed for choosing mutants.'),
      jobs: count('Parallel jobs.'),
      timeout: count('Per-scenario timeout in milliseconds (default: the unit timeoutMs).'),
      fuzz: { type: 'boolean', description: 'Also use fuzz cases to kill mutants.' },
      only: { type: 'string', description: 'Comma-separated operator names to use exclusively.' },
      skip: { type: 'string', description: 'Comma-separated operator names to skip.' },
    }),
    toArgs(input) {
      const flags: Record<string, string | boolean> = {};
      for (const k of ['max', 'seed', 'jobs', 'timeout']) num(input, k, flags);
      bool(input, 'fuzz', flags);
      for (const k of ['only', 'skip']) {
        const v = str(input, k);
        if (v !== undefined) flags[k] = v;
      }
      return { positional: [resolveUnit(input)], flags };
    },
  },
  {
    name: 'gate',
    command: 'gate',
    readOnly: false,
    description:
      'Decide whether the port is done: fresh untampered recording, not the bridge stub, confirmed interface map, zero compiler errors, no source-framework imports, all scenarios match, at least 20 fresh (and 20 perturbed when the original declares props) held-out cases match, scenario quality floor. Writes status and audit.jsonl. Call when diff passes. structuredContent.outcome is "pass", "fail" or "not-verified"; ok=true only for "pass". noFuzz=true skips the held-out check, so the outcome can at best be "not-verified".' + unitNote,
    inputSchema: unitSchema({
      fresh: count('Fresh fuzz cases.'),
      perturbed: count('Perturbed fuzz cases.'),
      seed: count('Fuzz seed.'),
      acceptKnownDiffs: { type: 'string', description: 'sha256 (at least 8 hex characters) of known-diffs.jsonl, as a failing gate prints it. Only after a person reviewed the entries.' },
      allowCompat: { type: 'boolean', description: 'Allow the compat layer in the port.' },
      noFuzz: { type: 'boolean', description: 'Skip the held-out fuzz check. The result is then "not-verified", never a pass.' },
      minConfidence: { type: 'number', description: 'Also require this mutation score (percent, 0 to 100). If no mutant could run the outcome is "not-verified".' },
    }),
    toArgs(input) {
      const flags: Record<string, string | boolean> = {};
      for (const k of ['fresh', 'perturbed', 'seed']) num(input, k, flags);
      const akd = str(input, 'acceptKnownDiffs');
      if (akd !== undefined) {
        if (!/^[0-9a-f]{8,64}$/.test(akd)) throw new InvalidParams('"acceptKnownDiffs" must be the sha256 (at least 8 hex characters) of known-diffs.jsonl');
        flags['accept-known-diffs'] = akd;
      }
      bool(input, 'allowCompat', flags, 'allow-compat');
      bool(input, 'noFuzz', flags, 'no-fuzz');
      const mc = input.minConfidence;
      if (mc !== undefined && mc !== null) {
        if (typeof mc !== 'number' || !Number.isFinite(mc) || mc < 0 || mc > 100) throw new InvalidParams('"minConfidence" must be a number from 0 to 100');
        flags['min-confidence'] = String(mc);
      }
      return { positional: [resolveUnit(input)], flags };
    },
  },
  {
    name: 'report',
    command: 'report',
    readOnly: false,
    description:
      'Write report/REPORT.md for a unit from measured results only. Writes files. Call after gate to hand off the result. html=true writes report/report.html instead: a self-contained page with the gate verdict, every check, and per scenario step the original\'s and the port\'s DOM side by side; it re-runs the port to show current port output.' + unitNote,
    inputSchema: unitSchema({ html: { type: 'boolean', description: 'Write the self-contained HTML report (report/report.html). Re-runs the port.' } }),
    toArgs(input) {
      const flags: Record<string, string | boolean> = {};
      bool(input, 'html', flags);
      return { positional: [resolveUnit(input)], flags };
    },
  },
  {
    name: 'map',
    command: 'map',
    readOnly: true,
    description: 'List every unit in a project with its port, scenario count, and last diff and gate result. Call to see overall progress.',
    inputSchema: { type: 'object', properties: { ...repoProp }, required: ['repo'], additionalProperties: false },
    toArgs(input) {
      return { positional: [resolveRepo(input, true)!], flags: {} };
    },
  },
  {
    name: 'next',
    command: 'next',
    readOnly: true,
    description: 'Say the one next command to run for a unit, and why. Call when unsure what to do next.' + unitNote,
    inputSchema: unitSchema(),
    toArgs(input) {
      return { positional: [resolveUnit(input)], flags: {} };
    },
  },
  {
    name: 'selftest',
    command: 'selftest',
    readOnly: false,
    description:
      'Prove the checker catches planted wrong ports: builds deliberately broken ports and checks each is rejected. Slow; uses temporary files (kept if keep=true). ok=true means the checker is trustworthy here.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Absolute path to a project to self-test against (optional).' },
        source: { type: 'string', description: 'Only test this source kind.' },
        keep: { type: 'boolean', description: 'Keep the temporary files.' },
      },
      additionalProperties: false,
    },
    toArgs(input) {
      const flags: Record<string, string | boolean> = {};
      const project = str(input, 'project');
      if (project) flags.project = absolute(project, 'project');
      const source = str(input, 'source');
      if (source) flags.source = source;
      bool(input, 'keep', flags);
      return { positional: [], flags };
    },
  },
  {
    name: 'enable',
    command: 'enable',
    readOnly: false,
    description:
      'Switch the callers of the original component to the port. Writes only octane-port/enabled.json plus an audit line, never source files; takes effect through the octane-anything/vite plugin, which must be in the project\'s Vite config. Refuses unless the unit has a current passing gate: a refusal is ok=false with structuredContent.refusals[{code, message}]. Undo with disable.' + unitNote,
    inputSchema: unitSchema({ runtimeFlag: { type: 'boolean', description: 'Enable behind a runtime flag (CLI --runtime-flag).' } }),
    toArgs(input) {
      const flags: Record<string, string | boolean> = {};
      bool(input, 'runtimeFlag', flags, 'runtime-flag');
      return { positional: [resolveUnit(input)], flags };
    },
  },
  {
    name: 'disable',
    command: 'disable',
    readOnly: false,
    description:
      'Switch the callers back from the port to the original component (undoes enable). Writes only octane-port/enabled.json plus an audit line, never source files; relies on the octane-anything/vite plugin in the project\'s Vite config. A refusal is ok=false with structuredContent.refusals[{code, message}].' + unitNote,
    inputSchema: unitSchema({ cascade: { type: 'boolean', description: 'Also disable units that depend on this one (CLI --cascade).' } }),
    toArgs(input) {
      const flags: Record<string, string | boolean> = {};
      bool(input, 'cascade', flags);
      return { positional: [resolveUnit(input)], flags };
    },
  },
  {
    name: 'bench',
    command: 'bench',
    readOnly: false,
    description:
      'Measure original vs port under jsdom: bundle sizes (minified and gzip, framework runtime excluded and included) and mount / per-step update times over the recorded scenarios (median and spread). Writes report/bench.json. jsdom timings are not browser performance; no faster/slower verdict is given when the spreads overlap.' + unitNote,
    inputSchema: unitSchema({
      iterations: count('Measured iterations per side (default 10).'),
      warmup: count('Warm-up iterations discarded per side (default 3).'),
    }),
    toArgs(input) {
      const flags: Record<string, string | boolean> = {};
      for (const k of ['iterations', 'warmup']) num(input, k, flags);
      return { positional: [resolveUnit(input)], flags };
    },
  },
  {
    name: 'ssr',
    command: 'ssr',
    readOnly: false,
    description:
      'Compare the server HTML of the original and the port, then hydrate the port\'s HTML under jsdom and check it hydrates with no mismatch, reuses the server nodes and behaves as on a client mount. Opt-in; react, vue, svelte 5, solid 1.x; other sources report not verified.' + unitNote,
    inputSchema: unitSchema({
      noOriginal: { type: 'boolean', description: 'Do not server-render the original (skip the HTML comparison).' },
      acceptKnownDiffs: { type: 'string', description: 'sha256 prefix of ssr-known-diffs.jsonl, as printed.' },
    }),
    toArgs(input) {
      const flags: Record<string, string | boolean> = {};
      bool(input, 'noOriginal', flags, 'no-original');
      const a = str(input, 'acceptKnownDiffs');
      if (a !== undefined) flags['accept-known-diffs'] = a;
      return { positional: [resolveUnit(input)], flags };
    },
  },
];

/** Reject properties a schema does not declare (schemas set additionalProperties: false). */
export function checkKnownKeys(tool: ToolSpec, input: Record<string, unknown>): void {
  const props = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(input)) if (!(k in props)) throw new InvalidParams(`unknown argument "${k}" for tool ${tool.name}`);
  for (const k of (tool.inputSchema.required as string[] | undefined) ?? []) {
    if (input[k] === undefined) throw new InvalidParams(`missing required argument "${k}"`);
  }
}
