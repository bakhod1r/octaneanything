// The tool removes its own temp dirs when a command ends, on success and on failure.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { CLI, ROOT, demoRepo } from './helpers.js';

const PREFIX = /^(oa-|octane-anything-)(?!fixture-cache)/;
const priv = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-leakcheck-'));
const repos: string[] = [];

afterAll(() => {
  for (const r of repos) fs.rmSync(r, { recursive: true, force: true });
  fs.rmSync(priv, { recursive: true, force: true });
});

const toolDirs = () => fs.readdirSync(priv).filter((n) => PREFIX.test(n));

function run(repo: string, args: string[]): number {
  return spawnSync(process.execPath, [CLI, ...args, '--project', repo], { cwd: repo, encoding: 'utf8', timeout: 280_000, env: { ...process.env, TMPDIR: priv } }).status ?? -1;
}

describe('temp dirs', () => {
  it('commands leave no tool-prefixed dirs in the OS temp dir', () => {
    expect(os.tmpdir()).not.toBe(priv); // this process keeps its own TMPDIR; the children get priv
    const repo = demoRepo(['counter', 'ssr-react-widget']);
    repos.push(repo);
    const before = toolDirs().length;
    const codes = [
      run(repo, ['record', 'counter']),
      run(repo, ['diff', 'counter']),
      run(repo, ['gate', 'counter', '--seed', '2026']),
      run(repo, ['ssr', 'ssr-react-widget']),
      run(repo, ['confidence', 'counter', '--max', '3']),
      run(repo, ['bench', 'counter']),
      run(repo, ['diff', 'no-such-unit']), // error path
    ];
    expect(codes.slice(0, 2)).toEqual([0, 0]);
    expect(toolDirs().length).toBe(before);
    expect(ROOT).toBeTruthy();
  });
});
