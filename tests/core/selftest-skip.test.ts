// selftest's skip line for solid2: solid-js 2 lives in demo/solid2-counter/node_modules, which gate
// resolves (nearest node_modules) but selftest does not look in unless given --project.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { notInstalledReason } from '../../src/selftest/index.js';
import { ROOT } from '../e2e/helpers.js';

const solid2 = { source: 'solid2' as const, needs: ['@solidjs/web', 'octane'] };

describe('selftest skip reason', () => {
  it('names the exact command for solid2, whether or not the nested install exists', () => {
    const r = notInstalledReason(solid2, ROOT, ['@solidjs/web']);
    expect(r).toContain('selftest --source solid2 --project demo/solid2-counter');
    expect(r).toContain(`not installed in ${ROOT}: @solidjs/web`);
  });

  it('says the nested install exists (and why gate can pass) when it does', () => {
    const nested = path.join(ROOT, 'demo', 'solid2-counter', 'node_modules', '@solidjs', 'web');
    if (!fs.existsSync(nested)) return; // npm run setup:solid2 not run here
    expect(notInstalledReason({ source: 'solid2', needs: ['@solidjs/web'] }, ROOT, ['@solidjs/web'])).toMatch(/installed in the nested project .*solid2-counter.*gate solid2-counter. can pass/);
  });

  it('other sources keep the plain message', () => {
    expect(notInstalledReason({ source: 'preact', needs: ['preact'] }, '/p', ['preact'])).toBe('not installed in /p: preact');
  });
});
