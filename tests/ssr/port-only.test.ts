// Port-only checks (--no-original): (b) the port hydrates cleanly, (c) it behaves after hydration as on a client mount.
import { describe, expect, it } from 'vitest';
import { ssrCheck } from '../../src/ssr/index.js';
import { MOUNT_PROPS, makeUnit, plant, widgetUnit } from './helpers.js';

const scenarios = [
  { name: 'mount', props: MOUNT_PROPS },
  { name: 'interact', props: { ...MOUNT_PROPS, initialName: '', plan: 'free' }, steps: [{ do: 'click', target: { role: 'button', name: 'Add' } }, { do: 'type', target: { label: 'Name' }, text: 'Bob' }, { do: 'uncheck', target: { label: 'Agree' } }, { do: 'click', target: { role: 'button', name: 'Add' } }] },
];
const only = { original: false } as const;

describe('port-only SSR check', () => {
  it('a correct port passes (b) and (c); (a) is skipped as requested and does not make the result unverified', async () => {
    const r = await ssrCheck(widgetUnit('react', { scenarios }), only);
    for (const s of r.scenarios) {
      expect(s.serverHtml).toMatchObject({ status: 'skip', skip: 'requested' });
      expect(s.hydration, JSON.stringify(s.hydration)).toMatchObject({ status: 'pass' });
      expect(s.behavior, JSON.stringify(s.behavior)).toMatchObject({ status: 'pass' });
    }
    expect(r.scenarios[0]!.hydration.data).toMatchObject({ serverElements: 16, kept: 16, created: 0 });
    expect(r.verdict).toBe('pass');
  }, 90_000);

  it('(c) really ran the recorded steps: the interact scenario compared 4 steps', async () => {
    const r = await ssrCheck(widgetUnit('react', { scenarios }), only);
    expect(r.scenarios[1]!.behavior.reason).toMatch(/4 step\(s\)/);
  }, 90_000);

  const caught: Record<string, [string, string][]> = {
    'typeof window text': [['<h2>{title}</h2>', "<h2>{typeof window === 'undefined' ? title : title + '!'}</h2>"]],
    'random text': [['<h2>{title}</h2>', '<h2>{title}</h2><small>{String(Math.random()).slice(2, 8)}</small>']],
  };
  for (const [name, pairs] of Object.entries(caught)) {
    it(`a port whose server and client output differ (${name}) is caught by (b)`, async () => {
      const r = await ssrCheck(widgetUnit('react', { port: plant(pairs) }), only);
      const b = r.scenarios[0]!.hydration;
      expect(b.status, JSON.stringify(b)).toBe('fail');
      expect(b.differences!.join('\n')).toMatch(/hydration mismatch|recoverable error|replaced|created/i);
      expect(r.verdict).toBe('fail');
    }, 90_000);
  }

  it('a random id attribute is caught by (b) (Octane 0.35 logs an attribute mismatch) and by (c) (the kept server id differs from a client mount)', async () => {
    const r = await ssrCheck(widgetUnit('react', { port: plant([['<input aria-label="Name"', '<input aria-label="Name" id={"n" + Math.random().toString(36).slice(2, 8)}']]) }), only);
    const s = r.scenarios[0]!;
    expect(s.hydration.status, JSON.stringify(s)).toBe('fail');
    expect(s.hydration.differences!.join('\n')).toMatch(/attribute/);
    expect(s.behavior.status, JSON.stringify(s)).toBe('fail');
    expect(s.behavior.differences!.join('\n')).toMatch(/id/);
  }, 90_000);

  it('a handler that works on a client mount but is not effective after hydration is caught by (c)', async () => {
    // Constructed: the server marks the button, Octane hydration keeps the server attribute without a warning,
    // and the handler (reading its own markup) then ignores clicks. Find no more natural way to build one:
    // Octane attaches handlers during hydration, so a missing handler needs the component to cause it.
    const port = `import { useState } from 'octane';
export function Widget({ title }: { title: string }) @{
  const [n, setN] = useState(0);
  <>
  <h2>{title}</h2>
  <button id="go" type="button" data-env={typeof window === 'undefined' ? 'server' : 'client'} onClick={() => { if (document.getElementById('go')?.getAttribute('data-env') === 'server') return; setN(n + 1); }}>Inc</button>
  <p>Clicks: {n}</p>
  </>
}
`;
    const u = makeUnit({
      source: 'react',
      files: { 'Widget.tsrx': port },
      original: { file: 'Widget.tsrx', export: 'Widget' },
      port: { file: 'Widget.tsrx', export: 'Widget' },
      scenarios: [{ name: 'click', props: { title: 'T' }, steps: [{ do: 'click', target: { role: 'button', name: 'Inc' } }] }],
    });
    const r = await ssrCheck(u, only);
    const s = r.scenarios[0]!;
    expect(s.behavior.status, JSON.stringify(s)).toBe('fail');
    expect(s.behavior.differences!.join('\n')).toMatch(/Clicks|data-env|click/);
  }, 90_000);

  it('a source without SSR support: (a) is a clear skip, (b) and (c) still run, the result is not a pass', async () => {
    const u = makeUnit({
      source: 'angular',
      files: { 'W.tsrx': 'import { useState } from \'octane\';\nexport function W() @{\n  const [n, setN] = useState(0);\n  <button type="button" onClick={() => setN(n + 1)}>Count {n}</button>\n}\n' },
      original: { file: 'missing.ts', export: 'W' },
      port: { file: 'W.tsrx', export: 'W' },
      scenarios: [{ name: 'click', props: {}, steps: [{ do: 'click', target: { role: 'button' } }] }],
    });
    const r = await ssrCheck(u);
    const s = r.scenarios[0]!;
    expect(s.serverHtml).toMatchObject({ status: 'skip', skip: 'no-ssr' });
    expect(s.serverHtml.reason).toBe('SSR check not supported for source angular (supported: react, vue, svelte, solid)');
    expect(s.hydration.status).toBe('pass');
    expect(s.behavior.status).toBe('pass');
    expect(r.ok).toBe(false);
    expect(r.verdict).toBe('not-verified');
  }, 90_000);

  it('a component that never finishes rendering on the server is "not verified", never a pass', async () => {
    const port = `import { use } from 'octane';
export function W() @{
  const v = use(new Promise<string>(() => {}));
  <p>{v}</p>
}
`;
    const u = makeUnit({ source: 'react', files: { 'W.tsrx': port }, original: { file: 'W.tsrx', export: 'W' }, port: { file: 'W.tsrx', export: 'W' }, scenarios: [{ name: 'mount', props: {} }], unit: { timeoutMs: 3000 } });
    const r = await ssrCheck(u, only);
    expect(r.scenarios[0]!.hydration.status).toBe('skip');
    expect(r.scenarios[0]!.hydration.reason).toMatch(/not verified: component fetches during render; needs the network-mock feature/);
    expect(r.ok).toBe(false);
  }, 90_000);
});
