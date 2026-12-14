import { describe, expect, it } from 'vitest';
import { createTimerCallerChecker, packageOf } from '../../src/runner/frames.js';
import { installFakeClock } from '../../src/runner/clock.js';

const frame = (f: string) => `Error\n    at fn (${f}:1:1)`;

describe('library timer callers', () => {
  const check = createTimerCallerChecker(['/p/src/Unit.tsx'], []);
  it('packageOf reads the last node_modules segment, scoped or not', () => {
    expect(packageOf('/p/node_modules/@radix-ui/react-roving-focus/dist/index.mjs')).toBe('@radix-ui/react-roving-focus');
    expect(packageOf('/p/node_modules/.pnpm/x/node_modules/react-dom/cjs/a.js')).toBe('react-dom');
    expect(packageOf('/p/src/a.ts')).toBeUndefined();
  });
  it('unit files and non-framework libraries are faked', () => {
    expect(check(frame('/p/src/Unit.tsx'))).toBe(true);
    expect(check(frame('/p/node_modules/@radix-ui/react-roving-focus/dist/index.mjs'))).toBe(true);
    expect(check(frame('/p/node_modules/@floating-ui/dom/dist/a.js'))).toBe(true);
  });
  it('framework runtimes, the adapter cache, node internals and unknown files stay real', () => {
    for (const pkg of ['react', 'react-dom', 'scheduler', 'octane', 'vue', '@vue/runtime-core', 'svelte', 'solid-js', '@angular/core', 'zone.js', 'preact', 'jsdom']) {
      expect(check(frame(`/p/node_modules/${pkg}/index.js`)), pkg).toBe(false);
    }
    expect(check(frame('/p/node_modules/.cache/octane-anything/ab12/original.runtime.mjs'))).toBe(false);
    expect(check(frame('node:internal/timers'))).toBe(false);
    expect(check(frame('/p/other/file.js'))).toBe(false);
  });
});

describe('fake clock drain', () => {
  const setup = () => {
    const g: Record<string, unknown> = { Date, performance: { now: () => 0 }, setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {}, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} };
    const clock = installFakeClock(g, { performance: { now: () => 0 } }, () => true);
    return { g, clock, fire: async (run: () => void) => { run(); } };
  };
  type T = (cb: () => void, ms?: number) => unknown;
  it('fires zero-delay timers (chains too) and one frame, not nonzero timers or the next frame', async () => {
    const { g, clock, fire } = setup();
    const log: string[] = [];
    (g.setTimeout as T)(() => { log.push('t0'); (g.setTimeout as T)(() => log.push('t0-nested'), 0); }, 0);
    (g.setTimeout as T)(() => log.push('t50'), 50);
    (g.requestAnimationFrame as T)(() => { log.push('raf1'); (g.requestAnimationFrame as T)(() => log.push('raf2')); (g.setTimeout as T)(() => log.push('from-raf'), 0); });
    expect(await clock.drain(fire)).toBeUndefined();
    expect(log).toEqual(['t0', 't0-nested', 'raf1', 'from-raf']);
    expect((g.Date as DateConstructor).now()).toBe(Date.UTC(2026, 0, 1));
    expect(clock.pending()).toBe(2);
    await clock.advance(50, fire);
    expect(log).toContain('t50');
    expect(log).toContain('raf2');
  });
  it('a zero-delay timer that re-arms forever stops with a message', async () => {
    const { g, clock, fire } = setup();
    const loop = (): void => { (g.setTimeout as T)(loop, 0); };
    loop();
    expect(await clock.drain(fire)).toMatch(/zero-delay/);
  });
});
