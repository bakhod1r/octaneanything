import { createSignal } from 'solid-js';
export function Pill() { const [a] = createSignal(1); return <b>{a()}</b>; }
