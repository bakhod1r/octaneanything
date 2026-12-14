// Props resolved through the TypeScript checker (red-team round 2, item 2).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { declaredPropsResolved } from '../../src/props.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
function file(name: string, text: string, extra: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-props-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  for (const [k, v] of Object.entries(extra)) fs.writeFileSync(path.join(dir, k), v);
  const f = path.join(dir, name);
  fs.writeFileSync(f, text);
  return f;
}
const names = (f: string, exp: string) => {
  const r = declaredPropsResolved(fs.readFileSync(f, 'utf8'), 'react', exp, f);
  return { known: r.known, names: r.props.map((p) => p.name).sort() };
};

describe('declaredPropsResolved', () => {
  it('an imported props type with destructuring from props', () => {
    const f = file('C.tsx', `import type { Props } from './types';\nexport function C(props: Props) { const { label = 'x', max = 3 } = props; return <b>{label}{max}</b>; }`, { 'types.ts': 'export interface Props { label?: string; max?: number }' });
    expect(names(f, 'C')).toEqual({ known: true, names: ['label', 'max'] });
  });
  it('React.FC<P>, memo and forwardRef', () => {
    const src = `import React, { memo, forwardRef } from 'react';
type P = { a: number; onGo?: () => void };
export const F: React.FC<P> = ({ a }) => <b>{a}</b>;
export const M = memo(function M(p: P) { return <b>{p.a}</b>; });
export const R = forwardRef<HTMLButtonElement, P>((p, ref) => <button ref={ref}>{p.a}</button>);`;
    const f = file('X.tsx', src);
    for (const e of ['F', 'M', 'R']) expect(names(f, e)).toEqual({ known: true, names: ['a', 'onGo'] });
  });
  it('untyped props with const { a } = props are found by the pattern reader', () => {
    const f = file('U.jsx', `export function U(props) { const { a, b = 2 } = props; return <b>{a}{b}</b>; }`);
    expect(names(f, 'U').names).toEqual(['a', 'b']);
  });
  it('a component with no parameter has known, empty props', () => {
    const f = file('N.tsx', `export function N() { return <b/>; }`);
    expect(names(f, 'N')).toEqual({ known: true, names: [] });
  });
});
