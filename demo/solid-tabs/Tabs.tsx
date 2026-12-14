import { createSignal, For, Show } from 'solid-js';

export interface Tab {
  id: string;
  title: string;
  body: string;
}

export function Tabs(props: { tabs: Tab[]; initial?: string; onSelect?: (id: string) => void }) {
  const [active, setActive] = createSignal(props.initial ?? props.tabs[0]?.id);
  const current = () => props.tabs.find((t) => t.id === active());

  function select(id: string) {
    setActive(id);
    props.onSelect?.(id);
  }

  function onKeyDown(e: KeyboardEvent) {
    const n = props.tabs.length;
    if (!n) return;
    const i = props.tabs.findIndex((t) => t.id === active());
    if (e.key === 'ArrowRight') select(props.tabs[(i + 1) % n]!.id);
    if (e.key === 'ArrowLeft') select(props.tabs[(i - 1 + n) % n]!.id);
  }

  return (
    <div class="tabs">
      <div role="tablist" onKeyDown={onKeyDown}>
        <For each={props.tabs}>
          {(t) => (
            <button role="tab" aria-selected={active() === t.id ? 'true' : 'false'} tabindex={active() === t.id ? 0 : -1} onClick={() => select(t.id)}>
              {t.title}
            </button>
          )}
        </For>
      </div>
      <Show when={current()} fallback={<p class="empty">Nothing selected</p>}>
        {(tab) => <section role="tabpanel">{tab().body}</section>}
      </Show>
    </div>
  );
}
