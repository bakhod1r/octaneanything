// Selftest fixtures for the round-4 red-team findings: a component whose only props are spies,
// framework-generated ids (useId), equality boundaries (count > max, a case at max 7) and a
// dropped {...rest} spread. Each has a correct port (accepted) and the wrong ports (refused).
import type { Fixture } from './fixtures.js';

const NEEDS = ['react', 'react-dom', 'octane'];

export const CALLBACKS_FIXTURE: Fixture = {
  source: 'react',
  label: 'callbacks',
  files: { 'src/Ticker.tsx': `import { useEffect, useState } from 'react';
export function Ticker({ onKey }: { onKey: (k: string) => void }) {
  const [k, setK] = useState('');
  useEffect(() => {
    const h = (e: KeyboardEvent) => { setK(e.key); onKey(e.key); };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [onKey]);
  return <div><input aria-label="Box" /><p>{'Last: ' + k}</p></div>;
}
` },
  original: { file: 'src/Ticker.tsx', export: 'Ticker' },
  port: { file: 'src/Ticker.tsrx', export: 'Ticker' },
  scenarios: [
    { name: 'mount', props: { onKey: { $spy: 'onKey' } }, steps: [] },
    { name: 'type', props: { onKey: { $spy: 'onKey' } }, steps: [{ do: 'type', target: { role: 'textbox', name: 'Box' }, text: 'ab' }] },
  ],
  correct: `import { useEffect, useState } from 'octane';
export function Ticker({ onKey }: { onKey: (k: string) => void }) @{
  const [k, setK] = useState('');
  useEffect(() => {
    const h = (e: KeyboardEvent) => { setK(e.key); onKey(e.key); };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [onKey]);
  <div><input aria-label="Box" /><p>{'Last: ' + k}</p></div>
}
`,
  wrong: [
    { name: 'keydown listener never removed', source: `import { useEffect, useState } from 'octane';
export function Ticker({ onKey }: { onKey: (k: string) => void }) @{
  const [k, setK] = useState('');
  useEffect(() => {
    const h = (e: KeyboardEvent) => { setK(e.key); onKey(e.key); };
    document.addEventListener('keydown', h);

  }, [onKey]);
  <div><input aria-label="Box" /><p>{'Last: ' + k}</p></div>
}
` },
  ],
  needs: NEEDS,
};

export const USEID_FIXTURE: Fixture = {
  source: 'react',
  label: 'useid',
  files: { 'src/UseIdG.tsx': `import { useId, useState } from 'react';
export function UseIdG({ label = 'Email' }: { label?: string }) {
  const id = useId();
  const [v, setV] = useState('');
  return (
    <div>
      <label htmlFor={id}>{label}</label>
      <input id={id} aria-describedby={id + '-hint'} aria-labelledby="static-lab" value={v} onChange={(e) => setV(e.target.value)} />
      <p id={id + '-hint'}>{v}</p>
      <span id="static-lab">lab</span>
    </div>
  );
}
` },
  original: { file: 'src/UseIdG.tsx', export: 'UseIdG' },
  port: { file: 'src/UseIdG.tsrx', export: 'UseIdG' },
  scenarios: [
    { name: 'mount', props: { label: 'Email' }, steps: [] },
    { name: 'type-text-0', props: { label: 'Email' }, steps: [{ do: 'type', target: { role: 'textbox', name: 'lab' }, text: 'abc' }] },
  ],
  correct: `import { useId, useState } from 'octane';
export function UseIdG({ label = 'Email' }: { label?: string }) @{
  const id = useId();
  const [v, setV] = useState('');
  <div>
    <label for={id}>{label}</label>
    <input id={id} aria-describedby={id + '-hint'} aria-labelledby="static-lab" value={v} onInput={(e) => setV(e.currentTarget.value)} />
    <p id={id + '-hint'}>{v}</p>
    <span id="static-lab">{'lab'}</span>
  </div>
}
`,
  wrong: [
    { name: 'label for points at another id', source: `import { useId, useState } from 'octane';
export function UseIdG({ label = 'Email' }: { label?: string }) @{
  const id = useId();
  const [v, setV] = useState('');
  <div>
    <label for={id + 'x'}>{label}</label>
    <input id={id} aria-describedby={id + '-hint'} aria-labelledby="static-lab" value={v} onInput={(e) => setV(e.currentTarget.value)} />
    <p id={id + '-hint'}>{v}</p>
    <span id="static-lab">{'lab'}</span>
  </div>
}
` },
    { name: 'author-written id renamed', source: `import { useId, useState } from 'octane';
export function UseIdG({ label = 'Email' }: { label?: string }) @{
  const id = useId();
  const [v, setV] = useState('');
  <div>
    <label for={id}>{label}</label>
    <input id={id} aria-describedby={id + '-hint'} aria-labelledby="static-lbl" value={v} onInput={(e) => setV(e.currentTarget.value)} />
    <p id={id + '-hint'}>{v}</p>
    <span id="static-lbl">{'lab'}</span>
  </div>
}
` },
    { name: 'aria-describedby points at the wrong element', source: `import { useId, useState } from 'octane';
export function UseIdG({ label = 'Email' }: { label?: string }) @{
  const id = useId();
  const [v, setV] = useState('');
  <div>
    <label for={id}>{label}</label>
    <input id={id} aria-describedby={id} aria-labelledby="static-lab" value={v} onInput={(e) => setV(e.currentTarget.value)} />
    <p id={id + '-hint'}>{v}</p>
    <span id="static-lab">{'lab'}</span>
  </div>
}
` },
  ],
  needs: NEEDS,
};

