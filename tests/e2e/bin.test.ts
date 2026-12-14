// The CLI must run when invoked through npm's .bin symlink, and from a path with spaces.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLI } from './helpers.js';

describe('bin entry', () => {
  it('runs through a symlink in a folder whose path has spaces', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa bin with spaces-'));
    const link = path.join(dir, 'octane-anything');
    fs.symlinkSync(CLI, link);
    const r = spawnSync(process.execPath, [link, '--help'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Usage: octane-anything');
    const v = spawnSync(process.execPath, [link, 'selftest', '--bogus'], { encoding: 'utf8' });
    expect(v.status).not.toBe(0);
    expect(v.stdout + v.stderr).toMatch(/bogus/);
  });
});
