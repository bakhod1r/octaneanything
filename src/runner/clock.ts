// Deterministic fake clock for the runner child. Installed before the bundle loads.
//
// What is faked: setTimeout/setInterval/clearTimeout/clearInterval/requestAnimationFrame/
// cancelAnimationFrame called by the unit's own code AND by libraries in node_modules (Radix, floating-ui...)
// (decided by `isOwnCaller`, see createTimerCallerChecker), plus
// Date.now / new Date() / performance.now for every caller. Time starts at a fixed epoch and
// moves only when `advance` runs, except that settle drains zero-delay timers and one frame (`drain`).
// Timers the UI framework runtime (react, react-dom, scheduler, octane, vue, svelte, solid-js, @angular/*, zone.js, preact) or the adapter schedules for itself (Vue/Svelte settle,
// Suspense throttles, schedulers) stay real, so settle works unchanged and the same on every
// adapter; the clock is therefore never something a framework waits on.
export const FAKE_EPOCH = Date.UTC(2026, 0, 1, 0, 0, 0);
const FRAME_MS = 16;
const MAX_FIRES = 10_000;

interface Timer {
  id: number;
  at: number;
  seq: number;
  cb: (...a: unknown[]) => unknown;
  args: unknown[];
  every?: number;
  frame?: boolean;
}

export interface FakeClock {
  now(): number;
  /** Fire due timers in order up to now+ms. `fire` runs one callback (inside the framework's act + settle). */
  advance(ms: number, fire: (run: () => void) => Promise<void>): Promise<string | undefined>;
  /**
   * Settle-time drain, time does not move: fire timers due at the current fake time (delay 0,
   * repeatedly, so setTimeout(0) chains finish), then the animation-frame callbacks queued so far
   * (one frame: frames they queue wait for the next step), then timers those made due. Nonzero
   * timers and later frames stay pending until an `advance` step.
   */
  drain(fire: (run: () => void) => Promise<void>): Promise<string | undefined>;
  pending(): number;
  reset(): void;
}

type G = Record<string, unknown>;

