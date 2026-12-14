// Every write into a project goes through one helper: nothing is written through a symlink, and nothing is
// written into a directory that resolves outside the project root.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, demoRepo } from './helpers.js';

const outside = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oa-outside-'));
const BRIDGE = (repo: string, extra: string[] = []) => cli(['bridge', repo, 'demo/counter/Counter.tsx#Counter', '--name', 'victim', ...extra]);

describe('writes never leave the project or follow a symlink', () => {
  it('bridge --force does not overwrite a TASK.md that is a symlink to a file outside', () => {
    const repo = demoRepo([]);
    expect(BRIDGE(repo).code).toBe(0);
    const out = outside();
    const target = path.join(out, 'precious.txt');
    fs.writeFileSync(target, 'precious');
    const task = path.join(repo, 'octane-port', 'victim', 'TASK.md');
    fs.unlinkSync(task);
    fs.symlinkSync(target, task);
    const r = BRIDGE(repo, ['--force']);
    expect(r.code).not.toBe(0);
    expect(r.out + r.err).toMatch(/refusing to write .*TASK\.md.*symlink/);
    expect(fs.readFileSync(target, 'utf8')).toBe('precious');
  }, 240_000);

  it('octane-port itself a symlink to a directory outside: bridge refuses and writes nothing there', () => {
    const repo = demoRepo([]);
    const out = outside();
    fs.symlinkSync(out, path.join(repo, 'octane-port'), 'dir');
    const r = BRIDGE(repo);
    expect(r.code).not.toBe(0);
    expect(r.out + r.err).toMatch(/outside the project root/);
    expect(fs.readdirSync(out)).toEqual([]);
  }, 240_000);

  it('octane-port/<name> a symlink to a directory outside: bridge refuses and writes nothing there', () => {
    const repo = demoRepo([]);
    const out = outside();
    fs.mkdirSync(path.join(repo, 'octane-port'), { recursive: true });
    fs.symlinkSync(out, path.join(repo, 'octane-port', 'victim'), 'dir');
    const r = BRIDGE(repo);
    expect(r.code).not.toBe(0);
    expect(r.out + r.err).toMatch(/outside the project root/);
    expect(fs.readdirSync(out)).toEqual([]);
  }, 240_000);

  it('record, report and gate refuse a symlinked recording, REPORT.md and status/audit target', () => {
    const repo = demoRepo(['counter']);
    const dir = path.join(repo, 'octane-port', 'counter');
    const out = outside();
    const precious = path.join(out, 'precious.txt');
    fs.writeFileSync(precious, 'precious');
    const link = (name: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      const f = path.join(dir, name);
      if (fs.existsSync(f)) fs.unlinkSync(f);
      fs.symlinkSync(precious, f);
    };
    link('recording.jsonl');
    const rec = cli(['record', dir], repo);
    expect(rec.code).not.toBe(0);
    expect(rec.out + rec.err).toMatch(/refusing to write .*recording\.jsonl/);
    link('report/REPORT.md');
    const rep = cli(['report', dir], repo);
    expect(rep.code).not.toBe(0);
    expect(rep.out + rep.err).toMatch(/refusing to write .*REPORT\.md/);
    link('status.json');
    const g = cli(['gate', dir, '--seed', '1', '--no-fuzz'], repo);
    expect(g.code).not.toBe(0);
    expect(fs.readFileSync(precious, 'utf8')).toBe('precious');
  }, 240_000);

  it('a unit directory that is a symlink outside the project: record refuses', () => {
    const repo = demoRepo(['counter']);
    const real = path.join(repo, 'octane-port', 'counter');
    const out = outside();
    for (const f of fs.readdirSync(real)) fs.copyFileSync(path.join(real, f), path.join(out, f));
    const moved = path.join(repo, 'octane-port', 'counter-moved');
    fs.renameSync(real, moved);
    fs.symlinkSync(out, real, 'dir');
    const before = fs.readFileSync(path.join(out, 'unit.json'), 'utf8');
    const r = cli(['record', real], repo);
    expect(r.code).not.toBe(0);
    expect(r.out + r.err).toMatch(/outside the project root/);
    expect(fs.readFileSync(path.join(out, 'unit.json'), 'utf8')).toBe(before);
  }, 240_000);

  it('bridge --port equal to the original, or a directory, is refused', () => {
    const repo = demoRepo([]);
    const same = BRIDGE(repo, ['--port', 'demo/counter/Counter.tsx']);
    expect(same.code).not.toBe(0);
    expect(same.out + same.err).toMatch(/original file itself/);
    const dirp = BRIDGE(repo, ['--port', 'demo/counter']);
    expect(dirp.code).not.toBe(0);
    expect(dirp.out + dirp.err).toMatch(/is a directory/);
    const orig = fs.readFileSync(path.join(repo, 'demo/counter/Counter.tsx'), 'utf8');
    expect(orig.length).toBeGreaterThan(10);
  }, 240_000);
});
