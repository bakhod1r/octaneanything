import { useState, useEffect } from 'octane';

interface Item {
  id: number;
  text: string;
  done: boolean;
}

// Port of TodoList.jsx (Preact). The two signals become state: `added` is shown,
// so it must re-render; `nextId` is only read in handlers.
export function TodoList({ title = 'Todo', initial = [], onCount }: { title?: string; initial?: string[]; onCount?: (n: number) => void }) @{
  const [items, setItems] = useState<Item[]>(() => initial.map((text, i) => ({ id: i + 1, text, done: false })));
  const [draft, setDraft] = useState('');
  const [filter, setFilter] = useState('all');
  const [nextId, setNextId] = useState(initial.length + 1);
  const [added, setAdded] = useState(0);

  const open = items.filter((t) => !t.done).length;
  useEffect(() => {
    onCount?.(open);
  }, [open, onCount]);

  function add(e: SubmitEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setItems((prev) => [...prev, { id: nextId, text, done: false }]);
    setNextId(nextId + 1);
    setAdded(added + 1);
    setDraft('');
  }

  const shown = items.filter((t) => (filter === 'all' ? true : filter === 'open' ? !t.done : t.done));

  <section class="todo">
    <h2>{title}</h2>
    <form onSubmit={add}>
      <input aria-label="New item" value={draft} onInput={(e) => setDraft(e.currentTarget.value)} />
      <button type="submit" disabled={!draft.trim()}>Add</button>
    </form>
    <label>
      {'Show'}
      <select aria-label="Filter" value={filter} onChange={(e) => setFilter(e.currentTarget.value)}>
        <option value="all">All</option>
        <option value="open">Open</option>
        <option value="done">Done</option>
      </select>
    </label>
    <ul>
      @for (const t of shown; key t.id) {
        <li class={t.done ? 'done' : undefined}>
          <input type="checkbox" aria-label={'Done ' + t.text} checked={t.done} onChange={() => setItems((prev) => prev.map((x) => (x.id === t.id ? { ...x, done: !x.done } : x)))} />
          <span>{t.text}</span>
          <button type="button" aria-label={'Remove ' + t.text} onClick={() => setItems((prev) => prev.filter((x) => x.id !== t.id))}>
            {'x'}
          </button>
        </li>
      }
    </ul>
    <p class="status">
      {open}
      {' open, '}
      {added}
      {' added'}
    </p>
  </section>
}
