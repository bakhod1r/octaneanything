// Fake clock: `advance` steps, record/diff/gate, usage error, planted wrong ports, scheduler parity.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, demoRepo, ROOT } from './helpers.js';

const unitDir = (repo: string) => path.join(repo, 'octane-port', 'debounce-search');
const portFile = (repo: string) => path.join(repo, 'demo', 'debounce-search', 'SearchBox.tsrx');

describe('debounce-search demo (fake clock)', () => {
  const repo = demoRepo(['debounce-search']);
  const port = fs.readFileSync(portFile(repo), 'utf8');

  it('the shipped recording replays: diff matches', () => {
    const r = cli(['diff', unitDir(repo)]);
    expect(r.out).toContain('8/8 scenarios match');
    expect(r.code).toBe(0);
  });

  it('recording is deterministic and has the debounce boundary in it', () => {
    expect(cli(['record', unitDir(repo)]).code).toBe(0);
    const rec = fs.readFileSync(path.join(unitDir(repo), 'recording.jsonl'), 'utf8');
    expect(rec).toContain('advance 299ms');
    expect(rec).toContain('cat (1 searches)');
    expect(cli(['diff', unitDir(repo)]).code).toBe(0);
  });

  it('gate passes, and the held-out check draws advance steps', () => {
    const r = cli(['gate', unitDir(repo), '--seed', '2026']);
    expect(r.out).toContain('Gate passed');
    expect(r.code).toBe(0);
    const f = cli(['fuzz', unitDir(repo), '--seed', '2026', '--fresh', '30', '--perturbed', '10', '--json']);
    expect(f.code).toBe(0);
  });

  it('a port with the wrong debounce delay is refused', () => {
    fs.writeFileSync(portFile(repo), port.replace('}, delay);', '}, delay + 100);'));
    const r = cli(['diff', unitDir(repo)]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/debounce-settles/);
    expect(r.out).toMatch(/advance 1ms/);
    fs.writeFileSync(portFile(repo), port);
  });

  it('a port that never clears its interval is refused', () => {
    fs.writeFileSync(portFile(repo), port.replace('return () => clearInterval(id);', 'return undefined;'));
    const r = cli(['diff', unitDir(repo)]);
    expect(r.code).toBe(1);
    fs.writeFileSync(portFile(repo), port);
  });
});

describe('advance under a real clock', () => {
  it('is a usage error that names the fix', () => {
    const repo = demoRepo(['debounce-search']);
    const f = path.join(unitDir(repo), 'unit.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), clock: 'real' }));
    for (const cmd of ['record', 'diff']) {
      const r = cli([cmd, unitDir(repo)]);
      expect(r.code).toBe(2);
      expect(r.err + r.out).toMatch(/"advance" step, which needs a fake clock: add "clock": "fake"/);
    }
  });
  it('an unknown clock value is a usage error', () => {
    const repo = demoRepo(['debounce-search']);
    const f = path.join(unitDir(repo), 'unit.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), clock: 'frozen' }));
    const r = cli(['diff', unitDir(repo)]);
    expect(r.code).toBe(2);
    expect(r.err + r.out).toMatch(/"clock" must be "real" or "fake"/);
  });
});

// Scheduler parity: React flushes a chain of effect-driven updates in more scheduler turns than
// Octane; `advance` and settle must make both end in the same DOM, with timers and effects chained.
const CHAIN_BODY = `
  const [n, setN] = useState(0);
  const [late, setLate] = useState(0);
  const [stamp, setStamp] = useState('');
  useEffect(() => { if (n < 6) setN(n + 1); }, [n]);
  useEffect(() => {
    if (n < 6) return;
    const id = setTimeout(() => { setLate((x) => x + 1); }, 0);
    return () => clearTimeout(id);
  }, [n]);
  useEffect(() => {
    if (late === 0) return;
    const id = setInterval(() => setStamp(String(Date.now() - ${Date.UTC(2026, 0, 1)}) + ':' + Math.round(performance.now())), 250);
    return () => clearInterval(id);
  }, [late]);
`;
describe('scheduler parity under the fake clock', () => {
  it('effect chains and chained timers end in the same DOM on React and Octane', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-clock-'));
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
    fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module"}');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src', 'Chain.tsx'), `import { useEffect, useState } from 'react';\nexport function Chain() {${CHAIN_BODY}\n  return <p>{n + '/' + late + '/' + stamp}</p>;\n}\n`);
    fs.writeFileSync(path.join(repo, 'src', 'Chain.tsrx'), `import { useEffect, useState } from 'octane';\nexport function Chain() @{${CHAIN_BODY}\n  <p>{n + '/' + late + '/' + stamp}</p>\n}\n`);
    const dir = path.join(repo, 'octane-port', 'chain');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name: 'chain', source: 'react', clock: 'fake', original: { file: 'src/Chain.tsx', export: 'Chain' }, port: { file: 'src/Chain.tsrx', export: 'Chain' } }));
    fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), [
      { name: 'chain', props: {}, steps: [{ advance: 0 }, { advance: 249 }, { advance: 1 }, { advance: 600 }] },
    ].map((s) => JSON.stringify(s)).join('\n') + '\n');
    expect(cli(['record', dir]).code).toBe(0);
    const rec = fs.readFileSync(path.join(dir, 'recording.jsonl'), 'utf8');
    expect(rec).toContain('6/1/250:250');
    expect(rec).toContain('6/1/750:750');
    const d = cli(['diff', dir]);
    expect(d.out).toContain('1/1 scenarios match');
    expect(d.code).toBe(0);
  });
});

describe('bench with advance steps', () => {
  it('is a usage error that says why (bench has no fake clock)', () => {
    const repo = demoRepo(['debounce-search']);
    const r = cli(['bench', unitDir(repo)]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/bench does not run scenarios with an "advance" step/);
  });
});
