// Preact (core) original: hooks, a controlled form, a keyed list, a signal.
import { useState, useEffect } from 'preact/hooks';
import { useSignal } from '@preact/signals';

export function TodoList({ title = 'Todo', initial = [], onCount }) {
  const [items, setItems] = useState(() => initial.map((text, i) => ({ id: i + 1, text, done: false })));
  const [draft, setDraft] = useState('');
  const [filter, setFilter] = useState('all');
  const nextId = useSignal(initial.length + 1);
  const added = useSignal(0);

  const open = items.filter((t) => !t.done).length;
  useEffect(() => {
    onCount?.(open);
  }, [open, onCount]);

  function add(e) {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setItems((prev) => [...prev, { id: nextId.value, text, done: false }]);
    nextId.value++;
    added.value++;
    setDraft('');
  }

  const shown = items.filter((t) => (filter === 'all' ? true : filter === 'open' ? !t.done : t.done));

  return (
    <section class="todo">
      <h2>{title}</h2>
      <form onSubmit={add}>
        <input aria-label="New item" value={draft} onInput={(e) => setDraft(e.currentTarget.value)} />
        <button type="submit" disabled={!draft.trim()}>Add</button>
      </form>
      <label>
        Show
        <select aria-label="Filter" value={filter} onChange={(e) => setFilter(e.currentTarget.value)}>
          <option value="all">All</option>
          <option value="open">Open</option>
          <option value="done">Done</option>
        </select>
      </label>
      <ul>
        {shown.map((t) => (
          <li key={t.id} class={t.done ? 'done' : undefined}>
            <input type="checkbox" aria-label={'Done ' + t.text} checked={t.done} onChange={() => setItems((prev) => prev.map((x) => (x.id === t.id ? { ...x, done: !x.done } : x)))} />
            <span>{t.text}</span>
            <button type="button" aria-label={'Remove ' + t.text} onClick={() => setItems((prev) => prev.filter((x) => x.id !== t.id))}>
              x
            </button>
          </li>
        ))}
      </ul>
      <p class="status">
        {open} open, {added} added
      </p>
    </section>
  );
}
