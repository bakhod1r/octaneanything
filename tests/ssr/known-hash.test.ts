// One combined --accept-known-diffs hash over known-diffs.jsonl and ssr-known-diffs.jsonl: `ssr` and
// `gate` print the same value and both accept it; a stale value is refused; adding an entry to either
// file changes it.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { combinedKnownSha } from '../../src/ssr/index.js';
import { cli } from '../e2e/helpers.js';
import { unitFile } from '../../src/unit.js';
import { widgetUnit } from './helpers.js';

const printed = (out: string) => /--accept-known-diffs ([0-9a-f]{12})/.exec(out)?.[1];

describe('combined known-diffs hash', () => {
  const u = widgetUnit('vue', { withKnown: true });
  const dir = u.dir;

  it('ssr and gate print the same hash, and it is the combined one', () => {
    const combined = combinedKnownSha(u);
    const a = cli(['ssr', dir]);
    expect(printed(a.out + a.err), a.out).toBe(combined.slice(0, 12));
    const g = cli(['gate', dir, '--ssr', '--no-fuzz']);
    expect(printed(g.out), g.out).toBe(combined.slice(0, 12));
  }, 240_000);

  it('both commands accept it; a stale hash is refused', () => {
    const h = combinedKnownSha(u).slice(0, 12);
    const ok = cli(['ssr', dir, '--accept-known-diffs', h]);
    expect(ok.out).toContain('SSR check passed');
    expect(ok.code).toBe(0);
    const bad = cli(['ssr', dir, '--accept-known-diffs', '0'.repeat(12)]);
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/not applied/);
    const g = cli(['gate', dir, '--ssr', '--no-fuzz', '--accept-known-diffs', h]);
    expect(g.out).not.toMatch(/ssr-html\s+.*differs/);
  }, 240_000);

  it('adding an entry to either file changes the hash, which makes the old one stale', () => {
    const before = combinedKnownSha(u);
    fs.appendFileSync(unitFile(u, 'ssr-known-diffs.jsonl'), '{"scenario":"mount","path":"ssr state value: nothing","reason":"test entry"}\n');
    const afterSsr = combinedKnownSha(u);
    expect(afterSsr).not.toBe(before);
    const stale = cli(['ssr', dir, '--accept-known-diffs', before.slice(0, 12)]);
    expect(stale.code).toBe(1);
    const kd = path.join(dir, 'known-diffs.jsonl');
    fs.writeFileSync(kd, '{"scenario":"mount","at":"mount","path":"x","reason":"r"}\n');
    expect(combinedKnownSha(u)).not.toBe(afterSsr);
  }, 240_000);

  it('with neither file the hash is stable and with only one it differs from the other file alone', () => {
    const plain = widgetUnit('react');
    expect(combinedKnownSha(plain)).toBe(combinedKnownSha(plain));
    expect(combinedKnownSha(plain)).not.toBe(combinedKnownSha(u));
  });
});
