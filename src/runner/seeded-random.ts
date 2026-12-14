// "random": "seeded": the component's (and its libraries') Math.random, crypto.randomUUID and
// crypto.getRandomValues read seeded PRNG streams (mulberry32) that restart at every scenario, so
// both sides draw the same sequence. The UI framework's own calls keep the real generators.
// Shared by the runner child, the SSR server and hydrate children and bench.

/** Installs the seeded generators on `globalThis` (and `win.crypto`); returns the per-scenario reset. */
export function installSeededRandom(win: unknown, mine: () => boolean): () => void {
  // One mulberry32 stream per API (Math.random, randomUUID, getRandomValues), so the order in which a
  // framework evaluates a component's different random calls does not matter, only the order within one API.
  const stream = (seed: number) => {
    let a = seed;
    return {
      reset: () => { a = seed; },
      next: (): number => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      },
    };
  };
  const mathS = stream(0x2026), uuidS = stream(0x2027), valuesS = stream(0x2028);
  const origRandom = Math.random;
  Math.random = function () { return mine() ? mathS.next() : origRandom.call(Math); };
  for (const c of [globalThis.crypto, (win as { crypto?: Crypto } | undefined)?.crypto]) {
    if (!c) continue;
    const origUuid = c.randomUUID?.bind(c);
    const origGet = c.getRandomValues.bind(c);
    const define = (k: string, v: unknown) => { try { Object.defineProperty(c, k, { value: v, configurable: true, writable: true }); } catch { /* keep */ } };
    define('getRandomValues', (arr: ArrayBufferView) => {
      if (!mine()) return origGet(arr as never);
      const u8 = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      for (let i = 0; i < u8.length; i++) u8[i] = Math.floor(valuesS.next() * 256);
      return arr;
    });
    if (origUuid) define('randomUUID', () => {
      if (!mine()) return origUuid();
      const b = Array.from({ length: 16 }, () => Math.floor(uuidS.next() * 256));
      b[6] = (b[6]! & 0x0f) | 0x40;
      b[8] = (b[8]! & 0x3f) | 0x80;
      const h = b.map((x) => x.toString(16).padStart(2, '0'));
      return `${h.slice(0, 4).join('')}-${h.slice(4, 6).join('')}-${h.slice(6, 8).join('')}-${h.slice(8, 10).join('')}-${h.slice(10).join('')}`;
    });
  }
  return () => { mathS.reset(); uuidS.reset(); valuesS.reset(); };
}
