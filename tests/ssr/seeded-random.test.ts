// "random": "seeded" in the SSR check (server render and hydrate child) and in bench.
import { describe, expect, it } from 'vitest';
import { ssrCheck } from '../../src/ssr/index.js';
import { makeUnit } from './helpers.js';

const original = `export function Rand() {
  return <p className={'r-' + Math.random().toString(36).slice(2, 8)}>{crypto.randomUUID().slice(0, 8)}</p>;
}
`;
const port = `export function Rand() @{
  <p class={'r-' + Math.random().toString(36).slice(2, 8)}>{crypto.randomUUID().slice(0, 8)}</p>
}
`;
const scenarios = [{ name: 'a', props: {}, steps: [] }, { name: 'b', props: {}, steps: [] }];
const make = (unit: Record<string, unknown>) =>
  makeUnit({ source: 'react', files: { 'Rand.tsx': original, 'Rand.tsrx': port }, original: { file: 'Rand.tsx', export: 'Rand' }, port: { file: 'Rand.tsrx', export: 'Rand' }, scenarios, unit });

describe('"random": "seeded"', () => {
  it('SSR: server HTML of both sides and the hydrated port draw the same values', async () => {
    const r = await ssrCheck(make({ ssr: true, random: 'seeded' }));
    for (const s of r.scenarios) {
      expect(s.serverHtml, JSON.stringify(s.serverHtml)).toMatchObject({ status: 'pass' });
      expect(s.hydration, JSON.stringify(s.hydration)).toMatchObject({ status: 'pass' });
      expect(s.behavior, JSON.stringify(s.behavior)).toMatchObject({ status: 'pass' });
    }
  }, 120_000);

  it('SSR without it: the server HTML differs (the values are real random)', async () => {
    const r = await ssrCheck(make({ ssr: true }));
    expect(r.scenarios[0]!.serverHtml.status).toBe('fail');
  }, 120_000);
});
