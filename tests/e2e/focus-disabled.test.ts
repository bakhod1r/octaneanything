// A focused button that becomes disabled (by its own click, or later by a timer under the fake clock):
// React and Octane agree, and the recorded focus is what a browser settles on (focus moves off the
// disabled control; checked against Chromium: activeElement is the button synchronously, BODY one task later).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, ROOT } from './helpers.js';

describe('focused button that becomes disabled', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'octane-anything-focus-'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(repo, 'node_modules'), 'dir');
  fs.writeFileSync(path.join(repo, 'package.json'), '{"type":"module","private":true}');
  fs.cpSync(path.join(ROOT, 'tests', 'fixtures', 'focus'), path.join(repo, 'demo', 'f'), { recursive: true });
  const mk = (name: string, file: string, exp: string, extra: object, scenarios: object[]) => {
    const dir = path.join(repo, 'octane-port', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'unit.json'), JSON.stringify({ name, source: 'react', ...extra, original: { file: `demo/f/${file}.tsx`, export: exp }, port: { file: `demo/f/${file}.tsrx`, export: exp } }));
    fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), scenarios.map((s) => JSON.stringify(s)).join('\n') + '\n');
    return dir;
  };
  const go = { do: 'click', target: { role: 'button', name: 'Go' } };
  const save = { do: 'click', target: { role: 'button', name: 'Save' } };
  const a = mk('dis', 'Dis', 'Dis', {}, [{ name: 'mount', props: {}, steps: [] }, { name: 'click', props: {}, steps: [go] }, { name: 'focus-click-reset', props: {}, steps: [{ do: 'focus', target: go.target }, go, { do: 'click', target: { role: 'button', name: 'Reset' } }] }]);
  const b = mk('tm', 'Tm', 'Tm', { clock: 'fake' }, [{ name: 'mount', props: {}, steps: [] }, { name: 'save', props: {}, steps: [save, { advance: 49 }, { advance: 1 }, save, { advance: 60 }] }, { name: 'focus-enter', props: {}, steps: [{ do: 'focus', target: save.target }, { do: 'keydown', target: save.target, key: 'Enter' }, { advance: 10 }, { advance: 50 }] }]);

  for (const [label, dir] of [['own click disables it', a], ['a timer disables it (fake clock)', b]] as const) {
    it(`${label}: record twice is stable, the port matches, focus is not on the disabled button`, () => {
      expect(cli(['record', dir]).code).toBe(0);
      const rec = fs.readFileSync(path.join(dir, 'recording.jsonl'), 'utf8');
      for (const line of rec.split('\n').slice(1).filter(Boolean)) {
        for (const o of (JSON.parse(line) as { observations: { focus: string | null; controls: { path: string; disabled?: boolean }[] }[] }).observations) {
          expect(o.controls.some((c) => c.path === o.focus && c.disabled)).toBe(false);
        }
      }
      const d = cli(['diff', dir]);
      expect(d.out).toContain('3/3 scenarios match');
      expect(d.code).toBe(0);
    }, 120_000);
  }
});
