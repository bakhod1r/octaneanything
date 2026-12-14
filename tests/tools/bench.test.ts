import { describe, expect, it } from 'vitest';
import { buildBenchReport, compare, DISCLAIMER, formatBench, stats, type SizeResult, type TimingSamples } from '../../src/commands/bench.js';

const size: SizeResult = { excluded: { minified: 100, gzip: 80 }, included: { minified: 1000, gzip: 400 } };
const t = (mount: number[], update: number[]): TimingSamples => ({ mount, update, steps: 4, mounts: 2, errors: 0 });

describe('bench', () => {
  it('stats: median and p10/p90', () => {
    expect(stats([5, 1, 3, 2, 4])).toEqual({ n: 5, median: 3, min: 1, max: 5, p10: 1.4, p90: 4.6 });
    expect(stats([])).toBeNull();
  });

  it('verdict suppressed when spreads overlap', () => {
    const a = stats([10, 11, 12, 13, 14])!;
    const b = stats([12, 13, 14, 15, 16])!;
    expect(compare(a, b).kind).toBe('none');
    const fast = stats([1, 1.1, 1.2, 1.3, 1.4])!;
    expect(compare(a, fast).kind).toBe('faster');
    expect(compare(fast, a).kind).toBe('slower');
  });

  it('no verdict from too few samples or a noisy side', () => {
    const a = stats([10])!;
    const fast = stats([1])!;
    expect(compare(a, fast)).toMatchObject({ kind: 'none', reason: expect.stringMatching(/too few samples: 1 per side, at least 5/) });
    const four = (x: number) => stats([x, x, x, x])!;
    expect(compare(four(10), four(1)).kind).toBe('none');
    const noisy = stats([1, 1, 1, 30, 40])!;
    expect(compare(noisy, stats([100, 101, 102, 103, 104])!)).toMatchObject({ kind: 'none', reason: expect.stringMatching(/too noisy/) });
    expect(compare(stats([10, 11, 12, 13, 14])!, stats([1, 1.1, 1.2, 1.3, 1.4])!).kind).toBe('faster');
  });

  it('report has every field, deterministic structure, and the disclaimer', () => {
    const r = buildBenchReport('u', 5, 2, { original: size, port: size }, { original: t([1, 2, 3, 4, 5], [1, 2, 3, 4, 5]), port: t([2, 3, 4, 5, 6], [9, 9, 9, 9, 9]) });
    const r2 = buildBenchReport('u', 5, 2, { original: size, port: size }, { original: t([5, 4, 3, 2, 1], [1, 2, 3, 4, 5]), port: t([2, 3, 4, 5, 6], [9, 9, 9, 9, 9]) });
    const keys = (o: unknown): unknown => (o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, keys(v)])) : typeof o);
    expect(keys(r)).toEqual(keys(r2));
    expect(r.disclaimer).toBe(DISCLAIMER);
    expect(r.verdict.mount.kind).toBe('none');
    expect(r.verdict.update.kind).toBe('slower');
    const timing = r.original.timing as Exclude<typeof r.original.timing, { error: string }>;
    expect(timing.mountMs!.median).toBe(3);
    expect(timing.perStepMs!.median).toBe(0.75);
    const text = formatBench(r);
    expect(text).toContain('jsdom timings are not browser performance');
    expect(text).toMatch(/mount:\s+no verdict/);
  });

  it('a side that failed is reported, never compared', () => {
    const r = buildBenchReport('u', 5, 2, { original: size, port: { excluded: { error: 'x' }, included: { error: 'y' } } }, { original: t([1], [1]), port: { error: 'could not bundle' } });
    expect(r.verdict.mount).toEqual({ kind: 'none', reason: 'not measured on both sides' });
    expect(formatBench(r)).toContain('port: not measured (could not bundle)');
  });
});
