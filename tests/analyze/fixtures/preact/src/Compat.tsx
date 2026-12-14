import { useState } from 'preact/compat';

// positive: text onChange under preact/compat fires per keystroke
export function Name() {
  const [v, setV] = useState('');
  return <input type="text" value={v} onChange={(e) => setV((e.target as HTMLInputElement).value)} />;
}

// negative: a checkbox is not text entry
export function Check() {
  const [v, setV] = useState(false);
  return <input type="checkbox" checked={v} onChange={() => setV(!v)} />;
}
