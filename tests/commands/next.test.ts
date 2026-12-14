import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { next } from '../../src/commands/next.js';
import { input, makeUnit, tempProject, type UnitSpec } from './fixture.js';

async function stage(spec: UnitSpec, after?: (dir: string) => void) {
  const repo = tempProject();
  const dir = makeUnit(repo, spec);
  after?.(dir);
  const r = await next(input([dir]));
  expect(r.ok).toBe(true);
  return r.data as { stage: string; command: string; reason: string };
}

describe('next', () => {
  it('no scenarios -> edit scenarios', async () => {
    expect((await stage({ name: 'a', scenarios: [] })).stage).toBe('scenarios');
    expect((await stage({ name: 'a', scenarios: null })).stage).toBe('scenarios');
  });
  it('broken scenarios -> edit scenarios', async () => {
    expect((await stage({ name: 'a', scenarios: ['{not json'] })).stage).toBe('scenarios');
  });
  it('no recording -> record', async () => {
    const d = await stage({ name: 'a' });
    expect(d.stage).toBe('record');
    expect(d.command).toBe('octane-anything record a');
  });
  it('stale recording -> record', async () => {
    const d = await stage({ name: 'a', record: 'stale' });
    expect(d.stage).toBe('record');
    expect(d.reason).toMatch(/stale/);
  });
  it('stub or missing port -> port', async () => {
    expect((await stage({ name: 'a', record: true, port: 'stub' })).stage).toBe('port');
    const d = await stage({ name: 'a', record: true, port: 'missing' });
    expect(d.stage).toBe('port');
    expect(d.reason).toMatch(/TASK\.md/);
  });
  it('no diff, failed diff, outdated diff -> diff', async () => {
    expect((await stage({ name: 'a', record: true })).stage).toBe('diff');
    expect((await stage({ name: 'a', record: true, diff: { result: '1/2', ok: false, min: 5 } })).reason).toMatch(/failed/);
    expect((await stage({ name: 'a', record: true, diff: { result: '2/2', ok: true, min: 5 }, inputsMin: 10 })).stage).toBe('diff');
  });
  it('diff passes, no gate -> gate', async () => {
    const d = await stage({ name: 'a', record: true, diff: { result: '2/2', ok: true, min: 5 } });
    expect(d.stage).toBe('gate');
    expect(d.command).toBe('octane-anything gate a');
  });
  it('gate with known diffs asks for the known-diffs hash', async () => {
    const d = await stage({ name: 'a', record: true, diff: { result: '2/2', ok: true, min: 5 }, knownDiffs: [{ scenario: 'click', at: 0, path: 'focus', reason: 'x' }, { scenario: 'mount', at: 'mount', path: '(root): text', reason: 'y' }] });
    expect(d.command).toBe('octane-anything gate a --accept-known-diffs <sha256 printed by gate>');
  });
  it('failed gate, or passing gate older than inputs -> gate', async () => {
    expect((await stage({ name: 'a', record: true, diff: { result: '2/2', ok: true, min: 5 }, gate: { ok: false, min: 6 } })).stage).toBe('gate');
    expect((await stage({ name: 'a', record: true, diff: { result: '2/2', ok: true, min: 5 }, gate: { ok: true, min: 6 }, inputsMin: 4 })).stage).toBe('report');
    const old = await stage({ name: 'a', record: true, diff: { result: '2/2', ok: true, min: 20 }, gate: { ok: true, min: 6 }, inputsMin: 10 });
    expect(old.stage).toBe('gate');
    expect(old.reason).toMatch(/changed after/);
  });
  it('gate known only from audit.jsonl still counts', async () => {
    const repo = tempProject();
    const dir = makeUnit(repo, { name: 'a', record: true, diff: { result: '2/2', ok: true, min: 5 }, gate: { ok: true, min: 6 } });
    const st = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8'));
    for (const k of ['gateAt', 'gateOk', 'gateSeed', 'gateChecks']) delete st[k];
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(st));
    expect((await next(input([dir]))).data.stage).toBe('report');
  });
  it('report newer than passing gate -> done', async () => {
    const d = await stage({ name: 'a', record: true, diff: { result: '2/2', ok: true, min: 5 }, gate: { ok: true, min: 6 } }, (dir) => {
      fs.mkdirSync(path.join(dir, 'report'));
      fs.writeFileSync(path.join(dir, 'report', 'REPORT.md'), 'x');
    });
    expect(d.stage).toBe('done');
  });
  it('missing <unit> is a usage error', async () => {
    await expect(next(input([]))).rejects.toThrow(/missing/);
  });
});
