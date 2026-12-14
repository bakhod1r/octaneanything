import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CLI = path.join(ROOT, 'dist', 'cli.js');

export function cli(args: string[], cwd = ROOT): { code: number; out: string; err: string; json: () => Record<string, unknown> } {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', timeout: 240_000 });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) };
}

/** A scratch repo holding copies of the demo units, borrowing this repo's node_modules. */
export function demoRepo(units: string[]): string {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-e2e-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module","private":true}');
  fs.cpSync(path.join(ROOT, 'demo'), path.join(repo, 'demo'), { recursive: true });
  for (const u of units) {
    const to = path.join(repo, 'octane-port', u);
    fs.mkdirSync(to, { recursive: true });
    for (const f of ['unit.json', 'scenarios.jsonl', 'recording.jsonl', 'known-diffs.jsonl']) {
      const from = path.join(ROOT, 'octane-port', u, f);
      if (fs.existsSync(from)) fs.copyFileSync(from, path.join(to, f));
    }
  }
  return repo;
}

/** A scratch repo with the red-team fixtures in demo/rt and a unit per fixture. */
export function rtRepo(units: { name: string; exp: string; scenarios: object[]; known?: object[] }[]): string {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-rt-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module","private":true}');
  fs.cpSync(path.join(ROOT, 'tests', 'fixtures', 'rt'), path.join(repo, 'demo', 'rt'), { recursive: true });
  for (const u of units) {
    const dir = path.join(repo, 'octane-port', `rt-${u.name}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name: `rt-${u.name}`, source: 'react', original: { file: `demo/rt/${u.name}.tsx`, export: u.exp }, port: { file: `demo/rt/${u.name}.tsrx`, export: u.exp } }));
    fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), u.scenarios.map((s) => JSON.stringify(s)).join('\n') + '\n');
    if (u.known) fs.writeFileSync(path.join(dir, 'known-diffs.jsonl'), u.known.map((s) => JSON.stringify(s)).join('\n') + '\n');
  }
  return repo;
}