export function installFakeClock(g: G, win: G, isOwnCaller: () => boolean): FakeClock {
  const RealDate = g.Date as DateConstructor;
  const timers = new Map<number, Timer>();
  let t = FAKE_EPOCH;
  let nextId = 1_000_000;
  let seq = 0;
  const real = {
    setTimeout: g.setTimeout as (...a: unknown[]) => unknown,
    clearTimeout: g.clearTimeout as (id: unknown) => void,
    setInterval: g.setInterval as (...a: unknown[]) => unknown,
    clearInterval: g.clearInterval as (id: unknown) => void,
    raf: g.requestAnimationFrame as ((cb: unknown) => unknown) | undefined,
    caf: g.cancelAnimationFrame as ((id: unknown) => void) | undefined,
  };
  const isFake = (id: unknown) => typeof id === 'number' && timers.has(id);
  const delayOf = (d: unknown, min: number) => Math.max(min, Number.isFinite(Number(d)) ? Math.floor(Number(d)) : 0);

  const fakeSetTimeout = function (cb: unknown, d?: unknown, ...args: unknown[]) {
    if (typeof cb !== 'function' || !isOwnCaller()) return real.setTimeout.call(g, cb, d, ...args);
    const id = nextId++;
    timers.set(id, { id, at: t + delayOf(d, 0), seq: seq++, cb: cb as Timer['cb'], args });
    return id;
  };
  const fakeSetInterval = function (cb: unknown, d?: unknown, ...args: unknown[]) {
    if (typeof cb !== 'function' || !isOwnCaller()) return real.setInterval.call(g, cb, d, ...args);
    const id = nextId++;
    const every = delayOf(d, 1);
    timers.set(id, { id, at: t + every, seq: seq++, cb: cb as Timer['cb'], args, every });
    return id;
  };
  const fakeClear = (realClear: (id: unknown) => void) =>
    function (id?: unknown) {
      if (isFake(id)) timers.delete(id as number);
      else if (id !== undefined && id !== null) realClear.call(g, id);
    };
  const fakeRaf = function (cb: unknown) {
    if (typeof cb !== 'function' || !real.raf || !isOwnCaller()) return real.raf ? real.raf.call(g, cb) : undefined;
    const id = nextId++;
    timers.set(id, { id, at: (Math.floor(t / FRAME_MS) + 1) * FRAME_MS, seq: seq++, cb: cb as Timer['cb'], args: [], frame: true });
    return id;
  };
  const fakeCaf = function (id?: unknown) {
    if (isFake(id)) timers.delete(id as number);
    else if (real.caf && id !== undefined) real.caf.call(g, id);
  };

  // Date: Date.now() and new Date() read the fake time; everything else is the real Date.
  class FakeDate extends RealDate {
    constructor(...a: unknown[]) {
      if (a.length === 0) super(t);
      else super(...(a as [number]));
    }
    static now(): number {
      return t;
    }
  }
  const perfNow = () => t - FAKE_EPOCH;

  const set = (target: G, k: string, v: unknown) => {
    try {
      Object.defineProperty(target, k, { value: v, configurable: true, writable: true });
    } catch { /* keep */ }
  };
  for (const target of [g, win]) {
    set(target, 'setTimeout', fakeSetTimeout);
    set(target, 'setInterval', fakeSetInterval);
    set(target, 'clearTimeout', fakeClear(real.clearTimeout));
    set(target, 'clearInterval', fakeClear(real.clearInterval));
    if (real.raf) { set(target, 'requestAnimationFrame', fakeRaf); set(target, 'cancelAnimationFrame', fakeCaf); }
    set(target, 'Date', FakeDate);
  }
  for (const p of [g.performance, win.performance] as (G | undefined)[]) {
    if (p) set(p, 'now', perfNow);
  }

  return {
    now: () => t,
    pending: () => timers.size,
    reset() {
      timers.clear();
      t = FAKE_EPOCH;
    },
    async drain(fire) {
      let fires = 0;
      const due = async (): Promise<string | undefined> => {
        for (;;) {
          let next: Timer | undefined;
          for (const x of timers.values()) {
            if (!x.frame && x.at <= t && (!next || x.at < next.at || (x.at === next.at && x.seq < next.seq))) next = x;
          }
          if (!next) return undefined;
          if (++fires > MAX_FIRES) return `octane-anything: settle stopped after ${MAX_FIRES} zero-delay timer firings (a timer that re-arms itself with no delay?)`;
          if (next.every !== undefined) { next.at = t + next.every; next.seq = seq++; }
          else timers.delete(next.id);
          const n = next;
          await fire(() => { n.cb(...n.args); });
        }
      };
      const p1 = await due();
      if (p1) return p1;
      const frames = [...timers.values()].filter((x) => x.frame).sort((a, b) => a.seq - b.seq);
      for (const f of frames) {
        if (!timers.has(f.id)) continue; // cancelled by an earlier callback
        timers.delete(f.id);
        await fire(() => { f.cb(perfNow()); });
      }
      return due();
    },
    async advance(ms, fire) {
      const target = t + Math.max(0, ms);
      let fires = 0;
      let problem: string | undefined;
      for (;;) {
        let next: Timer | undefined;
        for (const x of timers.values()) {
          if (x.at <= target && (!next || x.at < next.at || (x.at === next.at && x.seq < next.seq))) next = x;
        }
        if (!next) break;
        if (++fires > MAX_FIRES) {
          problem = `octane-anything: advance ${ms}ms stopped after ${MAX_FIRES} timer firings (a timer that re-arms itself with no delay?)`;
          break;
        }
        t = Math.max(t, next.at);
        if (next.every !== undefined) { next.at = t + next.every; next.seq = seq++; }
        else timers.delete(next.id);
        const arg = next.frame ? [perfNow()] : next.args;
        await fire(() => { next!.cb(...arg); });
      }
      t = problem ? t : target;
      await fire(() => {});
      return problem;
    },
  };
}
