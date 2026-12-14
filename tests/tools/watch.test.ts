import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fsWatchFactory, watchLoop, type WatchFactory } from '../../src/commands/watch.js';

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeWatch() {
  let fire: ((f: string) => void) | null = null;
  const watched: string[][] = [];
  let closed = 0;
  const factory: WatchFactory = (files, onChange) => {
    watched.push(files);
    fire = onChange;
    return { close: () => void closed++ };
  };
  return { factory, change: (f = '/x') => fire?.(f), watched, closed: () => closed };
}

describe('watch loop', () => {
  it('runs once at start, debounces bursts, and stops on abort', async () => {
    const w = fakeWatch();
    const ac = new AbortController();
    const out: string[] = [];
    let n = 0;
    const p = watchLoop({ inputs: async () => ['/a', '/b'], run: async () => ({ ok: true, text: `run ${++n}` }), watch: w.factory, print: (s) => out.push(s), debounceMs: 20, signal: ac.signal });
    await tick(10);
    expect(out).toEqual(['run 1']);
    for (let i = 0; i < 5; i++) w.change();
    await tick(60);
    expect(out).toEqual(['run 1', 'run 2']);
    ac.abort();
    expect((await p).runs).toBe(2);
    expect(w.closed()).toBeGreaterThan(0);
    expect(w.watched[0]).toEqual(['/a', '/b']);
  });

  it('never runs twice at once; changes during a run coalesce into one more run', async () => {
    const w = fakeWatch();
    const ac = new AbortController();
    let active = 0;
    let maxActive = 0;
    let n = 0;
    const p = watchLoop({
      inputs: async () => ['/a'],
      run: async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await tick(50);
        active--;
        return { ok: true, text: String(++n) };
      },
      watch: w.factory,
      print: () => undefined,
      debounceMs: 1,
      signal: ac.signal,
    });
    await tick(60); // first run done, watcher armed
    w.change();
    await tick(10); // run 2 starts
    w.change();
    await tick(5);
    w.change();
    await tick(5);
    w.change();
    await tick(200);
    ac.abort();
    const r = await p;
    expect(maxActive).toBe(1);
    expect(r.runs).toBe(3);
  });

  it('re-arms when the input list changes and clears only when asked', async () => {
    const w = fakeWatch();
    const ac = new AbortController();
    let files = ['/a'];
    let clears = 0;
    const p = watchLoop({ inputs: async () => files, run: async () => ({ ok: false, text: 'x' }), watch: w.factory, print: () => undefined, clear: () => void clears++, debounceMs: 1, signal: ac.signal });
    await tick(10);
    files = ['/a', '/new-import'];
    w.change();
    await tick(20);
    ac.abort();
    await p;
    expect(w.watched).toEqual([['/a'], ['/a', '/new-import']]);
    expect(clears).toBe(2);
  });

  it('run errors are printed, not thrown', async () => {
    const w = fakeWatch();
    const ac = new AbortController();
    const out: string[] = [];
    const p = watchLoop({ inputs: async () => [], run: async () => { throw new Error('boom'); }, watch: w.factory, print: (s) => out.push(s), signal: ac.signal });
    await tick(10);
    ac.abort();
    await p;
    expect(out).toEqual(['error: boom']);
  });

  it('fs watcher reports a change to a watched file (and ignores siblings)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-watch-'));
    const f = path.join(dir, 'a.txt');
    fs.writeFileSync(f, '1');
    fs.writeFileSync(path.join(dir, 'other.txt'), '1');
    const seen: string[] = [];
    const w = fsWatchFactory([f], (x) => seen.push(x));
    await tick(50);
    fs.writeFileSync(path.join(dir, 'other.txt'), '2');
    await tick(150);
    expect(seen.filter((s) => s.endsWith('other.txt'))).toEqual([]);
    fs.writeFileSync(f, '2');
    for (let i = 0; i < 40 && !seen.length; i++) await tick(50);
    w.close();
    expect(seen.some((s) => s === f || s === dir)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
