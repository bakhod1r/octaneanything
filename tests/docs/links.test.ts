// Every relative link in the docs resolves to a file in the repository.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from '../e2e/helpers.js';

function docs(): string[] {
  const out = ['README.md', 'CHANGELOG.md'].map((f) => path.join(ROOT, f));
  for (const dir of ['docs', 'skills', 'plugin']) {
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.md')) out.push(p);
      }
    };
    if (fs.existsSync(path.join(ROOT, dir))) walk(path.join(ROOT, dir));
  }
  return out.filter((f) => fs.existsSync(f));
}

describe('documentation links', () => {
  for (const file of docs()) {
    it(path.relative(ROOT, file), () => {
      const text = fs.readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
      const broken: string[] = [];
      for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = m[1]!;
        if (/^(https?:|mailto:|#)/.test(target)) continue;
        const rel = target.split('#')[0]!;
        if (!fs.existsSync(path.resolve(path.dirname(file), rel))) broken.push(target);
      }
      expect(broken).toEqual([]);
    });
  }
});