export const BADGE_FIXTURE: Fixture = {
  source: 'react',
  label: 'badge',
  files: { 'src/Badge.tsx': `export function Badge({ count, max = 99 }: { count: number; max?: number }) {
  if (count <= 0) return <span className="badge empty">none</span>;
  return <span className="badge">{count > max ? max + '+' : String(count)}</span>;
}
` },
  original: { file: 'src/Badge.tsx', export: 'Badge' },
  port: { file: 'src/Badge.tsrx', export: 'Badge' },
  scenarios: [
    { name: 'mount', props: { count: 1, max: 99 }, steps: [] },
    { name: 'many', props: { count: 150, max: 99 }, steps: [{ do: 'rerender', props: { count: 0, max: 99 } }] },
    { name: 'extra', props: { count: 5, max: 9 } },
  ],
  correct: `export function Badge({ count, max = 99 }: { count: number; max?: number }) @{
  @if (count <= 0) {
    <span class="badge empty">none</span>
  } @else {
    <span class="badge">{count > max ? max + '+' : String(count)}</span>
  }
}
`,
  wrong: [
    { name: 'count >= max instead of count > max', source: `export function Badge({ count, max = 99 }: { count: number; max?: number }) @{
  @if (count <= 0) {
    <span class="badge empty">none</span>
  } @else {
    <span class="badge">{count >= max ? max + '+' : String(count)}</span>
  }
}
// x
`, gateOnly: true },
  ],
  needs: NEEDS,
};

export const STEPPER_FIXTURE: Fixture = {
  source: 'react',
  label: 'stepper',
  files: { 'src/Stepper.tsx': `import { useState } from 'react';
export function Stepper({ min = 0, max = 5 }: { min?: number; max?: number }) {
  const [n, setN] = useState(min);
  return (
    <div>
      <button onClick={() => setN(n - 1)} disabled={n <= min}>Down</button>
      <span>{n}</span>
      <button onClick={() => setN(n + 1)} disabled={n >= max}>Up</button>
    </div>
  );
}
` },
  original: { file: 'src/Stepper.tsx', export: 'Stepper' },
  port: { file: 'src/Stepper.tsrx', export: 'Stepper' },
  scenarios: [
    { name: 'mount', props: { min: 0, max: 5 }, steps: [] },
    { name: 'up-down', props: { min: 1, max: 3 }, steps: [{ do: 'click', target: { role: 'button', name: 'Up' } }, { do: 'click', target: { role: 'button', name: 'Down' } }] },
  ],
  correct: `import { useState } from 'octane';
export function Stepper({ min = 0, max = 5 }: { min?: number; max?: number }) @{
  const [n, setN] = useState(min);
  <div>
    <button onClick={() => setN(n - 1)} disabled={n <= min}>Down</button>
    <span>{n}</span>
    <button onClick={() => setN(n + 1)} disabled={n >= max}>Up</button>
  </div>
}
// y
`,
  wrong: [
    { name: 'Up stays enabled at max 7', source: `import { useState } from 'octane';
export function Stepper({ min = 0, max = 5 }: { min?: number; max?: number }) @{
  const [n, setN] = useState(min);
  <div>
    <button onClick={() => setN(n - 1)} disabled={n <= min}>Down</button>
    <span>{n}</span>
    <button onClick={() => setN(n + 1)} disabled={n >= max && max !== 7}>Up</button>
  </div>
}
`, gateOnly: true },
  ],
  // The planted case needs max = 7: the quick 20/20 budget reaches it on about half the seeds, the gate's default 50/50 on all five tried.
  budget: { fresh: 50, perturbed: 50 },
  needs: NEEDS,
};

export const REST_FIXTURE: Fixture = {
  source: 'react',
  label: 'rest',
  files: { 'src/Btn.tsx': `import type { ButtonHTMLAttributes } from 'react';
export function Btn({ variant = 'primary', ...rest }: { variant?: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button className={'btn ' + variant} {...rest}>Press</button>;
}
` },
  original: { file: 'src/Btn.tsx', export: 'Btn' },
  port: { file: 'src/Btn.tsrx', export: 'Btn' },
  scenarios: [
    { name: 'mount', props: { variant: 'primary' } },
    { name: 'click', props: { variant: 'ghost' }, steps: [{ do: 'click', target: { role: 'button', name: 'Press' } }] },
  ],
  correct: `export function Btn({ variant = 'primary', ...rest }: { variant?: string } & Record<string, unknown>) @{
  <button class={'btn ' + variant} {...rest}>Press</button>
}
`,
  wrong: [
    { name: '{...rest} dropped', source: `export function Btn({ variant = 'primary', ...rest }: { variant?: string } & Record<string, unknown>) @{
  <button class={'btn ' + variant}>Press</button>
}
`, gateOnly: true },
  ],
  needs: NEEDS,
};

export const ROUND4_FIXTURES: Fixture[] = [CALLBACKS_FIXTURE, USEID_FIXTURE, BADGE_FIXTURE, STEPPER_FIXTURE, REST_FIXTURE];
