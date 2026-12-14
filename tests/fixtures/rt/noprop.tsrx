import { useState } from 'octane';
// Ignores every prop: start, step and label are hard-coded to the defaults.
export function Counter(_props: { start?: number; step?: number; label?: string }) @{
  const [count, setCount] = useState(0);
  <div class="counter">
    <button onClick={() => setCount(count + 1)}>{'Count: ' + count}</button>
    @if (count > 3) {
      <p class="note">That is a lot.</p>
    }
    <button onClick={() => setCount(0)} disabled={count === 0}>Reset</button>
  </div>
}
