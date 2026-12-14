// Fuzz strength (red-team round 2, item 1): planted Counter-class wrong ports
// (reset to 0 instead of start, ignores step, ignores label, note at >=3 / >5,
// Reset never disabled, count capped at 12), each gated with 20 seeds using the
// bridge's starter scenarios. Every seed must catch every port in the held-out check.
// Slow (140 gates): runs only with OCTANE_ANYTHING_FUZZ_STRENGTH=1.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLI, cli, ROOT } from './helpers.js';

const PORTS = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7'];
const SEEDS = 20;
const SCENARIOS = [
  { name: 'mount', props: {}, steps: [] },
  { name: 'click-button-0', props: {}, steps: [{ do: 'click', target: { role: 'button', name: 'Count: 0' } }] },
  { name: 'click-button-1', props: {}, steps: [{ do: 'click', target: { role: 'button', name: 'Reset' } }] },
  { name: 'props', props: { start: 0, step: 1, label: 'Count' } },
];

function gate(unit: string, seed: number): Promise<string> {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [CLI, 'gate', unit, '--seed', String(seed), '--json'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.on('close', () => {
      try {
        const j = JSON.parse(out) as { checks: { name: string; status: string }[] };
        resolve(j.checks.find((x) => x.name === 'held-out')?.status ?? 'missing');
      } catch {
        resolve('error');
      }
    });
  });
}

describe.skipIf(process.env.OCTANE_ANYTHING_FUZZ_STRENGTH !== '1')('fuzz strength', () => {
  it('catches every planted Counter-class port in every one of 20 seeds', async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-fs-'));
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
    fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module","private":true}');
    fs.cpSync(path.join(ROOT, 'tests', 'fixtures', 'fuzz-strength'), path.join(repo, 'src'), { recursive: true });
    for (const w of PORTS) {
      const dir = path.join(repo, 'octane-port', w);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name: w, source: 'react', original: { file: 'src/Counter.tsx', export: 'Counter' }, port: { file: `src/${w}.tsrx`, export: 'Counter' } }));
      fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), SCENARIOS.map((s) => JSON.stringify(s)).join('\n') + '\n');
      expect(cli(['record', dir]).code).toBe(0);
    }
    const jobs = PORTS.flatMap((w) => Array.from({ length: SEEDS }, (_, i) => ({ w, seed: i + 1 })));
    const missed: string[] = [];
    let next = 0;
    await Promise.all(Array.from({ length: Math.max(2, Math.min(8, os.cpus().length)) }, async () => {
      while (next < jobs.length) {
        const j = jobs[next++]!;
        const s = await gate(path.join(repo, 'octane-port', j.w), j.seed);
        if (s !== 'fail') missed.push(`${j.w} seed ${j.seed}: held-out ${s}`);
      }
    }));
    expect(missed).toEqual([]);
  }, 1_800_000);
});
