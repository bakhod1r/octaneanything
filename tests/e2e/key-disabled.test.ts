// A key step aimed at a disabled control sends nothing: a browser cannot focus it, so no key reaches it.
// Found by a Radix Tabs trial: the original's roving-focus handler (no disabled check) moved focus on
// End over a disabled tab, the port's guarded handler did not; unreachable for a user.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, ROOT } from './helpers.js';

const ORIG = `export function Keys({ onKey }: { onKey?: (k: string) => void }) {
  return (
    <div>
      <button disabled onKeyDown={(e) => onKey?.('disabled:' + e.key)}>Off</button>
      <button onKeyDown={(e) => onKey?.('on:' + e.key)}>On</button>
    </div>
  );
}
`;

describe('keys on a disabled control', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-keydis-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module","private":true}');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'Keys.tsx'), ORIG);
  const dir = path.join(repo, 'octane-port', 'keys');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name: 'keys', source: 'react', original: { file: 'src/Keys.tsx', export: 'Keys' }, port: { file: 'src/Keys.tsrx', export: 'Keys' } }));
  const sc = [
    { name: 'off', props: { onKey: { $spy: 'onKey' } }, steps: [{ do: 'keydown', target: { role: 'button', name: 'Off' }, key: 'End' }] },
    { name: 'on', props: { onKey: { $spy: 'onKey' } }, steps: [{ do: 'keydown', target: { role: 'button', name: 'On' }, key: 'End' }] },
  ];
  fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), sc.map((s) => JSON.stringify(s)).join('\n') + '\n');

  it('records no spy call for the disabled target, one for the enabled', () => {
    expect(cli(['record', dir]).code).toBe(0);
    const rows = fs.readFileSync(path.join(dir, 'recording.jsonl'), 'utf8').trim().split('\n').slice(1).map((l) => JSON.parse(l));
    const spies = (n: string) => rows.find((r) => r.name === n).observations[1].spies;
    expect(spies('off')).toEqual([]);
    expect(spies('on')).toEqual([{ name: 'onKey', args: ['on:End'] }]);
  }, 120_000);
});
