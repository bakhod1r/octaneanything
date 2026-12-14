// The "channels" selftest fixture: one React original that exercises every
// observation channel, and one planted wrong port per channel. Selftest's
// mutation check switches each channel off in turn and requires that at least
// one planted port then slips through, which proves every channel is covered.
import type { Fixture } from './fixtures.js';

const ORIGINAL = `import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';

export function Probe({ label = 'Items', onSave }: { label?: string; onSave?: (n: number) => void }) {
  const [n, setN] = useState(0);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const text = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = n === 1;
  }, [n]);
  useEffect(() => {
    document.title = label + ' ' + n;
  }, [label, n]);
  useEffect(() => {
    const id = setInterval(() => {}, 1000);
    return () => clearInterval(id);
  }, []);
  function inc() {
    const next = n + 1;
    setN(next);
    if (next === 2) console.error('two reached');
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    onSave?.(n);
  }
  return (
    <form onSubmit={submit} aria-label="Probe">
      <meta name="probe" content={label} />
      <p><b>{label}</b> <i>{String(n)}</i></p>
      <span className="svelte-tag">tag</span>
      <input ref={box} type="checkbox" aria-label="Mixed" />
      <input ref={field} type="checkbox" aria-label="Field" />
      <input ref={text} defaultValue="hello" aria-label="Text" />
      <button type="button" onClick={inc}>Inc</button>
      <button type="button" disabled={n === 0} onClick={() => setN(n - 1)}>Dec</button>
      <button type="button" onClick={() => field.current?.focus()}>Focus</button>
      <button type="button" onClick={() => { text.current?.focus(); text.current?.select(); }}>Select</button>
      <button type="button" onClick={() => setOpen(!open)}>Open</button>
      <button type="submit">Save</button>
      {open ? createPortal(<div role="dialog">Dialog {n}</div>, document.body) : null}
    </form>
  );
}
`;

function port(patch: (s: string) => string = (s) => s): string {
  return patch(`import { createPortal, useEffect, useRef, useState } from 'octane';

export function Probe({ label = 'Items', onSave }: { label?: string; onSave?: (n: number) => void }) @{
  const [n, setN] = useState(0);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLInputElement | null>(null);
  const field = useRef<HTMLInputElement | null>(null);
  const text = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = n === 1;
  }, [n]);
  useEffect(() => {
    document.title = label + ' ' + n;
  }, [label, n]);
  useEffect(() => {
    const id = setInterval(() => {}, 1000);
    return () => clearInterval(id);
  }, []);
  function inc() {
    const next = n + 1;
    setN(next);
    if (next === 2) console.error('two reached');
  }
  function submit(e: SubmitEvent) {
    e.preventDefault();
    onSave?.(n);
  }

  <form onSubmit={submit} aria-label="Probe">
    <meta name="probe" content={label} />
    <p><b>{label}</b>{' '}<i>{String(n)}</i></p>
    <span class="svelte-tag">tag</span>
    <input ref={box} type="checkbox" aria-label="Mixed" />
    <input ref={field} type="checkbox" aria-label="Field" />
    <input ref={text} defaultValue="hello" aria-label="Text" />
    <button type="button" onClick={inc}>Inc</button>
    <button type="button" disabled={n === 0} onClick={() => setN(n - 1)}>Dec</button>
    <button type="button" onClick={() => field.current?.focus()}>Focus</button>
    <button type="button" onClick={() => { text.current?.focus(); text.current?.select(); }}>Select</button>
    <button type="button" onClick={() => setOpen(!open)}>Open</button>
    <button type="submit">Save</button>
    {open ? createPortal(<div role="dialog">{'Dialog ' + n}</div>, document.body) : null}
  </form>
}
`);
}

const swap = (a: string, b: string) => (s: string) => {
  if (!s.includes(a)) throw new Error(`selftest fixture patch not found: ${a}`);
  return s.replace(a, b);
};

export const CHANNELS_FIXTURE: Fixture = {
  source: 'react',
  label: 'channels',
  mutation: true,
  files: { 'src/Probe.tsx': ORIGINAL },
  original: { file: 'src/Probe.tsx', export: 'Probe' },
  port: { file: 'src/Probe.tsrx', export: 'Probe' },
  scenarios: [
    { name: 'mount', props: { label: 'Cart', onSave: { $spy: 'onSave' } } },
    {
      name: 'walk',
      props: { onSave: { $spy: 'onSave' } },
      steps: [
        { do: 'click', target: { role: 'button', name: 'Inc' } },
        { do: 'click', target: { role: 'button', name: 'Inc' } },
        { do: 'click', target: { role: 'button', name: 'Dec' } },
        { do: 'click', target: { role: 'button', name: 'Focus' } },
        { do: 'click', target: { role: 'button', name: 'Select' } },
        { do: 'click', target: { role: 'button', name: 'Open' } },
        { do: 'click', target: { role: 'button', name: 'Save' } },
        { do: 'rerender', props: { label: 'Box', onSave: { $spy: 'onSave' } } },
      ],
    },
  ],
  correct: port(),
  wrong: [
    { name: 'no portal (outside)', source: port(swap("{open ? createPortal(<div role=\"dialog\">{'Dialog ' + n}</div>, document.body) : null}", '')) },
    { name: 'no indeterminate (controls)', source: port(swap('box.current.indeterminate = n === 1', 'box.current.indeterminate = false')) },
    { name: 'author class dropped (dom)', source: port(swap('<span class="svelte-tag">', '<span>')) },
    { name: 'space dropped (dom text)', source: port(swap("{' '}", '')) },
    { name: 'label prop ignored', source: port(swap('<b>{label}</b>', "<b>{'Items'}</b>")) },
    { name: 'no focus move (focus)', source: port(swap('onClick={() => field.current?.focus()}', 'onClick={() => {}}')) },
    { name: 'text not selected (controls: selection)', source: port(swap('text.current?.select();', '')) },
    { name: 'never disabled', source: port(swap('disabled={n === 0}', 'disabled={false}')) },
    { name: 'no console.error (console)', source: port(swap("if (next === 2) console.error('two reached');", '')) },
    { name: 'no title (title)', source: port(swap("document.title = label + ' ' + n;", '')) },
    { name: 'submit not prevented', source: port(swap('    e.preventDefault();\n', '')) },
    { name: 'interval leaks (timers)', source: port(swap('    return () => clearInterval(id);\n', '')) },
    { name: 'wrong spy argument (spies)', source: port(swap('onSave?.(n);', 'onSave?.(n + 1);')) },
    { name: 'throws (errors)', source: port(swap('onClick={() => setN(n - 1)}', "onClick={() => { setN(n - 1); throw new Error('boom'); }}")) },
    { name: 'renamed button (target + dom)', source: port(swap('<button type="button" onClick={() => setOpen(!open)}>Open</button>', '<button type="button" onClick={() => setOpen(!open)}>Show</button>')) },
    { name: 'no head meta (head)', source: port(swap('    <meta name="probe" content={label} />\n', '')) },
    { name: 'stops counting at 7 (deep, fuzz only)', source: port(swap('const next = n + 1;', 'const next = n >= 7 ? n : n + 1;')), gateOnly: true },
  ],
  needs: ['react', 'react-dom', 'octane'],
};
