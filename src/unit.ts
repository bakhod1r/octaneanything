// Unit state on disk: <repo>/octane-port/<unit>/{unit.json, scenarios.jsonl, recording.jsonl, known-diffs.jsonl, TASK.md, report/}
import fs from 'node:fs';
import { safeWrite } from './fsafe.js';
import path from 'node:path';
import type { IgnoreChannel, KnownDiff, RecordingMeta, Scenario, ScenarioResult, UnitConfig } from './types.js';
import { parseScenarios } from './scenario.js';
import { sha256 } from './project.js';
import { DIVERGENCE_NAMES, type DivergenceName } from './diff.js';

export const PORT_DIR = 'octane-port';

export interface Unit {
  repo: string;
  dir: string;
  config: UnitConfig;
  /** Root that this unit's own files must stay inside. Defaults to repo; only a throwaway scratch unit sets it. */
  writeRoot?: string;
}

export class UsageError extends Error {}

/** A unit name is one plain directory name under octane-port/: no separators, no "." / "..", no NUL. */
export function isPlainUnitName(name: string): boolean {
  return name.length > 0 && !/[\/\\\0]/.test(name) && name !== '.' && name !== '..';
}

/** The one place every command that creates or resolves a unit by name goes through. */
export function assertUnitName(name: string): string {
  if (!isPlainUnitName(name)) throw new UsageError(`"name" must be a plain unit name, one directory name without / or \\ and not "." or ".." (got ${JSON.stringify(name)})`);
  return name;
}

let projectOverride: string | null = null;

/** Set by --project <repo>: unit names are looked up in <repo>/octane-port. */
export function setProject(dir: string | null): void {
  projectOverride = dir ? path.resolve(dir) : null;
}

