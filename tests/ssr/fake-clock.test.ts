// `advance` in the SSR check: (c) runs the recorded steps on the hydrated port and on a client
// mount; for a fake-clock unit the `advance` steps must move the component's timers in both.
import { describe, expect, it } from 'vitest';
import { ssrCheck } from '../../src/ssr/index.js';
import { makeUnit } from './helpers.js';

const original = `import { useEffect, useState } from 'react';
export function Delayed({ delay = 30, text = 'Done' }) {
  const [shown, setShown] = useState(false);
  useEffect(() => { const t = setTimeout(() => setShown(true), delay); return () => clearTimeout(t); }, [delay]);
  return <div>{shown ? <p>{text}</p> : null}</div>;
}
`;
const port = (suffix: string) => `import { useEffect, useState } from 'octane';
let mounts = 0;
export function Delayed({ delay = 30, text = 'Done' }: { delay?: number; text?: string }) @{
  const [shown, setShown] = useState(false);
  const [mine] = useState(() => ++mounts);
  useEffect(() => { const t = setTimeout(() => setShown(true), delay); return () => clearTimeout(t); }, [delay]);
  <div>
    @if (shown) {
      <p>{text}${suffix}</p>
    }
  </div>
}
`;
const scenarios = [{ name: 'timer', props: { delay: 30, text: 'Ok' }, steps: [{ advance: 29 }, { advance: 1 }] }];
const only = { original: false } as const;
const make = (suffix: string, unit: Record<string, unknown>) =>
  makeUnit({ source: 'react', files: { 'Delayed.tsx': original, 'Delayed.tsrx': port(suffix) }, original: { file: 'Delayed.tsx', export: 'Delayed' }, port: { file: 'Delayed.tsrx', export: 'Delayed' }, scenarios, unit });

describe('SSR check with a fake clock', () => {
  it('advance moves the port timers in both the hydrated and the mounted run: a correct port passes (c)', async () => {
    const r = await ssrCheck(make('', { ssr: true, clock: 'fake' }), only);
    const s = r.scenarios[0]!;
    expect(s.hydration, JSON.stringify(s.hydration)).toMatchObject({ status: 'pass' });
    expect(s.behavior, JSON.stringify(s.behavior)).toMatchObject({ status: 'pass' });
    expect(s.behavior.reason).toMatch(/2 step\(s\)/);
  }, 90_000);

  it('(c) sees what a fired timer renders: a port whose hydrated run differs after the timer is caught', async () => {
    // The mounted run is the first client render (mounts === 1); the hydrated one is the second.
    const r = await ssrCheck(make("{mine === 1 ? '' : '+'}", { ssr: true, clock: 'fake' }), only);
    const b = r.scenarios[0]!.behavior;
    expect(b.status, JSON.stringify(b)).toBe('fail');
    expect(b.differences!.join('\n')).toMatch(/Ok/);
  }, 90_000);

  it('advance without "clock": "fake" is a usage error that names the fix', async () => {
    await expect(ssrCheck(make('', { ssr: true }), only)).rejects.toThrow(/"advance" step, which needs a fake clock: add "clock": "fake"/);
  }, 90_000);
});
