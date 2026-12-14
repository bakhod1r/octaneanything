// Selftest fixture for the fake clock: a debounced search plus a countdown interval, and planted
// ports whose only difference is timing (wrong delay, wrong period, missing cleanup). Recorded
// scenarios and held-out cases reach them only through `advance` steps.
import type { Fixture } from './fixtures.js';

const ORIGINAL = `import { useEffect, useState } from 'react';

export function SearchBox({ delay = 300, seconds = 3 }: { delay?: number; seconds?: number }) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [runs, setRuns] = useState(0);
  const [running, setRunning] = useState(false);
  const [left, setLeft] = useState(seconds);

  // Debounce: commit the text \`delay\` ms after the last keystroke.
  useEffect(() => {
    if (text === query) return;
    const id = setTimeout(() => {
      setQuery(text);
      setRuns((n) => n + 1);
    }, delay);
    return () => clearTimeout(id);
  }, [text, delay]);

  // Countdown: one tick per second while running; the interval is cleared on stop and unmount.
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setLeft((n) => n - 1), 1000);
    return () => clearInterval(id);
  }, [running]);

  useEffect(() => {
    if (running && left <= 0) setRunning(false);
  }, [running, left]);

  return (
    <section className="search-box">
      <label>
        Search
        <input value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <p className="status">{'Showing: ' + (query || 'nothing') + ' (' + runs + ' searches)'}</p>
      <button onClick={() => { if (running) setRunning(false); else { setLeft(seconds); setRunning(true); } }}>{running ? 'Stop timer' : 'Start timer'}</button>
      <p className="timer">{running ? left + 's left' : left <= 0 ? 'Time is up' : 'Idle'}</p>
    </section>
  );
}
`;

function port(patch: (s: string) => string = (s) => s): string {
  return patch(`import { useEffect, useState } from 'octane';

export function SearchBox({ delay = 300, seconds = 3 }: { delay?: number; seconds?: number }) @{
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [runs, setRuns] = useState(0);
  const [running, setRunning] = useState(false);
  const [left, setLeft] = useState(seconds);

  useEffect(() => {
    if (text === query) return;
    const id = setTimeout(() => {
      setQuery(text);
      setRuns((n) => n + 1);
    }, delay);
    return () => clearTimeout(id);
  }, [text, delay]);

  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setLeft((n) => n - 1), 1000);
    return () => clearInterval(id);
  }, [running]);

  useEffect(() => {
    if (running && left <= 0) setRunning(false);
  }, [running, left]);

  <section class="search-box">
    <label>
      {'Search'}
      <input value={text} onInput={(e) => setText(e.currentTarget.value)} />
    </label>
    <p class="status">{'Showing: ' + (query || 'nothing') + ' (' + runs + ' searches)'}</p>
    <button onClick={() => { if (running) setRunning(false); else { setLeft(seconds); setRunning(true); } }}>{running ? 'Stop timer' : 'Start timer'}</button>
    <p class="timer">{running ? left + 's left' : left <= 0 ? 'Time is up' : 'Idle'}</p>
  </section>
}
`);
}

const type = (text: string) => ({ do: 'type', target: { label: 'Search' }, text });
const click = (name: string) => ({ do: 'click', target: { role: 'button', name } });

export const CLOCK_FIXTURE: Fixture = {
  source: 'react',
  label: 'clock',
  files: { 'src/SearchBox.tsx': ORIGINAL },
  original: { file: 'src/SearchBox.tsx', export: 'SearchBox' },
  port: { file: 'src/SearchBox.tsrx', export: 'SearchBox' },
  unitExtra: { clock: 'fake' },
  scenarios: [
    { name: 'mount', props: {} },
    { name: 'debounce', props: {}, steps: [type('cat'), { advance: 299 }, { advance: 1 }, { advance: 5000 }] },
    { name: 'debounce-restarts', props: {}, steps: [type('do'), { advance: 200 }, type('g'), { advance: 200 }, { advance: 100 }] },
    { name: 'delay-prop', props: { delay: 200 }, steps: [type('x'), { advance: 199 }, { advance: 1 }] },
    { name: 'countdown', props: { seconds: 3 }, steps: [click('Start timer'), { advance: 999 }, { advance: 1 }, { advance: 1999 }, { advance: 1 }, { advance: 5000 }] },
    { name: 'stop-then-wait', props: { seconds: 5 }, steps: [click('Start timer'), { advance: 2500 }, click('Stop timer'), { advance: 5000 }] },
  ],
  correct: port(),
  wrong: [
    // Debounce 100 ms too long: the DOM differs only in the step that crosses 300 ms.
    { name: 'debounce delay +100ms', source: port((s) => s.replace('}, delay);', '}, delay + 100);')) },
    // Debounce never restarts: every keystroke's own timer commits (no cleanup of the timeout).
    { name: 'debounce not restarted', source: port((s) => s.replace('return () => clearTimeout(id);', 'return undefined;')) },
    // Countdown ticks every 900 ms instead of 1000.
    { name: 'interval 900ms', source: port((s) => s.replace('1000);', '900);')) },
    // Interval is not cleared on stop/unmount: it keeps ticking after Stop (and leaks past unmount).
    { name: 'interval never cleared', source: port((s) => s.replace('return () => clearInterval(id);', 'return undefined;')) },
  ],
  needs: ['react', 'react-dom', 'octane'],
};
