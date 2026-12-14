import { createSignal } from 'solid-js';

// Solid 1 writes are immediate: not flagged
export function Twice() {
  const [n, setN] = createSignal(0);
  const add = () => { setN(n() + 1); setN(n() + 1); };
  return <button onClick={add}>{n()}</button>;
}
