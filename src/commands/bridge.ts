// bridge: create a unit for one component. Writes unit.json, a port stub beside
// the original (only if no port exists), starter scenarios found by mounting the
// original once, and TASK.md for whoever ports it.
import fs from 'node:fs';
import { safeMkdir, safeWrite } from '../fsafe.js';
import path from 'node:path';
import type { Probe, Scenario, SourceKind, Step, UnitConfig } from '../types.js';
import { detectSource, supportedSources } from '../adapters/index.js';
import { runSide } from '../runner/run.js';
import { assertUnitName, locateUnit, PORT_DIR, UsageError } from '../unit.js';
import { scenariosToJsonl } from '../scenario.js';
import { STUB_MARKER } from './map.js';
import { declaredProps, sampleValue } from '../props.js';
import { findProjectRoot } from '../project.js';
import { sourceUsesTimers } from '../timers.js';
import { codemodMarker, codemodPortText, codemodTaskSection, runCodemodOn, type CodemodRun } from '../codemod.js';
import type { Command } from './index.js';

export interface BridgeOptions {
  name?: string;
  source?: SourceKind;
  port?: string;
  force?: boolean;
  /** With force: replace an existing scenarios.jsonl. Without: the fresh starters go to scenarios.suggested.jsonl. */
  resetScenarios?: boolean;
  /** React only: first pass from @octanejs/codemod (installed in the project) instead of the plain stub. */
  codemod?: boolean;
}

export function unitNameFor(file: string, exportName: string): string {
  const base = exportName === 'default' ? path.basename(file).replace(/\..*$/, '') : exportName;
  return base
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase() || 'unit';
}

export function portFileFor(file: string): string {
  const dir = path.dirname(file);
  const base = path.basename(file).replace(/\.(component\.ts|svelte|vue|tsx|jsx|ts|js|mjs)$/, '');
  return path.join(dir, base.charAt(0).toUpperCase() + base.slice(1).replace(/[-.](\w)/g, (_, c: string) => c.toUpperCase()) + '.tsrx');
}

