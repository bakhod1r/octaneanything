// Steps behave as a browser does for what a user can enter, and for focus/submit.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, ROOT } from './helpers.js';

const FIELDS = `import { useState } from 'react';
export function Fields({ onSubmit }: { onSubmit?: () => void }) {
  const [log, setLog] = useState<string[]>([]);
  const note = (s: string) => setLog((l) => [...l, s]);
  return (
    <form aria-label="F" onSubmit={(e) => { e.preventDefault(); onSubmit?.(); }}>
      <input aria-label="Short" maxLength={3} onInput={() => note('short')} />
      <input aria-label="Fixed" readOnly defaultValue="ro" onInput={() => note('fixed')} />
      <input aria-label="Num" type="number" onInput={() => note('num')} />
      <input aria-label="Off" disabled onInput={() => note('off')} />
      <input aria-label="Box" type="checkbox" />
      <select aria-label="Pick"><option>a</option><option>b</option></select>
      <input aria-label="Empty" onInput={() => note('empty')} />
      <button type="button">Other</button>
      <p>{log.join(',')}</p>
    </form>
  );
}
`;

function setup(scenarios: object[]): { dir: string; rec: () => { observations: { controls: { path: string; value?: string; checked?: boolean }[]; focus: string | null; dom: unknown; spies: unknown[]; submitPrevented?: boolean }[] }[] } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-steps-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module"}');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'Fields.tsx'), FIELDS);
  const dir = path.join(repo, 'octane-port', 'fields');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name: 'fields', source: 'react', original: { file: 'src/Fields.tsx', export: 'Fields' }, port: { file: 'src/Fields.tsrx', export: 'Fields' } }));
  fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), scenarios.map((s) => JSON.stringify(s)).join('\n') + '\n');
  return {
    dir,
    rec: () => fs.readFileSync(path.join(dir, 'recording.jsonl'), 'utf8').trim().split('\n').slice(1).map((l) => JSON.parse(l)),
  };
}

const type = (label: string, text: string) => ({ do: 'type', target: { label }, text });
const value = (o: { controls: { path: string; value?: string; checked?: boolean }[] }, i: number) => o.controls[i];

describe('browser-like steps', () => {
  const u = setup([
    { name: 'constraints', props: {}, steps: [type('Short', 'abcdef'), type('Fixed', 'xy'), type('Num', '1a2'), type('Off', 'zz'), type('Box', 'x'), type('Pick', 'b')] },
    { name: 'clear-empty', props: {}, steps: [{ do: 'clear', target: { label: 'Empty' } }] },
    { name: 'click-focuses', props: {}, steps: [{ do: 'click', target: { role: 'button', name: 'Other' } }] },
    { name: 'enter-submits', props: { onSubmit: { $spy: 'onSubmit' } }, steps: [type('Empty', 'q'), { do: 'keydown', target: { label: 'Empty' }, key: 'Enter' }] },
  ]);
  it('records', () => {
    expect(cli(['record', u.dir]).code).toBe(0);
  });
  it('maxlength stops typing at the limit', () => {
    const o = u.rec()[0]!.observations;
    expect(value(o[1]!, 0)!.value).toBe('abc');
  });
  it('a read-only field does not change and fires no input', () => {
    const o = u.rec()[0]!.observations;
    expect(value(o[2]!, 1)!.value).toBe('ro');
    expect(JSON.stringify(o[2]!.dom)).not.toContain('fixed');
  });
  it('a number field rejects non-numeric characters', () => {
    const o = u.rec()[0]!.observations;
    expect(value(o[3]!, 2)!.value).toBe('12');
  });
  it('a disabled field cannot be typed into', () => {
    const o = u.rec()[0]!.observations;
    expect(value(o[4]!, 3)!.value).toBe('');
    expect(JSON.stringify(o[4]!.dom)).not.toContain('off');
  });
  it('a checkbox and a select are not typeable', () => {
    const o = u.rec()[0]!.observations;
    expect(value(o[5]!, 4)!.checked).toBe(false);
    expect(o[6]!.controls.find((c) => c.path.startsWith('form > select'))!.value).toBe('a');
  });
  it('clearing an empty field fires no input event', () => {
    const o = u.rec()[1]!.observations;
    expect(JSON.stringify(o[1]!.dom)).not.toContain('empty');
  });
  it('a click moves focus to a focusable element', () => {
    expect(u.rec()[2]!.observations[1]!.focus).toBe('form > button');
  });
  it('Enter does not submit a form with several fields and no submit button (HTML implicit submission)', () => {
    const o = u.rec()[3]!.observations;
    expect(o[2]!.spies).toEqual([]);
  });
});
