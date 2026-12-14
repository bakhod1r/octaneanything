import { describe, expect, it } from 'vitest';
import { FAKE_EPOCH, installFakeClock } from '../../src/runner/clock.js';

function setup(own = true) {
  const g: Record<string, unknown> = {
    Date,
    performance: { now: () => 12345 },
    setTimeout: (cb: () => void) => { realFired.push(cb); return { real: true }; },
    clearTimeout: (id: unknown) => { cleared.push(id); },
    setInterval: () => ({ real: true }),
    clearInterval: () => {},
  };
  const realFired: (() => void)[] = [];
  const cleared: unknown[] = [];
  const win: Record<string, unknown> = { performance: { now: () => 1 } };
  const clock = installFakeClock(g, win, () => own);
  const fire = async (run: () => void) => { run(); };
  return { g, win, clock, fire, realFired, cleared };
}
type T = (cb: () => void, ms?: number) => unknown;

describe('fake clock', () => {
  it('starts at the fixed epoch and moves only on advance', async () => {
    const { g, clock, fire } = setup();
    expect((g.Date as DateConstructor).now()).toBe(FAKE_EPOCH);
    expect(new (g.Date as DateConstructor)().getTime()).toBe(FAKE_EPOCH);
    expect((g.performance as { now(): number }).now()).toBe(0);
    await clock.advance(250, fire);
    expect((g.Date as DateConstructor).now()).toBe(FAKE_EPOCH + 250);
    expect((g.performance as { now(): number }).now()).toBe(250);
    expect(new (g.Date as DateConstructor)(0).getTime()).toBe(0);
  });

  it('runs due timers in time order, ties by creation order, with time set to each timer', async () => {
    const { g, clock, fire } = setup();
    const log: string[] = [];
    const st = g.setTimeout as T;
    const now = () => (g.Date as DateConstructor).now() - FAKE_EPOCH;
    st(() => log.push('b@' + now()), 200);
    st(() => log.push('a@' + now()), 100);
    st(() => log.push('c@' + now()), 200);
    st(() => log.push('late@' + now()), 301);
    await clock.advance(300, fire);
    expect(log).toEqual(['a@100', 'b@200', 'c@200']);
    await clock.advance(1, fire);
    expect(log.at(-1)).toBe('late@301');
  });

  it('intervals repeat; clearInterval and clearTimeout cancel; nested timers fire within the same advance', async () => {
    const { g, clock, fire } = setup();
    const log: number[] = [];
    const id = (g.setInterval as T)(() => log.push(log.length), 1000);
    await clock.advance(3500, fire);
    expect(log).toEqual([0, 1, 2]);
    (g.clearInterval as (i: unknown) => void)(id);
    await clock.advance(5000, fire);
    expect(log).toHaveLength(3);
    const order: string[] = [];
    (g.setTimeout as T)(() => { order.push('outer'); (g.setTimeout as T)(() => order.push('inner'), 10); }, 10);
    const cancelled = (g.setTimeout as T)(() => order.push('never'), 15);
    (g.clearTimeout as (i: unknown) => void)(cancelled);
    await clock.advance(20, fire);
    expect(order).toEqual(['outer', 'inner']);
  });

  it('timers from framework code stay real; clearing a real id reaches the real clear', async () => {
    const { g, clock, realFired, cleared } = setup(false);
    const cb = () => {};
    const rid = (g.setTimeout as T)(cb, 5);
    expect(realFired).toEqual([cb]);
    expect(clock.pending()).toBe(0);
    (g.clearTimeout as (i: unknown) => void)(rid);
    expect(cleared).toEqual([rid]);
  });

  it('requestAnimationFrame fires at the next 16ms boundary with the fake performance.now', async () => {
    const g: Record<string, unknown> = { Date, performance: { now: () => 0 }, setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} };
    const clock = installFakeClock(g, { performance: { now: () => 0 } }, () => true);
    const seen: number[] = [];
    (g.requestAnimationFrame as (cb: (t: number) => void) => unknown)((t) => seen.push(t));
    await clock.advance(15, async (r) => r());
    expect(seen).toEqual([]);
    await clock.advance(1, async (r) => r());
    expect(seen).toEqual([16]);
  });

  it('a timer that re-arms itself with no delay stops the advance instead of hanging', async () => {
    const { g, clock, fire } = setup();
    const loop = () => { (g.setTimeout as T)(loop, 0); };
    (g.setTimeout as T)(loop, 0);
    const problem = await clock.advance(10, fire);
    expect(problem).toMatch(/stopped after 10000 timer firings/);
  });

  it('reset clears timers and returns to the epoch', async () => {
    const { g, clock, fire } = setup();
    (g.setTimeout as T)(() => {}, 5);
    await clock.advance(1, fire);
    clock.reset();
    expect(clock.pending()).toBe(0);
    expect((g.Date as DateConstructor).now()).toBe(FAKE_EPOCH);
  });
});
