import { createSignal, flush } from 'solid-js';

// positive: second write reads the first one's old value
export function Twice() {
  const [n, setN] = createSignal(0);
  const add = () => {
    setN(n() + 1);
    setN(n() + 1);
  };
  return <button onClick={add}>{n()}</button>;
}

// positive: read after write
export function ReadAfter() {
  const [n, setN] = createSignal(0);
  function bump() {
    setN(5);
    console.log(n());
  }
  return <button onClick={bump}>{n()}</button>;
}

// negative: one write per block, functional update, flush between
export function Fine() {
  const [n, setN] = createSignal(0);
  const [m, setM] = createSignal(0);
  const a = () => setN((x) => x + 1);
  const b = () => { setN(n() + 1); flush(); setN(n() + 1); };
  const c = () => { if (n() > 1) setM(1); else setM(2); };
  return <button onClick={() => { a(); b(); c(); }}>{n()}{m()}</button>;
}
