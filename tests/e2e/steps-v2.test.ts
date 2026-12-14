// New steps (tab, modifiers, paste, upload, unhover, waitFor) and targets (placeholder,
// title, alt, value) on a React original and its Octane port (tests/fixtures/v2steps).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, ROOT } from './helpers.js';

const SCENARIOS = [
  { name: 'tab-order', props: {}, steps: [{ do: 'tab' }, { do: 'tab' }, { do: 'tab' }, { do: 'tab' }, { do: 'tab', shift: true }] },
  { name: 'modifiers', props: {}, steps: [{ do: 'click', target: { role: 'button', name: 'Mod' }, shift: true, meta: true }, { do: 'keydown', target: { role: 'button', name: 'Mod' }, key: 'k', ctrl: true }] },
  { name: 'paste', props: {}, steps: [{ do: 'paste', target: { placeholder: 'Paste here' }, text: 'hello\nworld!!' }, { do: 'click', target: { value: 'hellowor' } }] },
  { name: 'upload', props: {}, steps: [{ do: 'upload', target: { label: 'Upload' }, files: [{ name: 'a.txt', type: 'text/plain', text: 'abc' }, { name: 'b.png', type: 'image/png', size: 10 }] }] },
  { name: 'hover', props: {}, steps: [{ do: 'hover', target: { title: 'Help' } }, { do: 'unhover', target: { title: 'Help' } }, { do: 'click', target: { alt: 'Logo' } }] },
  { name: 'wait-for', props: {}, steps: [{ do: 'click', target: { role: 'button', name: 'Load' } }, { do: 'waitFor', text: 'Loaded', timeoutMs: 1000 }] },
];

function setup(port: string): string {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-steps2-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module"}');
  fs.cpSync(path.join(ROOT, 'tests', 'fixtures', 'v2steps'), path.join(repo, 'src'), { recursive: true });
  const dir = path.join(repo, 'octane-port', 'steps');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name: 'steps', source: 'react', original: { file: 'src/Steps.tsx', export: 'Steps' }, port: { file: `src/${port}`, export: 'Steps' } }));
  fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), SCENARIOS.map((s) => JSON.stringify(s)).join('\n') + '\n');
  return dir;
}
type Obs = { dom: unknown; focus: string | null; step?: string; waitTimedOut?: string; missingTarget?: string };
const rec = (dir: string): { name: string; observations: Obs[] }[] =>
  fs.readFileSync(path.join(dir, 'recording.jsonl'), 'utf8').trim().split('\n').slice(1).map((l) => JSON.parse(l));
const last = (o: Obs[]) => JSON.stringify(o[o.length - 1]!.dom);

describe('v2 steps', () => {
  const ok = setup('Steps.tsrx');
  it('records the React original', () => {
    const r = cli(['record', ok]);
    expect(r.code, r.out + r.err).toBe(0);
  });
  it('tab follows tabindex order, skips disabled/hidden/-1, shift goes back', () => {
    const o = rec(ok).find((s) => s.name === 'tab-order')!.observations;
    expect(last(o)).toContain('first,second,third,btn,key:TabS,third');
    expect(o[5]!.step).toBe('shift+tab');
  });
  it('modifiers reach click and key events', () => {
    const o = rec(ok).find((s) => s.name === 'modifiers')!.observations;
    expect(last(o)).toContain('clickSM');
    expect(last(o)).toContain('key:kC');
  });
  it('paste: paste event with clipboard data, newline dropped, maxlength kept; value target', () => {
    const o = rec(ok).find((s) => s.name === 'paste')!.observations;
    expect(last(o)).toContain('paste:hello world!!');
    expect(o[2]!.missingTarget).toBeUndefined();
  });
  it('upload: names, types, sizes', () => {
    expect(last(rec(ok).find((s) => s.name === 'upload')!.observations)).toContain('a.txt/text/plain/3;b.png/image/png/10');
  });
  it('hover/unhover and title/alt targets', () => {
    const o = rec(ok).find((s) => s.name === 'hover')!.observations;
    expect(JSON.stringify(o[1]!.dom)).toContain('Tip');
    expect(JSON.stringify(o[2]!.dom)).not.toContain('Tip');
    expect(last(o)).toContain('logo');
  });
  it('waitFor passes without recording a duration', () => {
    const o = rec(ok).find((s) => s.name === 'wait-for')!.observations;
    expect(o[2]!.waitTimedOut).toBeUndefined();
    expect(last(o)).toContain('Loaded');
  });
  it('the correct Octane port matches', () => {
    const r = cli(['diff', ok]);
    expect(r.code, r.out).toBe(0);
  });
  it('a port wrong in modifiers, paste, upload, unhover and timing is refused per scenario', () => {
    const bad = setup('Wrong.tsrx');
    expect(cli(['record', bad]).code).toBe(0);
    const r = cli(['diff', bad, '--json']);
    expect(r.code).toBe(1);
    const diffs = r.json().differences as { scenario: string; at: unknown }[];
    for (const n of ['modifiers', 'paste', 'upload', 'hover', 'wait-for']) {
      const d = diffs.find((x) => x.scenario === n);
      expect(d && d.at !== 'mount', n).toBe(true);
    }
  });
});
