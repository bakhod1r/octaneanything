// "random": "seeded" in bench: the seeded streams restart for every scenario, on both sides.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, ROOT } from './helpers.js';

// Mount throws unless the first Math.random() of every scenario is the same value.
const ORIG = `let first: number | undefined;
export function Probe() {
  const v = Math.random();
  if (first === undefined) first = v;
  else if (first !== v) throw new Error('random not reset');
  return <p>x</p>;
}
`;
const PORT = `let first: number | undefined;
export function Probe() @{
  const v = Math.random();
  if (first === undefined) first = v;
  else if (first !== v) throw new Error('random not reset');
  <p>{'x'}</p>
}
`;

describe('bench with "random": "seeded"', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-benchrand-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module","private":true}');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'Probe.tsx'), ORIG);
  fs.writeFileSync(path.join(repo, 'src', 'Probe.tsrx'), PORT);
  const dir = path.join(repo, 'octane-port', 'probe');
  fs.mkdirSync(dir, { recursive: true });
  const unit = (extra: object) => fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name: 'probe', source: 'react', ...extra, original: { file: 'src/Probe.tsx', export: 'Probe' }, port: { file: 'src/Probe.tsrx', export: 'Probe' } }));
  fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), [{ name: 'a', props: {}, steps: [] }, { name: 'b', props: {}, steps: [] }].map((s) => JSON.stringify(s)).join('\n') + '\n');

  it('seeded: no error on either side', () => {
    unit({ random: 'seeded' });
    expect(cli(['record', 'probe'], repo).code).toBe(0);
    const r = cli(['bench', 'probe', '--iterations', '2', '--warmup', '1'], repo);
    expect(r.out).not.toMatch(/error\(s\) were thrown/);
    expect(r.out).toMatch(/original mount/);
    expect(r.code).toBe(0);
  }, 180_000);

  it('real random: the probe throws in the timed runs', () => {
    unit({});
    const r = cli(['bench', 'probe', '--iterations', '2', '--warmup', '1'], repo);
    expect(r.out).toMatch(/error\(s\) were thrown during the timed runs/);
  }, 180_000);

});
