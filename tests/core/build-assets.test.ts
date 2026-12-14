import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('build assets', () => {
  it('ships the from-tests recorder runtime in dist', () => {
    expect(fs.existsSync(path.resolve('dist/from-tests/runtime/recorder.cjs'))).toBe(true);
  });
});
