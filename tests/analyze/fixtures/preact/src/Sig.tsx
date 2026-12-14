import { signal, computed, useSignal } from '@preact/signals';

const count = signal(0);
const double = computed(() => count.value * 2);

// positive: {sig} and {sig.value} in text position
export function Counter() {
  return (
    <div>
      <p>{count}</p>
      <p>{double.value}</p>
      <button onClick={() => count.value++}>+</button>
    </div>
  );
}

// positive: component-local signal
export function Local() {
  const n = useSignal(1);
  return <span>{n.value}</span>;
}

// negative: the value is read into a plain local, then rendered
export function Snapshot() {
  const n = useSignal(1);
  const shown = n.value;
  return <span>{shown}</span>;
}
