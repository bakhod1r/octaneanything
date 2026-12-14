// @octanejs/codemod as a first pass for `bridge --codemod`. The codemod is loaded
// from the user's project (never bundled with this tool) and always called with
// write: false, before bridge writes anything: it refuses when X.tsrx exists, and
// it must never touch the project. When a port already exists it runs on a
// scratch copy outside the project instead.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

/** Prefix of the marker a codemod-generated port carries until a person reviews it. */
export const CODEMOD_MARKER = 'octane-anything:codemod';
const CODEMOD_MARKER_RE = /octane-anything:codemod (\S+) unreviewed/;

/** The full marker line text for a codemod version. */
export function codemodMarker(version: string): string {
  return `${CODEMOD_MARKER} ${version} unreviewed`;
}

/** The codemod version when the text still carries the unreviewed marker, else null. */
export function codemodMarkerIn(text: string): string | null {
  return CODEMOD_MARKER_RE.exec(text)?.[1] ?? null;
}

/** True when the port file exists and still carries the unreviewed codemod marker. */
export function isUnreviewedCodemod(file: string): boolean {
  try {
    return codemodMarkerIn(fs.readFileSync(file, 'utf8')) !== null;
  } catch {
    return false;
  }
}

export interface CodemodNote {
  rule: string;
  severity: string;
  line: number;
  message: string;
}

export interface CodemodRun {
  /** The .tsrx text (without our marker header), or null when the codemod gave none. */
  code: string | null;
  version: string;
  /** Why there is no code: refused, threw, not React, nothing changed. */
  failure: string | null;
  notes: CodemodNote[];
  rules: Record<string, number>;
  diagnostics: CodemodNote[];
  dependencies: { name: string; range: string }[];
  /** React packages the codemod keeps on React (rendered in ReactCompat islands). */
  retained: { name: string; islands: number; blocked: number }[];
  packages: { from: string; to: string }[];
  warnings: string[];
  /** 'in-place' (write: false on the project) or 'scratch' (a copy outside the project). */
  route: 'in-place' | 'scratch';
}

interface RawFile {
  file: string;
  output: string;
  changed: boolean;
  rules?: Record<string, number>;
  notes?: CodemodNote[];
  diagnostics?: { code: string; severity: string; message: string; line: number }[];
  code: string;
}
interface RawResult {
  files: RawFile[];
  dependencies?: { name: string; range: string }[];
  missing?: { name: string; islands: number; blocked: number }[];
  packages?: { from: string; to: string }[];
}
type RunCodemod = (paths: string[], options: { write: false; root: string }) => Promise<RawResult>;

export interface LoadedCodemod {
  run: RunCodemod;
  version: string;
  /** The octane version the codemod depends on (it pins one exactly). */
  pinnedOctane: string | null;
  dir: string;
}

