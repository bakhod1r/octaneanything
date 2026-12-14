import { useEffect, useState } from 'react';

export interface Item {
  id: number;
  name: string;
  done?: boolean;
}

export function FilterList({ items, onVisibleChange }: { items: Item[]; onVisibleChange?: (count: number) => void }) {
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

  return (
    <section className="filter-list">
      <input aria-label="Filter" placeholder="Filter" value={query} onChange={(e) => setQuery(e.target.value)} />
      <label>
        <input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} /> Hide done
      </label>
      {visible.length === 0 ? (
        <p className="empty">No matches</p>
      ) : (
        <ul>
          {visible.map((item) => (
            <li key={item.id} className={item.done ? 'done' : undefined}>
              <span>{item.name}</span>
              <button aria-label={'Remove ' + item.name} onClick={() => setRemoved([...removed, item.id])}>
                x
              </button>
            </li>
          ))}
        </ul>
      )}
      {query ? <button onClick={() => setQuery('')}>Clear filter</button> : null}
    </section>
  );
}
