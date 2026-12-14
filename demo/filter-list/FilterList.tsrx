import { useEffect, useState } from 'octane';

export interface Item {
  id: number;
  name: string;
  done?: boolean;
}

export function FilterList({ items, onVisibleChange }: { items: Item[]; onVisibleChange?: (count: number) => void }) @{
  const [query, setQuery] = useState('');
  const [hideDone, setHideDone] = useState(false);
  const [removed, setRemoved] = useState<number[]>([]);

  const visible = items.filter(
    (item) =>
      !removed.includes(item.id) &&
      (!hideDone || !item.done) &&
      item.name.toLowerCase().includes(query.trim().toLowerCase()),
  );

  useEffect(() => {
    document.title = visible.length + ' shown';
    onVisibleChange?.(visible.length);
  }, [visible.length]);

  <section class="filter-list">
    <input aria-label="Filter" placeholder="Filter" value={query} onInput={(e) => setQuery(e.currentTarget.value)} />
    <label>
      <input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.currentTarget.checked)} />
      {' Hide done'}
    </label>
    @if (visible.length === 0) {
      <p class="empty">No matches</p>
    } @else {
      <ul>
        @for (const item of visible; key item.id) {
          <li class={item.done ? 'done' : undefined}>
            <span>{item.name}</span>
            <button aria-label={'Remove ' + item.name} onClick={() => setRemoved([...removed, item.id])}>x</button>
          </li>
        }
      </ul>
    }
    @if (query) {
      <button onClick={() => setQuery('')}>Clear filter</button>
    }
  </section>
}
