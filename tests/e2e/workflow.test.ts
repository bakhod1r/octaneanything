// Multi-unit workflow (parent and child ported one at a time), bridge, CLI hygiene, map.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, ROOT } from './helpers.js';

const CHILD_TSX = `import { useState } from 'react';
export function Child({ label }: { label: string }) {
  const [on, setOn] = useState(false);
  return <li><button onClick={() => setOn(!on)}>{label + (on ? ' (on)' : '')}</button></li>;
}
`;
const CHILD_TSRX = `import { useState } from 'octane';
export function Child({ label }: { label: string }) @{
  const [on, setOn] = useState(false);
  <li><button onClick={() => setOn(!on)}>{label + (on ? ' (on)' : '')}</button></li>
}
`;
const PARENT_TSX = `import { useState } from 'react';
import { Child } from './Child';
export function Parent({ items }: { items: string[] }) {
  const [n, setN] = useState(1);
  return <div><button onClick={() => setN(n + 1)}>{'More ' + n}</button><ul>{items.slice(0, n).map((i) => <Child key={i} label={i} />)}</ul></div>;
}
`;
const PARENT_TSRX = `import { useState } from 'octane';
import { Child } from './Child';
export function Parent({ items }: { items: string[] }) @{
  const [n, setN] = useState(1);
  <div>
    <button onClick={() => setN(n + 1)}>{'More ' + n}</button>
    <ul>
      @for (const i of items.slice(0, n); key i) {
        <Child label={i} />
      }
    </ul>
  </div>
}
`;

function repoWith(files: Record<string, string>): string {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-wf-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module","private":true}');
  for (const [f, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), src);
  }
  return repo;
}

function unit(repo: string, name: string, base: string, scenarios: object[]): string {
  const dir = path.join(repo, 'octane-port', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name, source: 'react', original: { file: `src/${base}.tsx`, export: base }, port: { file: `src/${base}.tsrx`, export: base } }));
  fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), scenarios.map((s) => JSON.stringify(s)).join('\n') + '\n');
  return dir;
}

const PARENT_SC = [{ name: 'more', props: { items: ['a', 'b', 'c'] }, steps: [{ do: 'click', target: { role: 'button', name: 'More 1' } }, { do: 'click', target: { role: 'button', name: 'b' } }] }];
const CHILD_SC = [{ name: 'toggle', props: { label: 'x' }, steps: [{ do: 'click', target: { role: 'button', name: 'x' } }] }];

describe('parent and child ported one at a time', () => {
  it('child first: the original parent still bundles its .tsx child; then the parent', () => {
    const repo = repoWith({ 'src/Child.tsx': CHILD_TSX, 'src/Parent.tsx': PARENT_TSX, 'src/Child.tsrx': CHILD_TSRX });
    const p = unit(repo, 'parent', 'Parent', PARENT_SC);
    const c = unit(repo, 'child', 'Child', CHILD_SC);
    // The .tsrx child beside Child.tsx must not be picked up by the original parent.
    expect(cli(['record', p]).code).toBe(0);
    expect(cli(['record', c]).code).toBe(0);
    expect(cli(['gate', c, '--seed', '3']).out).toContain('Gate passed.');
    fs.writeFileSync(path.join(repo, 'src/Parent.tsrx'), PARENT_TSRX);
    const g = cli(['gate', p, '--seed', '3']);
    expect(g.out).toContain('Gate passed.');
    // The port's ./Child resolved to Child.tsrx; Child.tsx sits beside it: say so.
    expect(g.out).toMatch(/src\/Parent\.tsrx: \.\/Child -> src\/Child\.tsrx/);
    expect(g.out).toMatch(/does not try \.tsrx first/);
  });
  it('parent first: its port imports the unported React child, and gate says so', () => {
    const repo = repoWith({ 'src/Child.tsx': CHILD_TSX, 'src/Parent.tsx': PARENT_TSX, 'src/Parent.tsrx': PARENT_TSRX });
    const p = unit(repo, 'parent', 'Parent', PARENT_SC);
    expect(cli(['record', p]).code).toBe(0);
    const g = cli(['gate', p, '--no-fuzz']);
    expect(g.code).toBe(1);
    expect(g.out).toMatch(/react from src\/Parent\.tsrx -> src\/Child\.tsx/);
    expect(g.out).toMatch(/src\/Child\.tsx is not ported yet/);
    // A changed port child makes the parent's passing gate out of date (hashes, not mtimes).
    fs.writeFileSync(path.join(repo, 'src/Child.tsrx'), CHILD_TSRX);
    expect(cli(['gate', p, '--seed', '3']).out).toContain('Gate passed.');
    fs.appendFileSync(path.join(repo, 'src/Child.tsrx'), '\n// edited\n');
    const m = cli(['map', repo, '--json']).json() as { units: { name: string; gateCurrent: boolean; changedSinceGate: string[] }[] };
    const pu = m.units.find((u) => u.name === 'parent')!;
    expect(pu.gateCurrent).toBe(false);
    expect(pu.changedSinceGate).toContain('src/Child.tsrx');
  });
});

