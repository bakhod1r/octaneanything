// Selftest fixture for the red-team round-2 weaknesses: one React original (props
// type imported from another file, a button whose name changes as it is clicked,
// preformatted text, a node appended to <html>, a link activated by Enter) and one
// planted wrong port per weakness.
import type { Fixture } from './fixtures.js';

const TYPES = `export interface Props { start?: number; step?: number; label?: string }
`;

const ORIGINAL = `import { useEffect, useState } from 'react';
import type { Props } from './types';

export function Tally(props: Props) {
  const { start = 0, step = 1, label = 'Count' } = props;
  const [count, setCount] = useState(start);
  const [opened, setOpened] = useState(0);
  useEffect(() => {
    if (count !== 6) return;
    const n = document.createElement('aside');
    n.textContent = 'six';
    document.documentElement.appendChild(n);
    return () => n.remove();
  }, [count]);
  return (
    <div>
      <button onClick={() => setCount(count + step)}>{label + ': ' + count}</button>
      {count > 3 ? <p>That is a lot.</p> : null}
      <span style={{ whiteSpace: 'pre' }}>{'a    b'}</span>
      <a href="#more" onClick={(e) => { e.preventDefault(); setOpened(opened + 1); }}>More</a>
      <output>{opened}</output>
      <button onClick={() => setCount(start)}>Reset</button>
    </div>
  );
}
`;

function port(patch: (s: string) => string = (s) => s): string {
  return patch(`import { useEffect, useState } from 'octane';
import type { Props } from './types';

export function Tally(props: Props) @{
  const { start = 0, step = 1, label = 'Count' } = props;
  const [count, setCount] = useState(start);
  const [opened, setOpened] = useState(0);
  useEffect(() => {
    if (count !== 6) return;
    const n = document.createElement('aside');
    n.textContent = 'six';
    document.documentElement.appendChild(n);
    return () => n.remove();
  }, [count]);
  <div>
    <button onClick={() => setCount(count + step)}>{label + ': ' + count}</button>
    @if (count > 3) {
      <p>{'That is a lot.'}</p>
    }
    <span style="white-space: pre">{'a    b'}</span>
    <a href="#more" onClick={(e) => { e.preventDefault(); setOpened(opened + 1); }}>{'More'}</a>
    <output>{opened}</output>
    <button onClick={() => setCount(start)}>{'Reset'}</button>
  </div>
}
`);
}

const click = (name: string) => ({ do: 'click', target: { role: 'button', name } });

export const ROUND2_FIXTURE: Fixture = {
  source: 'react',
  label: 'round2',
  files: { 'src/Tally.tsx': ORIGINAL, 'src/types.ts': TYPES },
  original: { file: 'src/Tally.tsx', export: 'Tally' },
  port: { file: 'src/Tally.tsrx', export: 'Tally' },
  scenarios: [
    { name: 'mount', props: {} },
    { name: 'click-and-reset', props: { start: 2, step: 2, label: 'Hits' }, steps: [click('Hits: 2'), click('Reset')] },
    { name: 'six', props: { start: 5 }, steps: [click('Count: 5')] },
    { name: 'enter-on-link', props: {}, steps: [{ do: 'keydown', target: { role: 'link', name: 'More' }, key: 'Enter' }] },
  ],
  correct: port(),
  wrong: [
    // Whitespace inside white-space: pre is visible text.
    { name: 'pre whitespace collapsed', source: port((s) => s.replace("{'a    b'}", "{'a b'}")) },
    // A node appended to <html> outside body is observed.
    { name: 'node outside <body> dropped', source: port((s) => s.replace('document.documentElement.appendChild(n);', '')) },
    // Enter on a link activates it (keyboard activation).
    { name: 'Enter activation blocked', source: port((s) => s.replace('<a href="#more" onClick', '<a href="#more" onKeyDown={(e) => { if (e.key === \'Enter\') e.preventDefault(); }} onClick')) },
    // Deep state behind a button whose name changes on each click.
    { name: 'note at >5 (name-changing button)', source: port((s) => s.replace('@if (count > 3)', '@if (count > 5)')) },
    // Reset goes to 0 instead of start: the recorded scenarios use start 2 and see it.
    { name: 'reset ignores start', source: port((s) => s.replace('setCount(start)', 'setCount(0)')) },
    // Ignores step from an imported props type: perturbed props find it.
    { name: 'ignores step (imported props type)', source: port((s) => s.replace('setCount(count + step)', 'setCount(count + (step > 1 ? 2 : 1))')), gateOnly: true },
  ],
  needs: ['react', 'react-dom', 'octane'],
};
