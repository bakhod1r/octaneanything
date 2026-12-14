// Fake clock covers timers made by libraries in node_modules (Radix roving focus does a
// setTimeout(0) and a requestAnimationFrame): settle drains zero-delay timers and one frame,
// nonzero library timers wait for `advance`.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, ROOT } from './helpers.js';

describe('library timers under "clock": "fake"', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-libtimers-'));
  // node_modules is a real directory (so a library can live in it) linking every entry of this repo's.
  fs.mkdirSync(path.join(repo, 'node_modules'));
  for (const e of fs.readdirSync(path.join(ROOT, 'node_modules'))) {
    if (e === '.cache') continue;
    fs.symlinkSync(path.join(ROOT, 'node_modules', e), path.join(repo, 'node_modules', e), 'dir');
  }
  fs.mkdirSync(path.join(repo, 'node_modules', 'oa-libtimer'));
  fs.copyFileSync(path.join(ROOT, 'tests/fixtures/libtimers/oa-libtimer.js'), path.join(repo, 'node_modules/oa-libtimer/index.js'));
  fs.writeFileSync(path.join(repo, 'node_modules/oa-libtimer/package.json'), '{"name":"oa-libtimer","version":"1.0.0","main":"index.js","type":"module"}');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module","private":true}');
  fs.cpSync(path.join(ROOT, 'tests/fixtures/libtimers'), path.join(repo, 'demo'), { recursive: true });
  const dir = path.join(repo, 'octane-port', 'lib');
  fs.mkdirSync(dir, { recursive: true });
  const unitJson = (clock: boolean) => JSON.stringify({ name: 'lib', source: 'react', ...(clock ? { clock: 'fake' } : {}), original: { file: 'demo/Lib.tsx', export: 'Lib' }, port: { file: 'demo/Lib.tsrx', export: 'Lib' } });
  const click = { do: 'click', target: { role: 'button' } };
  fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), [
    { name: 'click', props: {}, steps: [click] },
    { name: 'click-advance', props: {}, steps: [click, { advance: 50 }] },
  ].map((s) => JSON.stringify(s)).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'unit.json'), unitJson(true));

  it('records deterministically, sees the library timers settle, and the port matches', () => {
    const recs: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = cli(['record', dir]);
      expect(r.code, r.out + r.err).toBe(0);
      recs.push(fs.readFileSync(path.join(dir, 'recording.jsonl'), 'utf8'));
    }
    expect(new Set(recs.map((r) => r.replace(/"recordedAt":"[^"]*"/g, ''))).size).toBe(1);
    const rec = recs[0]!;
    expect(rec).toContain('data-t');
    expect(rec).toContain('data-r');
    expect(rec).toContain('data-slow'); // only after the advance step
    const d = cli(['diff', dir]);
    expect(d.out).toContain('2/2 scenarios match');
    expect(d.code).toBe(0);
  });

  it('the nonzero library timer is not fired by settle, only by advance', () => {
    const rec = fs.readFileSync(path.join(dir, 'recording.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { name?: string; observations?: unknown[] });
    const clickRec = JSON.stringify(rec.find((r) => r.name === 'click'));
    expect(clickRec).toContain('data-t');
    expect(clickRec).not.toContain('data-slow');
    expect(JSON.stringify(rec.find((r) => r.name === 'click-advance'))).toContain('data-slow');
  });

  it('the real-clock warning says library timers are covered by the fake clock', () => {
    fs.writeFileSync(path.join(dir, 'unit.json'), unitJson(false));
    fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), JSON.stringify({ name: 'click', props: {}, steps: [click] }) + '\n');
    const r = cli(['record', dir, '--allow-nondeterministic']);
    r.out += r.err;
    expect(r.out).toMatch(/warning: .*real clock.*library/s);
    expect(r.out).toContain('"clock": "fake"');
  });
});
