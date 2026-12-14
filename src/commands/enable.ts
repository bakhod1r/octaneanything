// enable / disable: switch a gated unit on or off in the user's app build.
// Writes only octane-port/enabled.json (read by the Vite plugin, src/vite.ts) and
// appends one audit line per switch. No source file is touched.
import fs from 'node:fs';
import path from 'node:path';
import type { Command } from './index.js';
import { appendJsonl, locateUnit, PORT_DIR, UsageError } from '../unit.js';
import { scanUnits, readUnitState } from './map.js';
import { sha256 } from '../project.js';
import { TOOL_VERSION } from '../version.js';
import { ENABLED_FILE, readEnabled, writeEnabled, type EnabledConfig } from '../enable/config.js';
import { checkEnable, enabledDependents } from '../enable/checks.js';

export { readEnabled, ENABLED_FILE } from '../enable/config.js';

function unitsOf(repo: string) {
  return scanUnits(repo).units;
}

export const enable: Command = async (input) => {
  const arg = input.positional[0];
  if (!arg) throw new UsageError('usage: octane-anything enable <unit> [--runtime-flag]');
  const u = locateUnit(arg);
  const name = u.config.name;
  const mode = input.flags['runtime-flag'] === true ? 'runtime' : 'build';
  const all = unitsOf(u.repo);
  const cfg: EnabledConfig = readEnabled(u.repo);
  const cur = cfg.units[name];
  const portAbs = path.resolve(u.repo, u.config.port.file);
  if (cur && cur.mode === mode && fs.existsSync(portAbs) && cur.portSha256 === sha256(fs.readFileSync(portAbs))) {
    return { ok: true, text: `${name} is already enabled (${mode}); nothing changed.`, data: { unit: name, enabled: true, changed: false, mode } };
  }
  const chk = checkEnable(u, all, cfg);
  if (chk.refusals.length) {
    const text = [`refused: enable ${name}`, ...chk.refusals.map((r) => `- ${r.message}`), `Nothing was written.`].join('\n');
    return { ok: false, text, data: { unit: name, enabled: !!cur, changed: false, refusals: chk.refusals, uncertainCallSites: chk.uncertain } };
  }
  const state = readUnitState(u);
  const gate = state.lastGate!;
  cfg.units[name] = {
    original: u.config.original.file,
    port: u.config.port.file,
    exports: [{ original: u.config.original.export, port: u.config.port.export }],
    mode,
    portSha256: sha256(fs.readFileSync(portAbs)),
    gateAt: gate.at,
  };
  writeEnabled(u.repo, cfg);
  appendJsonl(path.join(u.repo, PORT_DIR, 'audit.jsonl'), {
    kind: 'enable',
    at: new Date().toISOString(),
    tool: TOOL_VERSION,
    unit: name,
    ok: true,
    mode,
    original: u.config.original.file,
    port: u.config.port.file,
    portSha256: cfg.units[name]!.portSha256,
    gateAt: gate.at,
    gateSeed: gate.seed,
    callSites: chk.callSites,
    uncertainCallSites: chk.uncertain.length,
  }, u.repo);
  const lines = [`enabled ${name} (${mode}): imports of ${u.config.original.file} now get ${u.config.port.file}. Rebuild (or reload vite dev) to see it.`];
  if (mode === 'runtime') {
    lines.push(`Both versions ship. To fall back without a rebuild: globalThis.__OCTANE_DISABLED__ = '${name}' or localStorage.setItem('octane-disabled', '${name}') (comma-separated names, or '*'). Flipping remounts the component: its local state resets. Inside an enabled Octane parent the port is used directly and the flag does not apply.`);
  }
  if (chk.uncertain.length) {
    lines.push(`Not sure about ${chk.uncertain.length} call site(s); check that none passes React elements or render functions:`);
    for (const f of chk.uncertain) lines.push(`  ${f.file}:${f.line}: ${f.why}`);
  }
  lines.push(`Undo: octane-anything disable ${name}`);
  return { ok: true, text: lines.join('\n'), data: { unit: name, enabled: true, changed: true, mode, file: path.join(u.repo, ENABLED_FILE), callSites: chk.callSites, uncertainCallSites: chk.uncertain } };
};

export const disable: Command = async (input) => {
  const arg = input.positional[0];
  if (!arg) throw new UsageError('usage: octane-anything disable <unit> [--cascade]');
  const u = locateUnit(arg);
  const name = u.config.name;
  const cfg = readEnabled(u.repo);
  if (!cfg.units[name]) return { ok: true, text: `${name} is not enabled; nothing changed.`, data: { unit: name, disabled: [], changed: false } };
  const all = unitsOf(u.repo);
  const dependents = enabledDependents(name, all, cfg);
  if (dependents.length && input.flags.cascade !== true) {
    return {
      ok: false,
      text: `refused: disable ${name}\n- enabled unit(s) ${dependents.join(', ')} import it; with ${name} off they would render its React original inside Octane. Disable them first, or pass --cascade to disable them too.\nNothing was written.`,
      data: { unit: name, disabled: [], changed: false, refusals: [{ code: 'parent-enabled', dependents }] },
    };
  }
  const order = [...dependents.reverse(), name];
  for (const n of order) delete cfg.units[n];
  writeEnabled(u.repo, cfg);
  const at = new Date().toISOString();
  for (const n of order) {
    appendJsonl(path.join(u.repo, PORT_DIR, 'audit.jsonl'), { kind: 'disable', at, tool: TOOL_VERSION, unit: n, ok: true, ...(n !== name ? { cascadeFrom: name } : {}) }, u.repo);
  }
  return { ok: true, text: `disabled ${order.join(', ')}: their originals render again after a rebuild (or vite dev reload).`, data: { unit: name, disabled: order, changed: true } };
};
