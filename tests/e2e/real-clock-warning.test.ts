// Real-clock hazard: record, diff and gate warn when the original creates timers and the unit is
// not on the fake clock; bridge sets "clock": "fake" for such an original; a fake-clock unit and a
// timer-free original get no warning.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sourceUsesTimers } from '../../src/timers.js';
import { cli, ROOT } from './helpers.js';

const WARN = /warning: .*real clock.*"clock": "fake"/;

function repoWith(): string {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-clock-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module","private":true}');
  fs.cpSync(path.join(ROOT, 'tests', 'fixtures', 'timers'), path.join(repo, 'demo', 'timers'), { recursive: true });
  return repo;
}
function unit(repo: string, name: string, extra: object, scenarios: object[], file = 'Delayed', exp = 'Delayed'): string {
  const dir = path.join(repo, 'octane-port', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name, source: 'react', ...extra, original: { file: `demo/timers/${file}.tsx`, export: exp }, port: { file: `demo/timers/${file}.tsrx`, export: exp } }));
  fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), scenarios.map((s) => JSON.stringify(s)).join('\n') + '\n');
  return dir;
}
const start = { do: 'click', target: { role: 'button', name: 'Start' } };

describe('sourceUsesTimers', () => {
  it('sees setTimeout, setInterval, requestAnimationFrame and Date.now, not comments or lookalikes', () => {
    expect(sourceUsesTimers('const t = setTimeout(() => 1, 5);')).toBe(true);
    expect(sourceUsesTimers('window.setInterval(f, 1)')).toBe(true);
    expect(sourceUsesTimers('requestAnimationFrame(tick)')).toBe(true);
    expect(sourceUsesTimers('const n = Date.now();')).toBe(true);
    expect(sourceUsesTimers('// uses setTimeout later\nconst a = 1;')).toBe(false);
    expect(sourceUsesTimers('/* Date.now() */ const a = 1;')).toBe(false);
    expect(sourceUsesTimers('const mySetTimeoutLike = 1; clearTimeout(x)')).toBe(false);
  });
});

describe('real-clock warning', () => {
  const repo = repoWith();
  const real = unit(repo, 'delayed', {}, [{ name: 'mount', props: { delay: 30 }, steps: [] }, { name: 'start', props: { delay: 20, text: 'Ok' }, steps: [start, { do: 'wait', ms: 60 }] }]);
  const plain = unit(repo, 'plain', {}, [{ name: 'mount', props: {}, steps: [] }], 'Plain', 'Plain');
  // Plain has no .tsrx port; give it one that is correct so gate/diff can run.
  fs.writeFileSync(path.join(repo, 'demo', 'timers', 'Plain.tsrx'), "import { useState } from 'octane';\nexport function Plain() @{\n  const [n, setN] = useState(0);\n  <button onClick={() => setN(n + 1)}>{n}</button>\n}\n");
  const fake = unit(repo, 'delayed-f', { clock: 'fake' }, [{ name: 'mount', props: { delay: 30 }, steps: [] }, { name: 'start', props: { delay: 20, text: 'Ok' }, steps: [start, { advance: 20 }] }]);

  it('record on the real clock warns and stores how many timers the original made', () => {
    const r = cli(['record', real]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(WARN);
    expect(r.out).toContain(`${real}/unit.json`);
    expect(fs.readFileSync(path.join(real, 'recording.jsonl'), 'utf8').split('\n')[0]).toMatch(/"ownTimers":[1-9]/);
  });

  it('diff and gate print the same warning', () => {
    const d = cli(['diff', real]);
    expect(d.out).toMatch(WARN);
    const g = cli(['gate', real, '--seed', '1', '--no-fuzz']);
    expect(g.out).toMatch(WARN);
  });

  it('a timer-free original gets no warning', () => {
    expect(cli(['record', plain]).out).not.toMatch(/real clock/);
    expect(cli(['diff', plain]).out).not.toMatch(/real clock/);
    expect(cli(['gate', plain, '--seed', '1', '--no-fuzz']).out).not.toMatch(/real clock/);
  });

  it('a fake-clock unit gets no warning, and its recording stores no timer count', () => {
    const r = cli(['record', fake]);
    expect(r.code).toBe(0);
    expect(r.out).not.toMatch(/real clock/);
    expect(cli(['diff', fake]).out).not.toMatch(/real clock/);
    expect(cli(['gate', fake, '--seed', '1', '--no-fuzz']).out).not.toMatch(/real clock/);
    expect(fs.readFileSync(path.join(fake, 'recording.jsonl'), 'utf8').split('\n')[0]).not.toContain('ownTimers');
  });

  it('bridge sets "clock": "fake" for an original that uses timers, and not otherwise', () => {
    const b = cli(['bridge', repo, 'demo/timers/Delayed.tsx#Delayed', '--name', 'bridged-delayed', '--port', 'demo/timers/Delayed.bridged.tsrx']);
    expect(b.code, b.out + b.err).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(repo, 'octane-port', 'bridged-delayed', 'unit.json'), 'utf8')).clock).toBe('fake');
    expect(b.out).toMatch(/clock.*fake|fake/);
    const p = cli(['bridge', repo, 'demo/timers/Plain.tsx#Plain', '--name', 'bridged-plain', '--port', 'demo/timers/Plain.bridged.tsrx']);
    expect(p.code, p.out + p.err).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(repo, 'octane-port', 'bridged-plain', 'unit.json'), 'utf8')).clock).toBeUndefined();
  });
});
