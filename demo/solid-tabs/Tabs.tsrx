import { useState } from 'octane';

export interface Tab {
  id: string;
  title: string;
  body: string;
}

// Port of Tabs.tsx (Solid). Solid reads props.tabs lazily, so a new `tabs`
// prop is seen without remounting; here the component simply re-renders.
export function Tabs({ tabs, initial, onSelect }: { tabs: Tab[]; initial?: string; onSelect?: (id: string) => void }) @{
  const [active, setActive] = useState(initial ?? tabs[0]?.id);
  const current = tabs.find((t) => t.id === active);

  function select(id: string) {
    setActive(id);
    onSelect?.(id);
  }

  function onKeyDown(e: KeyboardEvent) {
    const n = tabs.length;
    if (!n) return;
    const i = tabs.findIndex((t) => t.id === active);
    if (e.key === 'ArrowRight') select(tabs[(i + 1) % n]!.id);
    if (e.key === 'ArrowLeft') select(tabs[(i - 1 + n) % n]!.id);
  }

  <div class="tabs">
    <div role="tablist" onKeyDown={onKeyDown}>
      @for (const t of tabs; key t.id) {
        <button
          role="tab"
          aria-selected={active === t.id ? 'true' : 'false'}
          tabindex={active === t.id ? 0 : -1}
          onClick={() => select(t.id)}
        >
          {t.title}
        </button>
      }
    </div>
    @if (current) {
      <section role="tabpanel">{current.body}</section>
    } @else {
      <p class="empty">Nothing selected</p>
    }
  </div>
}