/** Nearest package.json at or above dir (the project root bridge works in). */
function readJson(f: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Package dir of an installed package as seen from root (walks node_modules upward). */
export function installedPackageDir(root: string, name: string): string | null {
  let dir = path.resolve(root);
  for (;;) {
    const d = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(d, 'package.json'))) return d;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

export function installedVersion(root: string, name: string): string | null {
  const d = installedPackageDir(root, name);
  const v = d ? readJson(path.join(d, 'package.json'))?.version : null;
  return typeof v === 'string' ? v : null;
}

/** @octanejs/codemod resolved from the project, or null when it is not installed. */
export async function loadCodemod(root: string): Promise<LoadedCodemod | null> {
  const dir = installedPackageDir(root, '@octanejs/codemod');
  if (!dir) return null;
  const pkg = readJson(path.join(dir, 'package.json')) ?? {};
  let entry: string;
  try {
    entry = createRequire(path.join(root, 'package.json')).resolve('@octanejs/codemod');
  } catch {
    // ESM-only "exports" with no require condition: resolve by hand.
    const exp = pkg.exports as Record<string, Record<string, string> | string> | undefined;
    const dot = exp?.['.'];
    const rel = typeof dot === 'string' ? dot : (dot?.import ?? dot?.default ?? (pkg.main as string | undefined) ?? 'dist/index.js');
    entry = path.join(dir, rel);
  }
  const mod = (await import(pathToFileURL(entry).href)) as { runCodemod?: RunCodemod };
  if (typeof mod.runCodemod !== 'function') throw new Error(`@octanejs/codemod at ${dir} has no runCodemod export`);
  const deps = (pkg.dependencies ?? {}) as Record<string, string>;
  return { run: mod.runCodemod, version: String(pkg.version ?? 'unknown'), pinnedOctane: deps.octane ?? null, dir };
}

/** Same major.minor.patch, ignoring a range prefix like ^ or ~. */
function sameVersion(range: string, version: string): boolean {
  return range.replace(/^[\^~=v\s]+/, '') === version;
}

const REL_IMPORT = /(?:from\s+|import\s*\(\s*|import\s+)(['"])(\.{1,2}\/[^'"]+)\1/g;
const SOURCE_EXTS = ['', '.tsx', '.ts', '.jsx', '.js', '.mjs', '/index.tsx', '/index.ts', '/index.jsx', '/index.js'];

/** Copy a module and the files its relative imports reach (React-first resolution, never .tsrx). */
function copyModuleGraph(root: string, rel: string, to: string, seen = new Set<string>()): void {
  if (seen.has(rel)) return;
  seen.add(rel);
  const from = path.join(root, rel);
  fs.mkdirSync(path.dirname(path.join(to, rel)), { recursive: true });
  fs.copyFileSync(from, path.join(to, rel));
  if (!/\.(tsx|ts|jsx|js|mjs|mts|cts|cjs)$/.test(rel)) return;
  const text = fs.readFileSync(from, 'utf8');
  for (const m of text.matchAll(REL_IMPORT)) {
    const spec = m[2]!;
    for (const ext of SOURCE_EXTS) {
      const r = path.join(path.dirname(rel), spec + ext);
      const abs = path.join(root, r);
      if (!r.startsWith('..') && fs.existsSync(abs) && fs.statSync(abs).isFile() && !r.endsWith('.tsrx')) {
        copyModuleGraph(root, r, to, seen);
        break;
      }
    }
  }
}

/**
 * Run the codemod on one React module without writing to the project.
 * `portExists`: the scratch route (the codemod refuses when X.tsrx exists).
 */
export async function runCodemodOn(root: string, absFile: string, portExists: boolean, loaded?: LoadedCodemod | null): Promise<CodemodRun | { notInstalled: true; installCommand: string }> {
  const cm = loaded === undefined ? await loadCodemod(root) : loaded;
  const projectOctane = installedVersion(root, 'octane');
  if (!cm) {
    const pin = projectOctane ? ` (pick the release whose pinned "octane" dependency is ${projectOctane}, the version this project has)` : '';
    return { notInstalled: true, installCommand: `npm install --save-dev @octanejs/codemod${pin}` };
  }
  const warnings: string[] = [];
  if (cm.pinnedOctane && projectOctane && !sameVersion(cm.pinnedOctane, projectOctane)) {
    warnings.push(`@octanejs/codemod ${cm.version} is built for octane ${cm.pinnedOctane}, but this project has octane ${projectOctane}; its output may use APIs your octane does not have. Install a matching codemod or check the port carefully.`);
  }
  const rel = path.relative(root, absFile);
  let runRoot = root;
  let runFile = absFile;
  let scratch: string | null = null;
  if (portExists) {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-codemod-'));
    for (const f of fs.readdirSync(root)) {
      if (f === 'package.json' || /^tsconfig.*\.json$/.test(f)) fs.copyFileSync(path.join(root, f), path.join(scratch, f));
    }
    const nm = path.join(root, 'node_modules');
    if (fs.existsSync(nm)) fs.symlinkSync(nm, path.join(scratch, 'node_modules'), 'dir');
    copyModuleGraph(root, rel, scratch);
    runRoot = scratch;
    runFile = path.join(scratch, rel);
  }
  const base: CodemodRun = {
    code: null,
    version: cm.version,
    failure: null,
    notes: [],
    rules: {},
    diagnostics: [],
    dependencies: [],
    retained: [],
    packages: [],
    warnings,
    route: scratch ? 'scratch' : 'in-place',
  };
  try {
    let res: RawResult;
    try {
      res = await cm.run([runFile], { write: false, root: runRoot });
    } catch (e) {
      return { ...base, failure: `the codemod threw: ${(e as Error).message.split('\n')[0]}` };
    }
    const f = res.files.find((x) => path.resolve(runRoot, x.file) === runFile) ?? res.files[0];
    base.dependencies = res.dependencies ?? [];
    base.retained = (res.missing ?? []).map((m) => ({ name: m.name, islands: m.islands, blocked: m.blocked }));
    base.packages = res.packages ?? [];
    if (!f) return { ...base, failure: 'the codemod returned no result for this module' };
    base.notes = f.notes ?? [];
    base.rules = f.rules ?? {};
    base.diagnostics = (f.diagnostics ?? []).map((d) => ({ rule: d.code, severity: d.severity, line: d.line, message: d.message }));
    const conflict = base.notes.find((n) => n.rule === 'rename-conflict');
    if (conflict) return { ...base, failure: `the codemod refused: ${conflict.message}` };
    if (!f.changed || !f.code) return { ...base, failure: 'the codemod migrated nothing in this module' };
    return { ...base, code: f.code };
  } finally {
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** The port file text: one marker line, then the codemod output unchanged. */
export function codemodPortText(code: string, version: string, originalRel: string): string {
  return `// ${codemodMarker(version)}: @octanejs/codemod output for ${originalRel}. Review the notes in TASK.md, then delete this line.\n${code}`;
}

/** TASK.md section describing a codemod run. */
export function codemodTaskSection(r: CodemodRun | null, opts: { portRel: string; wrotePort: boolean; candidateRel?: string; installCommand?: string; refusedReason?: string }): string {
  const out: string[] = ['## Codemod first pass', ''];
  if (opts.installCommand) {
    out.push(`@octanejs/codemod is not installed in this project, so the port is a plain stub. To get a first pass: \`${opts.installCommand}\`, then re-run bridge with \`--codemod --force\` (an existing port is never overwritten; the output then goes to the unit directory as codemod.tsrx).`, '');
    return out.join('\n') + '\n';
  }
  if (!r) return '';
  if (r.code === null) {
    out.push(`@octanejs/codemod ${r.version} gave no port: ${r.failure}. The port is a plain stub.`, '');
  } else if (opts.wrotePort) {
    out.push(`\`${opts.portRel}\` is unedited @octanejs/codemod ${r.version} output. Its first line carries \`${codemodMarker(r.version)}\`; enable refuses the unit while that line is there, and gate reports "codemod output, unreviewed". Review everything below, then delete the line.`, '');
  } else if (opts.candidateRel) {
    out.push(`A port already existed, so it was left untouched. The codemod ran on a scratch copy outside the project; its output is in \`${opts.candidateRel}\` for comparison.`, '');
  }
  for (const w of r.warnings) out.push(`- WARNING: ${w}`);
  if (r.warnings.length) out.push('');
  const notes = [...r.notes, ...r.diagnostics.map((d) => ({ ...d, rule: `compiler ${d.rule}` }))];
  out.push(`### Codemod notes (${notes.length})`, '');
  if (notes.length) for (const n of notes) out.push(`- ${n.severity} \`${n.rule}\` line ${n.line}: ${n.message}`);
  else out.push('- none. That does not mean the port is right: see the two unflagged failure classes below.');
  const errs = notes.filter((n) => n.severity === 'error').length;
  if (errs) out.push('', `${errs} note(s) have error severity. The output was still written so you can see it; fix each one.`);
  const fired = Object.entries(r.rules).filter(([, n]) => n > 0);
  out.push('', '### Rules that fired', '', fired.length ? fired.map(([k, n]) => `- \`${k}\` x${n}`).join('\n') : '- none');
  out.push('', '### Dependencies to install', '');
  out.push(r.dependencies.length ? `bridge called the codemod with write: false, so nothing was installed: \`npm install ${r.dependencies.map((d) => `${d.name}@${d.range}`).join(' ')}\`` : '- none');
  if (r.packages.length) out.push('', 'React packages replaced by Octane bindings: ' + r.packages.map((p) => `${p.from} -> ${p.to}`).join(', '));
  out.push('', '### React packages kept on React', '');
  if (r.retained.length) {
    for (const m of r.retained) out.push(`- ${m.name}: ${m.islands} element(s) in a \`ReactCompat\` island, ${m.blocked} use(s) need review`);
    out.push('', 'A `ReactCompat` island makes the port import React again: gate fails such a port unless you pass `--allow-compat`, and then it is not a full port.');
  } else out.push('- none');
  out.push(
    '',
    '### Failure classes the codemod does not flag',
    '',
    "- Text inputs: React's `onChange` becomes Octane `onInput`, which also fires where React's `onChange` would not (for example clearing an input that is already empty fires `onInput` with \"\"; React fires nothing). Add a scenario for it.",
    '- Inline handlers: Octane pre-binds inline handlers at render; a handler that reads a value which changes without a re-render sees the old value (see README, "known divergences"). Add a scenario that changes state and then fires the handler.',
    '- Effect timing (seen in practice): a `useEffect` without dependencies may not have run before the next interaction in Octane.',
    '',
  );
  return out.join('\n') + '\n';
}
