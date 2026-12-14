// Locating things inside the target project: its root, its packages, files.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export function sha256(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** Nearest directory at or above `start` that has node_modules or package.json. */
export function findProjectRoot(start: string): string {
  let dir = path.resolve(start);
  if (fs.existsSync(dir) && fs.statSync(dir).isFile()) dir = path.dirname(dir);
  let fallback: string | null = null;
  for (;;) {
    if (fs.existsSync(path.join(dir, 'node_modules'))) return dir;
    if (!fallback && fs.existsSync(path.join(dir, 'package.json'))) fallback = dir;
    const up = path.dirname(dir);
    if (up === dir) return fallback ?? path.resolve(start);
    dir = up;
  }
}

/** Directory of an installed package as seen from `root`, or null. */
export function packageDir(root: string, name: string): string | null {
  let dir = path.resolve(root);
  for (;;) {
    const p = path.join(dir, 'node_modules', name, 'package.json');
    if (fs.existsSync(p)) return path.dirname(p);
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

export function packageVersion(root: string, name: string): string | null {
  const d = packageDir(root, name);
  if (!d) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')).version ?? null;
  } catch {
    return null;
  }
}

type ExportsField = string | { [k: string]: ExportsField } | ExportsField[] | null;

function pickExport(e: ExportsField, conditions: string[]): string | null {
  if (e === null) return null;
  if (typeof e === 'string') return e;
  if (Array.isArray(e)) {
    for (const x of e) {
      const r = pickExport(x, conditions);
      if (r) return r;
    }
    return null;
  }
  for (const [k, v] of Object.entries(e)) {
    if (k === 'default' || conditions.includes(k)) {
      const r = pickExport(v, conditions);
      if (r) return r;
    }
  }
  return null;
}

/** Resolve a bare specifier from the project with ESM "import" conditions. */
export function resolveFromProject(root: string, spec: string, conditions = ['node', 'import']): string {
  const parts = spec.split('/');
  const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
  const sub = '.' + spec.slice(name.length);
  const dir = packageDir(root, name);
  if (dir) {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    if (pkg.exports) {
      const exp = typeof pkg.exports === 'string' || Array.isArray(pkg.exports) || !Object.keys(pkg.exports).some((k) => k.startsWith('.'))
        ? { '.': pkg.exports }
        : pkg.exports;
      const target = exp[sub];
      const r = target !== undefined ? pickExport(target, conditions) : null;
      if (r) return path.join(dir, r);
    } else if (sub === '.') {
      return path.join(dir, pkg.module ?? pkg.main ?? 'index.js');
    } else {
      return path.join(dir, sub);
    }
  }
  return createRequire(path.join(root, 'package.json')).resolve(spec);
}

export async function importFromProject<T = unknown>(root: string, spec: string): Promise<T> {
  return (await import(pathToFileURL(resolveFromProject(root, spec)).href)) as T;
}

export function rel(root: string, p: string): string {
  return path.relative(root, p).split(path.sep).join('/');
}
