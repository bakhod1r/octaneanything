// "random": "seeded": Math.random / crypto.randomUUID of the component come from one seeded PRNG, reset per scenario.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, ROOT } from './helpers.js';

describe('non-deterministic original (Math.random, crypto.randomUUID)', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-rand-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module","private":true}');
  fs.cpSync(path.join(ROOT, 'tests/fixtures/random'), path.join(repo, 'demo'), { recursive: true });
  const dir = path.join(repo, 'octane-port', 'rand');
  fs.mkdirSync(dir, { recursive: true });
  const unit = (extra: object) => fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name: 'rand', source: 'react', ...extra, original: { file: 'demo/Rand.tsx', export: 'Rand' }, port: { file: 'demo/Rand.tsrx', export: 'Rand' } }));
  fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), [{ name: 'a', props: {}, steps: [] }, { name: 'b', props: {}, steps: [] }].map((s) => JSON.stringify(s)).join('\n') + '\n');

  it('record refuses, names randomness and the "random": "seeded" option', () => {
    unit({});
    const r = cli(['record', dir]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('Refusing to record');
    expect(r.out).toMatch(/Likely cause: randomness/);
    expect(r.out).toContain('"random": "seeded"');
  });

  it('with "random": "seeded" record is deterministic and the port matches; a wrong value is refused', () => {
    unit({ random: 'seeded' });
    for (let i = 0; i < 2; i++) expect(cli(['record', dir]).code).toBe(0);
    const d = cli(['diff', dir]);
    expect(d.out).toContain('2/2 scenarios match');
    expect(d.code).toBe(0);
    const port = path.join(repo, 'demo', 'Rand.tsrx');
    const good = fs.readFileSync(port, 'utf8');
    fs.writeFileSync(port, good.replace('slice(2, 8)', 'slice(3, 9)'));
    expect(cli(['diff', dir]).code).toBe(1);
    fs.writeFileSync(port, good);
  });

  it('rejects an invalid value', () => {
    unit({ random: 'always' });
    expect(cli(['record', dir]).code).toBe(2);
  });
});
