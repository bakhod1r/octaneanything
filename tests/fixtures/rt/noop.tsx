import { useState } from 'react';

export function Counter({ start = 0, step = 1, label = 'Count' }: { start?: number; step?: number; label?: string }) {
  const [count, setCount] = useState(start);
  return (
    <div className="counter">
      <button onClick={() => setCount(count + step)}>{label + ': ' + count}</button>
      {count > 3 ? <p className="note">That is a lot.</p> : null}
      <button onClick={() => setCount(start)} disabled={count === start}>Reset</button>
    </div>
  );
}
