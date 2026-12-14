// Number fields typed character by character, and HTML implicit submission.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, ROOT } from './helpers.js';

const SRC = `export function Forms({ onSubmit, onNum }: { onSubmit?: (f: string) => void; onNum?: (v: string) => void }) {
  const sub = (name: string) => (e: { preventDefault(): void }) => { e.preventDefault(); onSubmit?.(name); };
  return (
    <div>
      <input aria-label="Num" type="number" onInput={(e) => onNum?.(e.currentTarget.value)} />
      <form aria-label="A" onSubmit={sub('A')}><input aria-label="A1" /></form>
      <form aria-label="B" onSubmit={sub('B')}><input aria-label="B1" /><input aria-label="B2" /></form>
      <form aria-label="C" onSubmit={sub('C')}><input aria-label="C1" /><input aria-label="C2" /><button>Go C</button></form>
      <form aria-label="D" onSubmit={sub('D')}><input aria-label="D1" /><button disabled>Go D</button></form>
      <form aria-label="E" onSubmit={sub('E')}><textarea aria-label="E1" /></form>
      <form aria-label="F" onSubmit={sub('F')}><input aria-label="F1" onKeyDown={(e) => e.preventDefault()} /></form>
    </div>
  );
}
`;

const enter = (label: string) => ({ name: `enter-${label}`, props: { onSubmit: { $spy: 'onSubmit' } }, steps: [{ do: 'keydown', target: { label }, key: 'Enter' }] });
const num = (text: string) => ({ name: `num-${text}`, props: { onNum: { $spy: 'onNum' } }, steps: [{ do: 'type', target: { label: 'Num' }, text }] });
const CASES = [enter('A1'), enter('B1'), enter('C1'), enter('D1'), enter('E1'), enter('F1'), num('-4'), num('1.5'), num('1e3'), num('1e')];

describe('number typing and implicit submission', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-impl-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module"}');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'Forms.tsx'), SRC);
  const dir = path.join(repo, 'octane-port', 'forms');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name: 'forms', source: 'react', original: { file: 'src/Forms.tsx', export: 'Forms' }, port: { file: 'src/Forms.tsrx', export: 'Forms' } }));
  fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), CASES.map((s) => JSON.stringify(s)).join('\n') + '\n');
  const res = () => new Map(fs.readFileSync(path.join(dir, 'recording.jsonl'), 'utf8').trim().split('\n').slice(1).map((l) => JSON.parse(l)).map((r) => [r.name, r]));
  const submits = (name: string) => res().get(name).observations[1].spies;

  it('records', () => expect(cli(['record', dir]).code).toBe(0));
  it('one field, no button: Enter submits', () => expect(submits('enter-A1')).toEqual([{ name: 'onSubmit', args: ['A'] }]));
  it('two fields, no button: Enter does not submit', () => expect(submits('enter-B1')).toEqual([]));
  it('two fields and a submit button: submits through the button', () => expect(submits('enter-C1')).toEqual([{ name: 'onSubmit', args: ['C'] }]));
  it('disabled default button: does not submit', () => expect(submits('enter-D1')).toEqual([]));
  it('textarea: does not submit', () => expect(submits('enter-E1')).toEqual([]));
  it('prevented keydown: does not submit', () => expect(submits('enter-F1')).toEqual([]));
  const final = (name: string) => res().get(name).observations[1].controls[0].value;
  const calls = (name: string) => res().get(name).observations[1].spies.map((c: { args: string[] }) => c.args[0]);
  it('"-4" keeps the minus sign', () => {
    expect(final('num--4')).toBe('-4');
    expect(calls('num--4')).toEqual(['', '-4']);
  });
  it('"1.5" and "1e3"', () => {
    expect(final('num-1.5')).toBe('1.5');
    expect(final('num-1e3')).toBe('1e3');
  });
  it('an invalid entry leaves the value empty', () => {
    expect(final('num-1e')).toBe('');
  });
});
