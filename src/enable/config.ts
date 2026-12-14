// octane-port/enabled.json: the only file `enable` / `disable` write (besides the
// audit line). Read by the bundler plugin (src/vite.ts), so this module imports
// node builtins only.
import fs from 'node:fs';
import { safeWrite } from '../fsafe.js';
import path from 'node:path';

export const ENABLED_FILE = 'octane-port/enabled.json';

export interface EnabledExport {
  /** Name the original module exports ("default" for a default export). */
  original: string;
  /** Name the port module exports. */
  port: string;
}

export interface EnabledUnit {
  /** Project-root-relative paths, forward slashes. */
  original: string;
  port: string;
  exports: EnabledExport[];
  /** build: only the port ships. runtime: both ship, a flag picks at render. */
  mode: 'build' | 'runtime';
  portSha256: string;
  gateAt: string;
}

export interface EnabledConfig {
  version: 1;
  units: Record<string, EnabledUnit>;
}

export const enabledPath = (root: string) => path.join(root, ENABLED_FILE);

export function readEnabled(root: string): EnabledConfig {
  const f = enabledPath(root);
  if (!fs.existsSync(f)) return { version: 1, units: {} };
  const v = JSON.parse(fs.readFileSync(f, 'utf8')) as Partial<EnabledConfig>;
  return { version: 1, units: v && typeof v.units === 'object' && v.units ? v.units : {} };
}

/** Stable text: units sorted by name, so enable X then disable X restores the same bytes. */
export function serializeEnabled(cfg: EnabledConfig): string {
  const units: Record<string, EnabledUnit> = {};
  for (const k of Object.keys(cfg.units).sort()) units[k] = cfg.units[k]!;
  return JSON.stringify({ version: 1, units }, null, 2) + '\n';
}

/**
 * Write enabled.json. With no units left the file is removed, so a project that
 * never had one gets its tree back byte for byte after the last disable.
 */
export function writeEnabled(root: string, cfg: EnabledConfig): void {
  const f = enabledPath(root);
  if (!Object.keys(cfg.units).length) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
    return;
  }
  safeWrite(root, f, serializeEnabled(cfg));
}
