import { useState } from 'octane';

// Port of Counter.tsx (Solid 2). Props are read live in Solid; here the
// component re-renders with new props.
export function Counter({ label, step: stepProp, max, onChange }: { label?: string; step?: number; max?: number; onChange?: (n: number) => void }) @{
  const [n, setN] = useState(0);
  const [history, setHistory] = useState<number[]>([]);
  const step = stepProp ?? 1;
  const atMax = max !== undefined && n >= max;

  function bump(d: number) {
    const v = n + d;
    setN(v);
    setHistory([...history, v]);
    onChange?.(v);
  }

  <div class="counter">
    <span>{(label ?? 'Count') + ': ' + n}</span>
    <button type="button" disabled={atMax} onClick={() => bump(step)}>{'+' + step}</button>
    <button type="button" onClick={() => bump(-step)}>{'-' + step}</button>
    @if (history.length > 0) {
      <ol>
        @for (const v of history; index i) {
          <li>{v}</li>
        }
      </ol>
    } @else {
      <p class="empty">No changes</p>
    }
  </div>
}