/** Nearest directory at or above `from` that has an octane-port/ folder. */
export function findRepo(from: string): string | null {
  let dir = path.resolve(from);
  for (;;) {
    if (fs.existsSync(path.join(dir, PORT_DIR))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/**
 * Accepts a unit dir path, or a unit name looked up under <repo>/octane-port,
 * where <repo> is --project, or the nearest folder above the cwd that has one.
 */
export function locateUnit(arg: string, cwd = process.cwd()): Unit {
  const repo = projectOverride ?? findRepo(cwd) ?? cwd;
  const candidates = [...new Set([path.resolve(cwd, arg), path.resolve(repo, PORT_DIR, arg), path.resolve(cwd, PORT_DIR, arg)])];
  for (const dir of candidates) {
    const f = path.join(dir, 'unit.json');
    if (fs.existsSync(f)) {
      const config = JSON.parse(fs.readFileSync(f, 'utf8')) as UnitConfig;
      validateIgnore(config, f);
      validateAcceptDivergences(config, f);
      if (config.clock !== undefined && config.clock !== 'real' && config.clock !== 'fake') throw new UsageError(`${f}: "clock" must be "real" or "fake" (got ${JSON.stringify(config.clock)})`);
      if (config.random !== undefined && config.random !== 'real' && config.random !== 'seeded') throw new UsageError(`${f}: "random" must be "real" or "seeded" (got ${JSON.stringify(config.random)})`);
      return { dir, repo: path.dirname(path.dirname(dir)), config };
    }
  }
  throw new UsageError(`no unit at "${arg}" (looked for unit.json in ${candidates.join(' and ')}). Create one with: octane-anything bridge <repo> <file>#<export>`);
}

/** Channels a unit may list in "ignore" (anything else is refused, never silently printed as loosened). */
export const IGNORABLE: readonly IgnoreChannel[] = ['focus', 'console', 'title'];
export function validateIgnore(config: UnitConfig, file: string): void {
  if (config.ignore === undefined) return;
  if (!Array.isArray(config.ignore)) throw new UsageError(`${file}: "ignore" must be an array of channel names (valid: ${IGNORABLE.join(', ')})`);
  const bad = config.ignore.filter((c) => !IGNORABLE.includes(c));
  if (bad.length) throw new UsageError(`${file}: "ignore" lists ${bad.map((b) => JSON.stringify(b)).join(', ')}, which cannot be ignored (valid: ${IGNORABLE.join(', ')})`);
}

/** Named accepted divergences a unit may list in "acceptDivergences" (an unknown name is a usage error). */
export function validateAcceptDivergences(config: UnitConfig, file: string): void {
  if (config.acceptDivergences === undefined) return;
  const valid = DIVERGENCE_NAMES.join(', ');
  if (!Array.isArray(config.acceptDivergences)) throw new UsageError(`${file}: "acceptDivergences" must be an array of divergence names (valid: ${valid})`);
  const bad = config.acceptDivergences.filter((c) => !(DIVERGENCE_NAMES as string[]).includes(c as string));
  if (bad.length) throw new UsageError(`${file}: "acceptDivergences" lists ${bad.map((b) => JSON.stringify(b)).join(', ')}, which is not a known divergence (valid: ${valid})`);
}

/** The divergences this unit opted in to, de-duplicated and sorted. */
export function acceptedDivergences(u: Unit): DivergenceName[] {
  return [...new Set((u.config.acceptDivergences ?? []) as DivergenceName[])].sort();
}

export const unitFile = (u: Unit, name: string) => path.join(u.dir, name);
export const originalPath = (u: Unit) => path.resolve(u.repo, u.config.original.file);
export const portPath = (u: Unit) => path.resolve(u.repo, u.config.port.file);

export function readScenarios(u: Unit): { list: Scenario[]; sha: string } {
  const f = unitFile(u, 'scenarios.jsonl');
  const text = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  return { list: parseScenarios(text, path.relative(process.cwd(), f) || f), sha: sha256(text) };
}

export function originalSha(u: Unit): string {
  return sha256(fs.readFileSync(originalPath(u)));
}

export interface Recording {
  meta: RecordingMeta;
  results: ScenarioResult[];
}

export function readRecording(u: Unit): Recording | null {
  const f = unitFile(u, 'recording.jsonl');
  if (!fs.existsSync(f)) return null;
  const lines = fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim());
  const [first, ...rest] = lines;
  if (!first) return null;
  const meta = JSON.parse(first) as RecordingMeta;
  return { meta, results: rest.map((l) => JSON.parse(l) as ScenarioResult) };
}

/** sha256 over the result lines exactly as written. */
export function resultsSha(results: ScenarioResult[]): string {
  return sha256(results.map((r) => JSON.stringify(r)).join('\n'));
}

/** sha256 of each file, keyed by repo-relative path. */
export function hashFiles(repo: string, files: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of [...files].sort()) {
    const rel = path.relative(repo, f).split(path.sep).join('/');
    out[rel] = fs.existsSync(f) ? sha256(fs.readFileSync(f)) : 'missing';
  }
  return out;
}

/** Files whose hash no longer matches (or that are gone). */
export function changedFiles(repo: string, hashes: Record<string, string> | undefined): string[] {
  if (!hashes) return [];
  return Object.entries(hashes)
    .filter(([rel, h]) => {
      const f = path.resolve(repo, rel);
      return !fs.existsSync(f) || sha256(fs.readFileSync(f)) !== h;
    })
    .map(([rel]) => rel);
}

export function writeRecording(u: Unit, rec: Recording): void {
  rec.meta.resultsSha256 = resultsSha(rec.results);
  const lines = [JSON.stringify(rec.meta), ...rec.results.map((r) => JSON.stringify(r))];
  safeWrite(u.writeRoot ?? u.repo, unitFile(u, 'recording.jsonl'), lines.join('\n') + '\n');
}

/**
 * Reviewed differences. Each entry needs scenario, at, an exact path (the
 * "where" diff printed) and a reason; `problems` lists entries that do not.
 */
export function readKnownDiffs(u: Unit): { list: KnownDiff[]; sha: string; problems: string[] } {
  const f = unitFile(u, 'known-diffs.jsonl');
  if (!fs.existsSync(f)) return { list: [], sha: sha256(''), problems: [] };
  const text = fs.readFileSync(f, 'utf8');
  const problems: string[] = [];
  const list: KnownDiff[] = [];
  text.split('\n').forEach((l, i) => {
    if (!l.trim() || l.trim().startsWith('//')) return;
    try {
      const k = JSON.parse(l) as KnownDiff;
      const where = `known-diffs.jsonl:${i + 1}`;
      if (typeof k.scenario !== 'string') problems.push(`${where}: needs "scenario" (a string)`);
      else if (k.at !== 'mount' && !(typeof k.at === 'number' && Number.isInteger(k.at) && k.at >= 0)) {
        problems.push(`${where}: "at" must be "mount" or a step index as a number (got ${JSON.stringify(k.at)}${typeof k.at === 'string' && /^\d+$/.test(k.at) ? `; write ${k.at} without quotes` : ''})`);
      } else if (typeof k.reason !== 'string' || !k.reason) problems.push(`${where}: needs a non-empty "reason"`);
      else if (typeof k.path !== 'string' || !k.path) {
        problems.push(`known-diffs.jsonl:${i + 1}: needs "path", the exact location diff printed (an entry without one would accept everything at that step)`);
      } else list.push(k);
    } catch {
      problems.push(`known-diffs.jsonl:${i + 1}: invalid JSON`);
    }
  });
  return { list, sha: sha256(text), problems };
}

export function appendJsonl(file: string, value: unknown, root: string): void {
  safeWrite(root, file, JSON.stringify(value) + '\n', { append: true });
}

export function lastStatus(u: Unit): Record<string, unknown> {
  const f = unitFile(u, 'status.json');
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
}

export function saveStatus(u: Unit, patch: Record<string, unknown>): void {
  const cur = lastStatus(u);
  safeWrite(u.writeRoot ?? u.repo, unitFile(u, 'status.json'), JSON.stringify({ ...cur, ...patch }, null, 2) + '\n');
}

export function listUnits(repo: string): Unit[] {
  const base = path.join(repo, PORT_DIR);
  if (!fs.existsSync(base)) return [];
  return fs
    .readdirSync(base)
    .filter((n) => fs.existsSync(path.join(base, n, 'unit.json')))
    .sort()
    .map((n) => locateUnit(path.join(base, n)));
}