describe('gate refuses unfinished units', () => {
  it('the bridge stub fails until its marker is removed; an unconfirmed interface fails', () => {
    const repo = repoWith({ 'src/Child.tsx': CHILD_TSX });
    const b = cli(['bridge', repo, 'src/Child.tsx#Child', '--json']);
    expect(b.code).toBe(0);
    const dir = path.join(repo, 'octane-port', 'child');
    fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), CHILD_SC.map((s) => JSON.stringify(s)).join('\n') + '\n');
    expect(cli(['record', dir]).code).toBe(0);
    const g = cli(['gate', dir, '--seed', '3', '--json']).json() as { outcome: string; checks: { name: string; status: string }[] };
    expect(g.outcome).toBe('fail');
    expect(g.checks.find((c) => c.name === 'port')?.status).toBe('fail');
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'unit.json'), 'utf8'));
    cfg.interface = { events: {}, confirmed: false };
    fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify(cfg));
    const g2 = cli(['gate', dir, '--no-fuzz', '--json']).json() as { checks: { name: string; status: string }[] };
    expect(g2.checks.find((c) => c.name === 'interface')?.status).toBe('fail');
  });
});

describe('bridge', () => {
  it('validates the export before writing anything', () => {
    const repo = repoWith({ 'src/Child.tsx': CHILD_TSX });
    const r = cli(['bridge', repo, 'src/Child.tsx#Nope']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/has no export "Nope". Exports found: Child/);
    expect(fs.existsSync(path.join(repo, 'octane-port', 'nope'))).toBe(false);
    expect(fs.existsSync(path.join(repo, 'src', 'Child.tsrx'))).toBe(false);
  });
  it('uses the component signature for props and spies, not other exports or handlers', () => {
    const src = `import { useState } from 'react';
export function Dialog({ title, onClose }: { title: string; onClose: () => void }) { return <div role="dialog"><button onClick={onClose}>x</button>{title}</div>; }
export function Form({ initial, onSave }: { initial: string; onSave?: (v: string) => void }) {
  const [v, setV] = useState(initial);
  function onKeyDown() {}
  return <form aria-label="Edit" onSubmit={(e) => { e.preventDefault(); onSave?.(v); }}><input aria-label="Value" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={onKeyDown} /><button>Save</button></form>;
}
`;
    const repo = repoWith({ 'src/Form.tsx': src });
    const r = cli(['bridge', repo, 'src/Form.tsx#Form', '--json']);
    expect(r.code).toBe(0);
    const lines = fs.readFileSync(path.join(repo, 'octane-port', 'form', 'scenarios.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines[0].props).toEqual({ onSave: { $spy: 'onSave' }, initial: 'initial' });
    const text = JSON.stringify(lines);
    expect(text).not.toContain('onClose');
    expect(text).not.toContain('onKeyDown');
    // A form's name comes from aria-label, not from its text.
    expect(text).toContain('{"role":"form","name":"Edit"}');
  });
  it('says when the starter mount crashed or rendered nothing', () => {
    const repo = repoWith({ 'src/Boom.tsx': `export function Boom({ items }: { items?: string[] }) { return <ul>{items!.map((i) => <li key={i}>{i}</li>)}</ul>; }\n` });
    const r = cli(['bridge', repo, 'src/Boom.tsx#Boom']);
    expect(r.out).toMatch(/starter mount .* crashed/);
  });
});

describe('cli hygiene', () => {
  it('rejects unknown flags with a suggestion; --json errors are JSON', () => {
    const r = cli(['gate', 'counter', '--sed', '1']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/unknown flag --sed for "gate" \(did you mean --seed\?\)/);
    const j = cli(['gaet', '--json']);
    expect(j.code).toBe(2);
    expect(JSON.parse(j.out)).toMatchObject({ ok: false, error: expect.stringMatching(/did you mean "gate"/) });
  });
  it('finds a unit by name from another directory with --project or from a subfolder', () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-cwd-'));
    expect(cli(['next', 'counter', '--project', ROOT], elsewhere).code).toBe(0);
    expect(cli(['next', 'counter'], path.join(ROOT, 'demo', 'counter')).code).toBe(0);
  });
});
