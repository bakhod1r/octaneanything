import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyze } from '../../src/analyze/index.js';

describe('same-file dependencies', () => {
  it('a component that renders another from the same file depends on it', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-an-'));
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src', 'Dialogs.tsx'), `import { useState } from 'react';
export function Modal({ children }: { children?: React.ReactNode }) { return <div role="dialog">{children}</div>; }
export function ConfirmDelete() { const [o] = useState(true); return o ? <Modal>Delete?</Modal> : null; }
`);
    const r = await analyze(root);
    const c = r.units.find((u) => u.export === 'ConfirmDelete')!;
    const m = r.units.find((u) => u.export === 'Modal')!;
    expect(c.dependsOn).toEqual([m.id]);
    expect(m.dependsOn).toEqual([]);
    expect(r.order.indexOf(m.id)).toBeLessThan(r.order.indexOf(c.id));
  });
});
