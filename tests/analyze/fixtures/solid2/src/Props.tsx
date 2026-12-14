import { createStore } from 'solid-js';
import { For, Show, onCleanup } from 'solid-js';

export function List({ items, label }: { items: string[]; label: string }) {
  const [s] = createStore({ open: true });
  onCleanup(() => {});
  return (
    <Show when={s.open}>
      <For each={items}>{(i) => <li use:tip>{i}{label}</li>}</For>
    </Show>
  );
}
