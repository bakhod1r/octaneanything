import { createResource, createSignal, onCleanup, Show, For, Index } from 'solid-js';
import { createStore } from 'solid-js/store';
import { Clean } from './Clean';

export function Counter({ start, items }: { start: number; items: string[] }) {
  const [n, setN] = createSignal(start);
  const [data] = createResource(() => fetch('/x'));
  const [state] = createStore({ a: 1 });
  const t = setInterval(() => setN(n() + 1), 1000);
  onCleanup(() => clearInterval(t));
  return (
    <div use:tooltip>
      <Show when={data()}>{state.a}</Show>
      <For each={items}>{(i) => <li>{i}</li>}</For>
      <Index each={items}>{(i) => <li>{i()}</li>}</Index>
      <Clean label="x" />
    </div>
  );
}
