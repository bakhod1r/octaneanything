// Static import graph facts enable/disable need: what a port's relative imports
// reach, and which enabled ports import a given unit's original.
import fs from 'node:fs';
import path from 'node:path';
import type { Unit } from '../unit.js';

const REL_IMPORT = /(?:^|[\s;])(?:import|export)\s[^'"]*?from\s*(['"])(\.{1,2}\/[^'"]+)\1|import\s*\(\s*(['"])(\.{1,2}\/[^'"]+)\3\s*\)|^\s*import\s+(['"])(\.{1,2}\/[^'"]+)\5/gm;

/** Relative specifiers a module imports (static, dynamic, side-effect, re-export). */
export function relativeImports(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(REL_IMPORT)) out.push((m[2] ?? m[4] ?? m[6])!);
  return [...new Set(out)];
}

/** How a bundler without .tsrx in its extension list resolves it (what Vite does for a .tsx parent). */
export const REACT_FIRST = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.tsrx'];

export function resolveRelative(fromFile: string, spec: string, exts = REACT_FIRST): string | null {
  const base = path.resolve(path.dirname(fromFile), spec.split('?')[0]!);
  const isFile = (f: string) => fs.existsSync(f) && fs.statSync(f).isFile();
  if (isFile(base)) return base;
  for (const e of exts) if (isFile(base + e)) return base + e;
  for (const e of exts) if (isFile(path.join(base, 'index' + e))) return path.join(base, 'index' + e);
  return null;
}

const stripExt = (f: string) => f.replace(/\.(tsx|ts|jsx|js|mjs|tsrx)$/, '');

/** The unit whose original (or port) is the file a specifier names, ignoring the extension. */
export function unitForTarget(target: string, units: Unit[]): { unit: Unit; as: 'original' | 'port' } | null {
  const t = stripExt(target);
  for (const u of units) {
    const o = path.resolve(u.repo, u.config.original.file);
    const p = path.resolve(u.repo, u.config.port.file);
    if (target === p) return { unit: u, as: 'port' };
    if (target === o || t === stripExt(o)) return { unit: u, as: 'original' };
    if (t === stripExt(p)) return { unit: u, as: 'port' };
  }
  return null;
}

export interface PortDependency {
  spec: string;
  /** What a React-first resolver picks for this specifier. */
  resolved: string | null;
  /** Another unit this import reaches (by original or port file). */
  unit: string | null;
  /** The resolved file is a React module (imports react) and is not a unit. */
  reactModule: boolean;
}

/** Relative imports of a unit's port and what each one reaches. */
export function portDependencies(u: Unit, all: Unit[]): PortDependency[] {
  const port = path.resolve(u.repo, u.config.port.file);
  if (!fs.existsSync(port)) return [];
  const out: PortDependency[] = [];
  for (const spec of relativeImports(fs.readFileSync(port, 'utf8'))) {
    if (/\.(css|scss|sass|less|svg|png|jpe?g|gif|webp|json)(\?.*)?$/.test(spec)) continue;
    const resolved = resolveRelative(port, spec);
    const hit = resolved ? unitForTarget(resolved, all) : null;
    const other = hit && hit.unit.config.name !== u.config.name ? hit.unit.config.name : null;
    let reactModule = false;
    if (resolved && !other && /\.(tsx|jsx|ts|js|mjs)$/.test(resolved)) {
      const text = fs.readFileSync(resolved, 'utf8');
      reactModule = /from\s+['"]react(-dom)?(\/[^'"]*)?['"]/.test(text) || (/\.(tsx|jsx)$/.test(resolved) && /<[A-Za-z]/.test(text));
    }
    out.push({ spec, resolved, unit: other, reactModule });
  }
  return out;
}