/** Callback-like prop names the original reads (onSave, onChange, ...), for spies. */
export function callbackNames(source: string, kind: SourceKind): string[] {
  const names = new Set<string>();
  if (kind === 'vue') {
    // defineEmits<{ save: [value: string] }>(), defineEmits<{ (e: 'save', v: string): void }>(), defineEmits(['save'])
    const start = source.indexOf('defineEmits');
    if (start >= 0) {
      const chunk = /defineEmits[\s\S]*?(>\s*\(\s*\)|\]\s*\))/.exec(source.slice(start))?.[0] ?? '';
      const found = [
        ...[...chunk.matchAll(/['"]?([A-Za-z][\w:-]*)['"]?\s*:\s*\[/g)].map((m) => m[1]!),
        ...[...chunk.matchAll(/\(\s*\w+\s*:\s*['"]([\w:-]+)['"]/g)].map((m) => m[1]!),
        ...[...(/\(\s*\[([^\]]*)\]/.exec(chunk)?.[1] ?? '').matchAll(/['"]([\w:-]+)['"]/g)].map((m) => m[1]!),
      ];
      for (const n of found) names.add('on' + cap(n));
    }
    return [...names];
  }
  if (kind === 'angular') {
    for (const x of source.matchAll(/(\w+)\s*=\s*output\s*(?:<[^>]*>)?\(\s*(?:\{\s*alias\s*:\s*['"](\w+)['"])?/g)) names.add('on' + cap(x[2] ?? x[1]!));
    for (const x of source.matchAll(/@Output\(\s*(?:['"](\w+)['"])?\s*\)\s*(\w+)/g)) names.add('on' + cap(x[1] ?? x[2]!));
    for (const x of source.matchAll(/(\w+)\s*=\s*model\s*(?:<[^>]*>)?\(/g)) names.add('on' + cap(x[1]!) + 'Change');
    return [...names];
  }
  // React, Solid, Svelte, vanilla: identifiers like onSave that are not JSX attributes (onClick=).
  for (const x of source.matchAll(/\b(on[A-Z][A-Za-z0-9]*)\b(?!\s*=[^=>])/g)) names.add(x[1]!);
  return [...names];
}

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** "onUpdate:modelValue" -> "onUpdateModelValue": a valid prop name for the port. */
export function portCallbackName(listener: string): string {
  return listener.replace(/[:-](\w)/g, (_, c: string) => c.toUpperCase());
}

export function reactStub(source: string, originalRel: string): string {
  const body = source
    .replace(/from\s+(['"])react-dom\/client\1/g, "from 'octane'")
    .replace(/from\s+(['"])react-dom\1/g, "from 'octane'")
    .replace(/from\s+(['"])react\1/g, "from 'octane'");
  return `// ${STUB_MARKER} — unported copy of ${originalRel}. Only the react imports point at 'octane'.
// gate fails while this marker line is here. Run \`npx @octanejs/codemod <this file>\` for a first pass,
// port it by hand, then delete these comment lines. See TASK.md in the unit directory.
${body}`;
}

export function typedStub(exportName: string, callbacks: string[], originalRel: string, kind: SourceKind): string {
  const name = exportName === 'default' ? 'Component' : exportName;
  const fields = callbacks.map((c) => `  ${portCallbackName(c)}?: (...args: unknown[]) => void;`).join('\n');
  return `// ${STUB_MARKER} — Octane stub for ${originalRel} (${kind}). gate fails while this marker line is here.
// A ${kind} component cannot be copied into Octane: write the port here, then delete these comment lines.
// The export is named ${name}; if you rename it, change "port.export" in unit.json too.
// The props below follow unit.json "interface" (review it first).
import type { OctaneNode } from 'octane';

export function ${name}(props: {
${fields}${fields ? '\n' : ''}  children?: OctaneNode;
  [prop: string]: unknown;
}) @{
  <div>{'TODO: port ${path.basename(originalRel)}'}</div>
}
`;
}

/** One starter scenario per interactive element, plus a mount scenario. */
export function starterScenarios(baseProps: Record<string, unknown>, probe: Probe): Scenario[] {
  const out: Scenario[] = [{ name: 'mount', props: baseProps, steps: [] }];
  const used = new Set<string>(['mount']);
  probe.elements.forEach((el, i) => {
    let step: Step;
    switch (el.kind) {
      case 'text':
        step = { do: 'type', target: el.target, text: 'abc' };
        break;
      case 'checkbox':
      case 'radio':
        step = { do: 'click', target: el.target };
        break;
      case 'select':
        step = { do: 'select', target: el.target, option: el.options?.[el.options.length - 1] ?? '' };
        break;
      case 'form':
        step = { do: 'submit', target: el.target };
        break;
      default:
        step = { do: 'click', target: el.target };
    }
    let name = `${step.do}-${el.kind}-${i}`;
    while (used.has(name)) name += 'x';
    used.add(name);
    out.push({ name, props: baseProps, steps: [step] });
  });
  return out;
}

export function taskMarkdown(cfg: UnitConfig, unitDir: string, repo: string, notes: string[], codemodSection = '', codemodVersion: string | null = null): string {
  const u = path.relative(repo, unitDir) || unitDir;
  const react = cfg.source === 'react';
  return `# Port ${cfg.original.file}#${cfg.original.export} to Octane

Unit: \`${u}\` (source: ${cfg.source}). Port file: \`${cfg.port.file}\` (export \`${cfg.port.export}\`).

## What to do

1. Read the original: \`${cfg.original.file}\`.
2. ${codemodVersion ? 'The port is unedited @octanejs/codemod ' + codemodVersion + ' output: read "Codemod first pass" below, review the port against it, then delete its first line (`' + codemodMarker(codemodVersion) + '`).' : react ? 'Optional first pass: `npx @octanejs/codemod ' + cfg.port.file + '` (it rewrites React to Octane; review its "Needs attention" list).' : `Review \`interface\` in unit.json: how the ${cfg.source} component's props, events and slots map to the port's props. Set \`"confirmed": true\` once it is right.`}
3. Improve \`scenarios.jsonl\`. The starter scenarios were generated by mounting the original once with the props shown; replace the generic text ("abc") with realistic input, add props, and add multi-step scenarios for the behaviors that matter. Every user-visible behavior you care about needs a scenario.
4. Record the original: \`octane-anything record ${u}\`. It refuses non-deterministic scenarios; fix them instead of forcing.
5. Write the port in \`${cfg.port.file}\`. Delete the stub's comment header (its first line carries \`${STUB_MARKER}\`; gate fails while it is there). Keep the export name \`${cfg.port.export}\` or update unit.json.
6. Compare: \`octane-anything diff ${u}\`. Fix the first difference it prints, re-run, repeat. If you believe the port is right and the original is wrong, do not hide it: propose an entry for \`known-diffs.jsonl\` (scenario, at, the exact path diff printed, and a reason) to the person who owns the port. They decide whether it goes in; an agent never adds it on its own.
7. Done means: \`octane-anything gate ${u}\` prints \`Gate passed.\` (recording fresh, all scenarios match, held-out fuzz matches, zero Octane compiler errors, no ${cfg.source === 'vanilla' || cfg.source === 'custom' ? 'framework' : cfg.source} imports left, at least one interaction scenario).

## Octane rules that bite during a port

- Text inputs: React's \`onChange\` is Octane's \`onInput\`; Octane's \`onChange\` is the native change event (on blur).
- Handlers get native events: use \`event.currentTarget\`, there is no \`nativeEvent\`/\`persist()\`.
- Render lists with \`@for (const x of xs; key x.id) { ... }\` and branches with \`@if\` / \`@else\`.
- Dynamic text needs \`{value as string}\` or a string expression.
- No class components and no \`forwardRef\`: refs are ordinary props.

${codemodSection ? codemodSection + '\n' : ''}${notes.length ? '## Notes from bridge\n\n' + notes.map((n) => `- ${n}`).join('\n') + '\n' : ''}`;
}

/** The port path must stay inside the project: realpath of the file, or of its nearest existing parent when it does not exist yet. */
export function assertInsideProject(realRepo: string, target: string, shown: string): void {
  let probe = path.resolve(target);
  let tail = '';
  for (;;) {
    try {
      probe = fs.realpathSync(probe);
      break;
    } catch {
      let isLink = false;
      try {
        isLink = fs.lstatSync(probe).isSymbolicLink(); // dangling symlink: refuse, writing would follow it
      } catch {}
      if (isLink) throw new UsageError(`port ${shown} is a dangling symlink; refusing to write through it`);
      const up = path.dirname(probe);
      if (up === probe) break;
      tail = path.join(path.basename(probe), tail);
      probe = up;
    }
  }
  const real = path.join(probe, tail);
  if (real !== realRepo && !real.startsWith(realRepo + path.sep)) throw new UsageError(`port ${shown} resolves outside the project root ${realRepo}; --port must name a file inside the project`);
}

const originalRelSafe = (abs: string, repo: string) => path.relative(repo, abs).split(path.sep).join('/');

export async function bridge(repoArg: string, target: string, opts: BridgeOptions = {}): Promise<{ text: string; data: Record<string, unknown> }> {
  const repo = path.resolve(repoArg);
  if (!fs.existsSync(repo) || !fs.statSync(repo).isDirectory()) throw new UsageError(`repo is not a directory: ${repoArg}`);
  const hash = target.lastIndexOf('#');
  if (hash <= 0) throw new UsageError('target must look like <file>#<export>, e.g. src/Counter.tsx#Counter');
  const fileArg = target.slice(0, hash);
  const exportName = target.slice(hash + 1) || 'default';
  const abs = path.resolve(repo, fileArg);
  if (!fs.existsSync(abs)) throw new UsageError(`original not found: ${abs}`);
  const realRepo = fs.realpathSync(repo);
  const realAbs = fs.realpathSync(abs);
  if (realAbs !== realRepo && !realAbs.startsWith(realRepo + path.sep)) throw new UsageError(`original ${fileArg} resolves outside the project root ${repo}`);
  const originalRel = path.relative(repo, abs).split(path.sep).join('/');
  const source = fs.readFileSync(abs, 'utf8');
  const detected = opts.source ?? detectSource(abs, source);
  if (!detected) throw new UsageError(`cannot tell which framework ${originalRel} uses; pass --source (${supportedSources().join(', ')})`);
  if (!supportedSources().includes(detected)) throw new UsageError(`unknown source "${detected}"; one of ${supportedSources().join(', ')}`);
  const kind: SourceKind = detected;
  const name = assertUnitName(opts.name ?? unitNameFor(abs, exportName));
  const unitDir = path.join(repo, PORT_DIR, name);
  if (fs.existsSync(path.join(unitDir, 'unit.json')) && !opts.force) {
    throw new UsageError(`unit "${name}" already exists at ${unitDir}; pass --name for another unit or --force to rewrite its starter files`);
  }
  if (fs.existsSync(unitDir) && !fs.statSync(unitDir).isDirectory()) {
    throw new UsageError(`cannot create unit "${name}": ${path.join(PORT_DIR, name)} already exists and is a file, not a unit directory; pass another --name`);
  }
  const portAbs = opts.port ? path.resolve(repo, opts.port) : portFileFor(abs);
  assertInsideProject(realRepo, portAbs, opts.port ?? portAbs);
  if (portAbs === abs) throw new UsageError(`--port ${opts.port ?? portAbs} is the original file itself; the port must be a different file (it would overwrite the original)`);
  if (fs.existsSync(portAbs)) {
    if (fs.statSync(portAbs).isDirectory()) throw new UsageError(`--port ${opts.port ?? portAbs} is a directory; give the port file to create (for example ${path.join(String(opts.port ?? portAbs), 'Component.tsrx')})`);
    if (fs.realpathSync(portAbs) === realAbs) throw new UsageError(`--port ${opts.port ?? portAbs} resolves to the original file itself (${originalRelSafe(abs, repo)}); the port must be a different file`);
  }
  const portRel = path.relative(repo, portAbs).split(path.sep).join('/');
  const portExport = exportName === 'default' ? (kind === 'react' ? 'default' : 'Component') : exportName;
  const exportsFound = exportedNames(source, abs);
  if (!exportsFound.includes(exportName)) {
    throw new UsageError(`${originalRel} has no export "${exportName}". Exports found: ${exportsFound.length ? exportsFound.join(', ') : '(none)'}`);
  }
  // Props come from the component's own signature or type, not from the whole file.
  const declared = declaredProps(source, kind, exportName);
  const callbacks = kind === 'react' || kind === 'solid' || kind === 'svelte' ? declared.filter((p) => p.callback).map((p) => p.name) : callbackNames(source, kind);
  const notes: string[] = [];
  // The codemod runs before anything is written: it refuses when the .tsrx exists,
  // and it must see the project exactly as the user left it.
  let codemod: CodemodRun | null = null;
  let codemodSection = '';
  if (opts.codemod) {
    if (kind !== 'react') {
      throw new UsageError(`--codemod works on React sources only; ${originalRel} is ${kind}. @octanejs/codemod migrates nothing in .vue/.svelte files and rewrites a Solid .tsx wrongly while reporting success. Run bridge without --codemod and port it by hand.`);
    }
    const r = await runCodemodOn(findProjectRoot(abs), abs, fs.existsSync(portAbs));
    if ('notInstalled' in r) {
      notes.push(`--codemod: @octanejs/codemod is not installed in this project; wrote the plain stub. Install it with: ${r.installCommand}`);
      codemodSection = codemodTaskSection(null, { portRel, wrotePort: false, installCommand: r.installCommand });
    } else {
      codemod = r;
      for (const w of r.warnings) notes.push(`--codemod: ${w}`);
      if (r.code === null) notes.push(`--codemod: no port from @octanejs/codemod ${r.version}: ${r.failure}. Wrote the plain stub.`);
      else {
        const errs = [...r.notes, ...r.diagnostics].filter((n) => n.severity === 'error').length;
        notes.push(`--codemod: @octanejs/codemod ${r.version}: ${r.notes.length} note(s)${errs ? `, ${errs} with error severity` : ''}, ${r.diagnostics.length} compiler diagnostic(s); all are listed in TASK.md.`);
      }
    }
  }
  const unitExisted = fs.existsSync(unitDir);
  try {
    return await writeUnit();
  } catch (e) {
    // Never leave a half-made unit behind.
    if (!unitExisted) fs.rmSync(unitDir, { recursive: true, force: true });
    throw e;
  }

  async function writeUnit(): Promise<{ text: string; data: Record<string, unknown> }> {
  safeMkdir(repo, unitDir);
  let wrotePort = false;
  safeMkdir(repo, path.dirname(portAbs));
  let candidateRel: string | undefined;
  if (!fs.existsSync(portAbs)) {
    if (codemod?.code != null) {
      if (path.dirname(portAbs) !== path.dirname(abs)) notes.push(`--codemod: the port is not beside the original, so its relative imports (written for ${path.dirname(originalRel)}) may need fixing.`);
      safeWrite(repo, portAbs, codemodPortText(codemod.code, codemod.version, originalRel));
    } else safeWrite(repo, portAbs, kind === 'react' ? reactStub(source, originalRel) : typedStub(exportName, callbacks, originalRel, kind));
    wrotePort = true;
  } else {
    notes.push(`A port file already existed at ${portRel}; it was left as is.`);
    if (codemod?.code != null) {
      // Never overwrite an existing port: the fresh codemod output goes into the unit dir.
      const cand = path.join(unitDir, 'codemod.tsrx');
      safeWrite(repo, cand, codemodPortText(codemod.code, codemod.version, originalRel));
      candidateRel = path.relative(repo, cand).split(path.sep).join('/');
      notes.push(`--codemod: output written to ${candidateRel} for comparison (the codemod ran on a scratch copy outside the project).`);
    }
  }
  if (codemod) codemodSection = codemodTaskSection(codemod, { portRel, wrotePort, ...(candidateRel ? { candidateRel } : {}) });

  const cfg: UnitConfig = {
    name,
    source: kind,
    original: { file: originalRel, export: exportName },
    port: { file: portRel, export: portExport },
  };
  if (kind !== 'react') {
    const events: Record<string, string> = {};
    for (const c of callbacks) events[c[2]!.toLowerCase() + c.slice(3)] = portCallbackName(c);
    cfg.interface = { props: {}, events, confirmed: false };
    notes.push('unit.json "interface" was proposed from the source by pattern matching; confirm it or correct it.');
  }
  if (kind === 'angular') cfg.host = 'children';
  if (sourceUsesTimers(source)) {
    cfg.clock = 'fake';
    notes.push('The original uses setTimeout, setInterval, requestAnimationFrame or Date.now: unit.json has "clock": "fake" so its timers are deterministic. Move time with { "advance": <ms> } steps in scenarios.jsonl (a plain `wait` does not move the fake clock).');
  }
  if (kind === 'custom') notes.push('Set "adapter" in unit.json to your adapter module (see docs/how-it-works.md).');
  safeWrite(repo, path.join(unitDir, 'unit.json'), JSON.stringify(cfg, null, 2) + '\n');

  // Mount the original once to find interactive elements.
  const baseProps: Record<string, unknown> = {};
  for (const c of callbacks) baseProps[c] = { $spy: c };
  // Required props get a sample value from their declared type.
  for (const p of declared) {
    if (p.callback || p.optional || p.name in baseProps) continue;
    const v = sampleValue(p);
    if (v !== null) baseProps[p.name] = v;
    else notes.push(`required prop "${p.name}" (${p.type ?? 'type unknown'}) needs a value in scenarios.jsonl`);
  }
  let bundleError: string | undefined;
  let scenarios: Scenario[] = [{ name: 'mount', props: baseProps, steps: [] }];
  if (kind !== 'custom') {
    try {
      const u = locateUnit(unitDir);
      const r = await runSide(u, 'original', [{ name: 'probe', props: baseProps, steps: [] }], { probe: true });
      const first = r.results[0];
      const mountErrors = first?.observations[0]?.errors ?? [];
      if (first?.fatal) notes.push(`The starter mount did not complete: ${first.fatal}`);
      if (mountErrors.length) notes.push(`The starter mount (props ${JSON.stringify(baseProps)}) crashed: ${mountErrors[0]}. Give it the props it needs in every scenario.`);
      else if (!first?.observations[0]?.dom.length && !first?.observations[0]?.outside?.length) notes.push(`The starter mount (props ${JSON.stringify(baseProps)}) rendered nothing. It probably needs props; add them to every scenario.`);
      scenarios = starterScenarios(baseProps, r.probe ?? { elements: [] });
    } catch (e) {
      const msg = (e as Error).message;
      if (/^could not bundle the original/.test(msg)) {
        // The whole esbuild error, not its first line: "could not bundle the original:" alone says nothing.
        bundleError = msg.replace(/\s*\n\s*/g, ' ').trim();
        notes.push(`The original does not bundle, so no starter scenarios were found and nothing can be recorded until it does. ${bundleError}`);
      } else notes.push(`Could not mount the original to discover elements: ${msg.split('\n')[0]}`);
    }
  }
  const scenFile = path.join(unitDir, 'scenarios.jsonl');
  if (!fs.existsSync(scenFile) || opts.resetScenarios) safeWrite(repo, scenFile, scenariosToJsonl(scenarios));
  else if (opts.force) {
    // --force rewrites starter files, but scenarios.jsonl is usually hand-written by now: keep it.
    safeWrite(repo, path.join(unitDir, 'scenarios.suggested.jsonl'), scenariosToJsonl(scenarios));
    notes.push('scenarios.jsonl already existed and was kept; the fresh starter scenarios are in scenarios.suggested.jsonl. Pass --reset-scenarios with --force to overwrite scenarios.jsonl.');
  } else notes.push('scenarios.jsonl already existed; it was left as is.');
  safeWrite(repo, path.join(unitDir, 'TASK.md'), taskMarkdown(cfg, unitDir, repo, notes, codemodSection, codemod?.code != null && wrotePort ? codemod.version : null));

  const rel = path.relative(process.cwd(), unitDir) || unitDir;
  const lines = [
    `Created unit ${name} (${kind}) in ${rel}`,
    `  port: ${portRel}${wrotePort ? (codemod?.code != null ? ` (codemod ${codemod.version} output, unreviewed)` : ' (stub written)') : ' (existing, untouched)'}`,
    `  scenarios: ${scenarios.length} starter scenario(s)`,
    ...notes.map((n) => `  note: ${n}`),
    codemod?.code != null && wrotePort ? `Next: review the codemod notes in TASK.md and edit scenarios.jsonl, then octane-anything record ${rel}` : `Next: edit scenarios.jsonl, then octane-anything record ${rel}`,
  ];
  return { text: lines.join('\n'), data: { ...(bundleError ? { bundleError } : {}), unit: name, dir: unitDir, source: kind, port: portRel, wrotePort, scenarios: scenarios.length, props: declared, notes, codemod: codemod ? { version: codemod.version, route: codemod.route, wrote: codemod.code != null && wrotePort, candidate: candidateRel ?? null, failure: codemod.failure, notes: codemod.notes, diagnostics: codemod.diagnostics, rules: codemod.rules, dependencies: codemod.dependencies, retained: codemod.retained, warnings: codemod.warnings } : null } };
  }
}

/** Names a module exports (pattern-based); .vue/.svelte files export "default". */
export function exportedNames(source: string, file: string): string[] {
  if (/\.(vue|svelte)$/.test(file)) return ['default'];
  const out = new Set<string>();
  for (const m of source.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) out.add(m[1]!);
  for (const m of source.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1]!.split(',')) {
      const n = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (n) out.add(n);
    }
  }
  if (/export\s+default\b/.test(source)) out.add('default');
  return [...out];
}

export const bridgeCommand: Command = async (input) => {
  const [repo, target] = input.positional;
  if (!repo || !target) throw new UsageError('usage: octane-anything bridge <repo> <file>#<export> [--name n] [--source s] [--port path] [--codemod] [--force [--reset-scenarios]]');
  const opts: BridgeOptions = { force: input.flags.force === true, codemod: input.flags.codemod === true, resetScenarios: input.flags['reset-scenarios'] === true };
  if (opts.resetScenarios && !opts.force) throw new UsageError('--reset-scenarios needs --force');
  if (typeof input.flags.name === 'string') opts.name = input.flags.name;
  if (typeof input.flags.source === 'string') opts.source = input.flags.source as SourceKind;
  if (typeof input.flags.port === 'string') opts.port = input.flags.port;
  const r = await bridge(repo, target, opts);
  // A unit whose original does not bundle is written (fix the original, then record), but the command
  // fails: exit 1 and ok:false, so a script or agent does not take the empty unit for success.
  const bundleError = r.data.bundleError as string | undefined;
  return { ok: !bundleError, text: r.text, data: r.data };
};
