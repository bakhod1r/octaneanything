import { useEffect, useState } from 'react';

export function SearchBox({ delay = 300, seconds = 3 }: { delay?: number; seconds?: number }) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [runs, setRuns] = useState(0);
  const [running, setRunning] = useState(false);
  const [left, setLeft] = useState(seconds);

  // Debounce: commit the text `delay` ms after the last keystroke.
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
