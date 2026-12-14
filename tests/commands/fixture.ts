// Fake projects and units on disk for command tests. Nothing here runs a framework.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { OBSERVER_VERSION } from '../../src/version.js';

export const sha = (s: string | Buffer) => crypto.createHash('sha256').update(s).digest('hex');
const T0 = new Date('2026-01-01T00:00:00Z');
export const at = (min: number) => new Date(T0.getTime() + min * 60_000).toISOString();

export function tempProject(deps: Record<string, string> = {}, pkg: Record<string, unknown> = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-cmd-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'fake', ...pkg }));
  fs.mkdirSync(path.join(root, 'node_modules'));
  for (const [n, v] of Object.entries(deps)) installPkg(root, n, v);
  return root;
}

export function installPkg(dir: string, name: string, version: string, extra: Record<string, unknown> = {}): void {
  const d = path.join(dir, 'node_modules', name);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name, version, ...extra }));
}

export interface UnitSpec {
  name: string;
  source?: string;
  scenarios?: string[] | null;
  /** record: write a matching recording; 'stale' writes one with a wrong scenarios hash. */
  record?: boolean | 'stale';
  port?: 'ported' | 'stub' | 'missing';
  diff?: { result: string; ok: boolean; min: number };
  gate?: { ok: boolean; min: number; seed?: number; checks?: { name: string; status: string; reason: string }[]; audit?: boolean };
  knownDiffs?: { scenario: string; at: string | number; path?: string; reason: string }[];
  /** mtime (minutes after T0) of all inputs. */
  inputsMin?: number;
}

const SC = [
  JSON.stringify({ name: 'mount', props: {} }),
  JSON.stringify({ name: 'click', props: {}, steps: [{ do: 'click', target: { role: 'button' } }] }),
];

export function makeUnit(repo: string, spec: UnitSpec): string {
  const source = spec.source ?? 'react';
  const dir = path.join(repo, 'octane-port', spec.name);
  fs.mkdirSync(dir, { recursive: true });
  const src = path.join(repo, 'src', spec.name);
  fs.mkdirSync(src, { recursive: true });
  const origText = `export function C() { return null }\n`;
  fs.writeFileSync(path.join(src, 'C.tsx'), origText);
  const port = path.join(src, 'C.tsrx');
  if ((spec.port ?? 'ported') === 'ported') fs.writeFileSync(port, 'export component C() { <div /> }\n');
  if (spec.port === 'stub') fs.writeFileSync(port, '// octane-anything:stub\nexport component C() {}\n');
  fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name: spec.name, source, original: { file: `src/${spec.name}/C.tsx`, export: 'C' }, port: { file: `src/${spec.name}/C.tsrx`, export: 'C' } }));
  const scen = spec.scenarios === undefined ? SC : spec.scenarios;
  const scText = scen === null ? null : scen.join('\n') + (scen.length ? '\n' : '');
  if (scText !== null) fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), scText);
  if (spec.record && scen) {
    const meta = { kind: 'meta', tool: 'octane-anything@test', observer: OBSERVER_VERSION, scenariosSha256: spec.record === 'stale' ? 'x' : sha(scText ?? ''), originalSha256: sha(origText), source, recordedAt: at(0), scenarioCount: scen.length };
    const results = scen.map((l) => ({ name: JSON.parse(l).name, observations: [{ at: 'mount', dom: [], controls: [], focus: null, spies: [], console: [], errors: [] }, { at: 0, dom: [], controls: [], focus: null, spies: [], console: [], errors: [] }] }));
    const full = { ...meta, resultsSha256: sha(results.map((x) => JSON.stringify(x)).join('\n')) };
    fs.writeFileSync(path.join(dir, 'recording.jsonl'), [full, ...results].map((x) => JSON.stringify(x)).join('\n') + '\n');
  }
  if (spec.knownDiffs) fs.writeFileSync(path.join(dir, 'known-diffs.jsonl'), spec.knownDiffs.map((k) => JSON.stringify(k)).join('\n') + '\n');
  const status: Record<string, unknown> = {};
  if (spec.diff) Object.assign(status, { diffAt: at(spec.diff.min), diff: spec.diff.result, diffOk: spec.diff.ok });
  if (spec.gate) {
    const checks = spec.gate.checks ?? [
      { name: 'recording', status: 'pass', reason: 'hashes match' },
      { name: 'imports', status: 'pass', reason: 'no source-framework imports' },
      { name: 'scenarios', status: spec.gate.ok ? 'pass' : 'fail', reason: spec.gate.ok ? '2/2 match' : '1/2 match' },
      { name: 'held-out', status: 'pass', reason: `50/50 fresh and 48/48 perturbed inputs match (seed ${spec.gate.seed ?? 9})` },
    ];
    Object.assign(status, { gateAt: at(spec.gate.min), gateOk: spec.gate.ok, gateSeed: spec.gate.seed ?? 9, gateChecks: checks.map((c) => `${c.name}:${c.status}`) });
    if (spec.gate.audit !== false) {
      fs.appendFileSync(path.join(repo, 'octane-port', 'audit.jsonl'), JSON.stringify({ at: at(spec.gate.min), unit: spec.name, source, ok: spec.gate.ok, seed: spec.gate.seed ?? 9, checks }) + '\n');
    }
  }
  if (Object.keys(status).length) fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(status));
  const t = new Date(at(spec.inputsMin ?? 1));
  for (const f of [port, path.join(dir, 'scenarios.jsonl'), path.join(dir, 'recording.jsonl'), path.join(dir, 'known-diffs.jsonl'), path.join(dir, 'unit.json')]) {
    if (fs.existsSync(f)) fs.utimesSync(f, t, t);
  }
  return dir;
}

export const input = (positional: string[] = [], flags: Record<string, string | boolean> = {}) => ({ positional, flags });
