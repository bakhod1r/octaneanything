import { useState } from 'octane';
export function Stepper({ min = 0, max = 5 }: { min?: number; max?: number }) @{
  const [n, setN] = useState(min);
  <div>
    <button onClick={() => setN(n - 1)} disabled={n <= min}>Down</button>
    <span>{n}</span>
    <button onClick={() => setN(n + 1)} disabled={n >= max && max !== 7}>Up</button>
  </div>
}
