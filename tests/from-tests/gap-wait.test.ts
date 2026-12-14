// record --from-tests: a real-time gap between two test actions becomes a `wait` step only when a
// timer long enough to sleep on was scheduled in it. A pure stall (machine load, a slow first
// user-event call) must not change the generated scenario: it used to insert a `wait` plus a
// checkpoint of state the replay cannot reproduce (a direct .focus()), so the scenario was
// rejected on a busy machine ("expected 7 generated lines, got 6").
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { distReason, ensureFixtureDeps, loadFromTests, makeProject, type FromTestsModule } from './helpers.js';

const skip = ensureFixtureDeps('react-app') ?? distReason();
if (skip) console.warn(`SKIPPED tests/from-tests/gap-wait: ${skip}`);

const header = `import { it } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Counter } from '../../src/Counter.jsx';
`;
const STALL = `{ const t = Date.now(); while (Date.now() - t < 250) { /* busy: no timer is scheduled */ } }`;

describe.skipIf(!!skip)(`from-tests real-time gaps${skip ? ` [SKIPPED: ${skip}]` : ''}`, () => {
  let m: FromTestsModule;
  let app = '';
  beforeAll(async () => {
    m = await loadFromTests();
    app = makeProject('react-app');
    fs.writeFileSync(
      path.join(app, 'tests', 'vitest', 'gap.test.jsx'),
      `${header}
it('stall after focus', async () => {
  const user = userEvent.setup();
  render(<Counter step={2} />);
  screen.getByTestId('count').focus();
  ${STALL}
  await user.keyboard('{ArrowUp}');
});
it('stall between clicks', () => {
  render(<Counter />);
  fireEvent.click(screen.getByText('Increment'));
  ${STALL}
  fireEvent.click(screen.getByText('Increment'));
});
it('sleep between clicks', async () => {
  render(<Counter initial={5} />);
  fireEvent.click(screen.getByText('Increment'));
  await new Promise((r) => setTimeout(r, 150));
  fireEvent.click(screen.getByText('Decrement'));
});
`,
    );
  }, 120_000);

  it('a stall with no timer is not a wait; a real sleep still is', async () => {
    const r = await m.fromTests({ positional: [], flags: { project: app, runner: 'vitest', only: 'tests/vitest/gap*' } });
    expect(r.ok, r.text).toBe(true);
    expect(r.data.rejected).toBe(0);
    expect(r.data.verified).toBe(3);
    const lines = fs.readFileSync(path.join(app, 'octane-port', 'counter', 'scenarios.from-tests.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { name: string; steps: { do: string }[] });
    const steps = (n: string) => lines.find((l) => l.name.endsWith(n))!.steps.map((s) => s.do);
    expect(steps('stall after focus')).not.toContain('wait');
    expect(steps('stall between clicks')).not.toContain('wait');
    expect(steps('sleep between clicks')).toContain('wait');
  }, 300_000);
});
