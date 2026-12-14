// Every test (and every child process it spawns) gets one private temp root instead of the shared OS temp dir,
// and the whole root is removed when the run ends, so a run never leaves scratch dirs behind.
// The fixture cache (npm-installed fixture packages) is deliberately kept outside the root so it survives between runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let root = '';

export function setup(): void {
  const real = fs.realpathSync(os.tmpdir()); // resolve symlinks (macOS /var -> /private/var): code compares realpaths
  process.env.OCTANE_ANYTHING_FIXTURE_CACHE ??= path.join(real, 'octane-anything-fixture-cache');
  root = fs.realpathSync(fs.mkdtempSync(path.join(real, 'oa-test-run-')));
  process.env.TMPDIR = root;
}

export function teardown(): void {
  if (root) fs.rmSync(root, { recursive: true, force: true });
}
