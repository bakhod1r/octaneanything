import { useState } from 'react';
export function Counter({ start = 0, onChange }: { start?: number; onChange?: (n: number) => void }) {
  const [count, setCount] = useState(start);
  return (
    <div className="counter">
      <span>{count}</span>
      <button onClick={() => { setCount(count + 1); onChange?.(count + 1); }}>inc</button>
    </div>
  );
}
