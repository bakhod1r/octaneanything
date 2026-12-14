import { useState } from 'react';
export function Counter({ initial = 0, step = 1, onChange, label = 'Count' }) {
  const [n, setN] = useState(initial);
  const set = (v) => { setN(v); onChange?.(v); };
  return (
    <div className="counter">
      <span className="counter__label">{label}</span>
      <output data-testid="count" tabIndex={0} onKeyDown={(e) => { if (e.key === 'ArrowUp') set(n + step); if (e.key === 'ArrowDown') set(n - step); }}>{n}</output>
      <button onClick={() => set(n - step)}>Decrement</button>
      <button onClick={() => set(n + step)}>Increment</button>
      <button className="reset" onClick={() => set(initial)} title="Reset">↺</button>
    </div>
  );
}
