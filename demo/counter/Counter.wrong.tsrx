import { useState } from 'octane';

// A deliberately wrong port of Counter.tsx, used by the README.
// It looks right and compiles, but Reset goes back to 0 instead of `start`.
export function Counter({ start = 0, step = 1, label = 'Count' }: { start?: number; step?: number; label?: string }) @{
  const [count, setCount] = useState(start);
  <div class="counter">
    <button onClick={() => setCount(count + step)}>{label + ': ' + count}</button>
    @if (count > 3) {
      <p class="note">That is a lot.</p>
    }
    <button onClick={() => setCount(0)} disabled={count === start}>Reset</button>
  </div>
}
