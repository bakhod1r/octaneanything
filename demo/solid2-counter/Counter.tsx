// Solid 2 original: signals, derived values, Show, For (keyed), delegated events.
import { createSignal, For, Show } from 'solid-js';

export function Counter(props: { label?: string; step?: number; max?: number; onChange?: (n: number) => void }) {
  const [n, setN] = createSignal(0);
  const [history, setHistory] = createSignal<number[]>([]);
  const step = () => props.step ?? 1;
  const atMax = () => props.max !== undefined && n() >= props.max;

  function bump(d: number) {
    const v = n() + d;
    setN(v);
    setHistory([...history(), v]);
    props.onChange?.(v);
  }

  return (
    <div class="counter">
      <span>{(props.label ?? 'Count') + ': ' + n()}</span>
      <button type="button" disabled={atMax()} onClick={() => bump(step())}>
        {'+' + step()}
      </button>
      <button type="button" onClick={() => bump(-step())}>
        {'-' + step()}
      </button>
      <Show when={history().length > 0} fallback={<p class="empty">No changes</p>}>
        <ol>
          <For each={history()}>{(v) => <li>{v()}</li>}</For>
        </ol>
      </Show>
    </div>
  );
}
