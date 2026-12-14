import { createSignal } from 'solid-js';

export function Clean(props: { label: string }) {
  const [on, setOn] = createSignal(false);
  return <button onClick={() => setOn(!on())}>{props.label}</button>;
}
