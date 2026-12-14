import { useState } from 'preact/hooks';

// positive: the setter runs only when the edit is accepted
export function Digits() {
  const [v, setV] = useState('');
  return <input value={v} onInput={(e) => { if (/^\d*$/.test(e.currentTarget.value)) setV(e.currentTarget.value); }} />;
}

// positive: early return before the setter
export function EarlyReturn() {
  const [v, setV] = useState('');
  function onInput(e: Event) {
    const next = (e.target as HTMLInputElement).value;
    if (next.length > 5) return;
    setV(next);
  }
  return <input value={v} onInput={onInput} />;
}

// positive: ternary / filtered value
export function Filtered() {
  const [v, setV] = useState('');
  return <textarea value={v} onInput={(e) => setV(e.currentTarget.value.replace(/\s/g, ''))} />;
}

// negative: the setter always receives the typed text
export function Plain() {
  const [v, setV] = useState('');
  return <input value={v} onInput={(e) => setV(e.currentTarget.value)} />;
}

// negative: conditional call, but of a different state (the error flag), the value is always stored
export function Flag() {
  const [v, setV] = useState('');
  const [bad, setBad] = useState(false);
  return (
    <div>
      <input value={v} onInput={(e) => { setV(e.currentTarget.value); if (!e.currentTarget.value) setBad(true); }} />
      {bad && <p>required</p>}
    </div>
  );
}

// negative: uncontrolled (no value attribute)
export function Uncontrolled() {
  const [, setV] = useState('');
  return <input onInput={(e) => { if (e.currentTarget.value) setV(e.currentTarget.value); }} />;
}
