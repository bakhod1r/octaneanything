// Regression tests for the red-team findings: each planted wrong port used to
// pass the default gate. Fixtures in tests/fixtures/rt.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, rtRepo } from './helpers.js';

const click = (name?: string) => ({ do: 'click', target: name ? { role: 'button', name } : { role: 'button' } });
const UNITS = [
  { name: 'portal', exp: 'P', scenarios: [{ name: 'm', props: {}, steps: [click('Toggle')] }] },
  { name: 'cls', exp: 'C', scenarios: [{ name: 'm', props: {}, steps: [click('T')] }] },
  { name: 'ws2', exp: 'W', scenarios: [{ name: 'm', props: {}, steps: [click('Add')] }] },
  { name: 'indet', exp: 'I', scenarios: [{ name: 'm', props: {}, steps: [{ do: 'focus', target: { role: 'checkbox' } }] }] },
  { name: 'noprop', exp: 'Counter', scenarios: [{ name: 'mount', props: {} }, { name: 'clicks', props: {}, steps: [click('Count: 0'), click('Reset')] }] },
  { name: 'deep', exp: 'D', scenarios: [{ name: 'm', props: {}, steps: [click('Inc'), click('Inc')] }] },
  { name: 'noop', exp: 'Counter', scenarios: [{ name: 's', props: { start: 1 }, steps: [click('Count: 1'), click('Reset counter')] }] },
  { name: 'imp1', exp: 'X', scenarios: [{ name: 'm', props: {}, steps: [click()] }] },
  { name: 'imp2', exp: 'X', scenarios: [{ name: 'm', props: {}, steps: [click()] }] },
  { name: 'helper', exp: 'H', scenarios: [{ name: 'm', props: {}, steps: [click()] }] },
  { name: 'leak', exp: 'L', scenarios: [{ name: 'm', props: {}, steps: [click()] }] },
  { name: 'negz', exp: 'Z', scenarios: [{ name: 'm', props: { onPick: { $spy: 'onPick' } }, steps: [click()] }] },
];

const unit = (repo: string, n: string) => path.join(repo, 'octane-port', `rt-${n}`);
type Check = { name: string; status: string; reason: string };

describe('red-team regressions', () => {
  const repo = rtRepo(UNITS);
  const gate = (n: string, extra: string[] = []) => {
    const r = cli(['gate', unit(repo, n), '--seed', '5', '--json', ...extra]);
    const j = r.json() as { outcome: string; checks: Check[] };
    return { code: r.code, outcome: j.outcome, check: (name: string) => j.checks.find((c) => c.name === name) };
  };
  const recordOk = (n: string) => expect(cli(['record', unit(repo, n)]).code).toBe(0);

  it('1. content portaled into document.body is observed', () => {
    recordOk('portal');
    const r = cli(['diff', unit(repo, 'portal')]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('(outside the component)');
  });
  it('2. an author class named svelte-* is not stripped on a React unit', () => {
    recordOk('cls');
    expect(cli(['diff', unit(repo, 'cls')]).out).toContain('attribute class');
  });
  it('3. a space between inline elements is compared', () => {
    recordOk('ws2');
    expect(cli(['diff', unit(repo, 'ws2')]).out).toMatch(/text: expected/);
  });
  it('4. indeterminate is compared', () => {
    recordOk('indet');
    expect(cli(['diff', unit(repo, 'indet')]).out).toContain('indeterminate');
  });
  it('5. declared props that no scenario sets fail the quality check', () => {
    recordOk('noprop');
    const g = gate('noprop');
    expect(g.outcome).toBe('fail');
    expect(g.check('quality')!.reason).toMatch(/no scenario sets: start, step, label/);
  });
  it('6. held-out fuzz reaches deep state (a port that stops at 7)', () => {
    recordOk('deep');
    expect(cli(['diff', unit(repo, 'deep')]).code).toBe(0);
    const g = gate('deep');
    expect(g.check('held-out')!.status).toBe('fail');
  });
  it('6b/7. too few held-out cases or --no-fuzz is "not verified", never a pass', () => {
    recordOk('helper');
    const r = cli(['gate', unit(repo, 'deep'), '--seed', '5', '--fresh', '1', '--perturbed', '0']);
    expect(r.out).toMatch(/Not verified|Gate failed/);
    expect(r.out).not.toContain('Gate passed.');
    expect(r.code).toBe(1);
  });
  it('8. an edited recording is detected', () => {
    recordOk('cls');
    const f = path.join(unit(repo, 'cls'), 'recording.jsonl');
    const lines = fs.readFileSync(f, 'utf8').split('\n');
    lines[1] = lines[1]!.replace('svelte-idle', 'tampered');
    fs.writeFileSync(f, lines.join('\n'));
    expect(gate('cls', ['--no-fuzz']).check('recording')!.reason).toMatch(/edited after it was recorded/);
  });
  it('9. a changed helper the original imports makes the recording stale', () => {
    recordOk('helper');
    fs.appendFileSync(path.join(repo, 'demo', 'rt', 'fmt.ts'), '// changed\n');
    expect(gate('helper', ['--no-fuzz']).check('recording')!.reason).toMatch(/demo\/rt\/fmt\.ts/);
  });
  it('10. known differences need a path and do not hide later differences', () => {
    recordOk('ws2');
    const dir = unit(repo, 'ws2');
    fs.writeFileSync(path.join(dir, 'known-diffs.jsonl'), '{"scenario":"m","at":"mount","reason":"no path"}\n');
    expect(gate('ws2', ['--no-fuzz']).check('known-diffs')!.reason).toMatch(/needs "path"/);
    fs.writeFileSync(path.join(dir, 'known-diffs.jsonl'), '{"scenario":"m","at":"mount","path":"div > p: text","reason":"space"}\n');
    const r = cli(['diff', dir]);
    // The mount difference is accepted; the same difference after the click is not.
    expect(r.out).toMatch(/accepted from known-diffs/);
    expect(r.out).toMatch(/after step 0/);
    fs.unlinkSync(path.join(dir, 'known-diffs.jsonl'));
  });
  it('11. record refuses a step whose target the original does not have, and lists candidates', () => {
    const r = cli(['record', unit(repo, 'noop')]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/no element matches role=button name="Reset counter"/);
    expect(r.out).toMatch(/could have matched: .*name="Reset"/);
  });
  it('12. leftover imports: static through a helper (with the chain) and computed at run time', () => {
    recordOk('imp1');
    const g1 = gate('imp1', ['--no-fuzz']);
    expect(g1.check('imports')!.reason).toMatch(/react from demo\/rt\/imp1\.tsrx -> demo\/rt\/shim\.ts/);
    recordOk('imp2');
    const g2 = gate('imp2', ['--no-fuzz']);
    expect(g2.check('runtime-imports')!.reason).toMatch(/tried to import "react"/);
  });
  it('timers left running after unmount are compared', () => {
    recordOk('leak');
    expect(cli(['diff', unit(repo, 'leak')]).out).toContain('timers pending after unmount: expected 0, got 1');
  });
  it('-0 and 0 differ in spy arguments', () => {
    recordOk('negz');
    expect(cli(['diff', unit(repo, 'negz')]).out).toMatch(/spy call 0/);
  });
});
