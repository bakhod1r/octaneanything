// Regression: docs/decisions.md divergence 12. A controlled <textarea value=...> mounts with the caret at
// 0 under React (it sets the initial text as content) and at the end under Octane (it assigns .value on an
// empty textarea). Verified in real Chromium; this pins that the harness reports it and never hides it.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, demoRepo } from './helpers.js';

describe('textarea caret divergence (ssr-react-widget)', () => {
  it('diff reports the selection difference after a key on the Bio textarea', () => {
    const repo = demoRepo(['ssr-react-widget']);
    const dir = path.join(repo, 'octane-port', 'ssr-react-widget');
    // Strict by default: the shipped demo unit opts in to the named divergence; this test is about the unit that does not.
    const uj = JSON.parse(fs.readFileSync(path.join(dir, 'unit.json'), 'utf8'));
    delete uj.acceptDivergences;
    fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify(uj));
    const sc = {
      name: 'bio-key',
      props: { title: 'Tasks', items: [{ id: 1, name: 'Alpha' }], initialName: '', plan: 'free' },
      steps: [{ do: 'keydown', target: { role: 'textbox', name: 'Bio' }, key: 'Backspace' }],
    };
    fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), JSON.stringify(sc) + '\n');
    expect(cli(['record', dir], repo).code).toBe(0);
    const r = cli(['diff', dir, '--json'], repo);
    expect(r.code).toBe(1);
    const d = JSON.stringify(r.json().differences);
    expect(d).toContain('selection');
    expect(d).toContain('[0,0]');
    expect(d).toContain('[3,3]');
  });
});
