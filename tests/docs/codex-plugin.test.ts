import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..', '..');

describe('Codex plugin', () => {
  it('has a repo-root manifest whose name and version match package.json', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const manifest = JSON.parse(fs.readFileSync(path.join(root, '.codex-plugin/plugin.json'), 'utf8'));
    expect(manifest.name).toBe(pkg.name);
    expect(manifest.version).toBe(pkg.version);
    expect(manifest.skills).toBe('./skills/');
  });

  it('points at a root skills folder that holds the skill, with no nested copy', () => {
    expect(fs.existsSync(path.join(root, 'skills/octane-anything/SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(root, '.codex-plugin/skills'))).toBe(false);
    expect(fs.existsSync(path.join(root, '.codex-plugin/.codex-plugin'))).toBe(false);
  });

  it('ships in the package', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    expect(pkg.files).toContain('.codex-plugin');
  });
});
