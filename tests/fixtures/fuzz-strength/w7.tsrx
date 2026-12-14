import { useState } from 'octane';

export function Counter({ start = 0, step = 1, label = 'Count' }: { start?: number; step?: number; label?: string }) @{
  const [count, setCount] = useState(start);
  <div class="counter">
    <button onClick={() => setCount(Math.min(12, count + step))}>{label + ': ' + count}</button>
    @if (count > 3) {
      <p class="note">That is a lot.</p>
    }
    <button onClick={() => setCount(start)} disabled={count === start}>Reset</button>
  </div>
}
