import { useState } from 'react';
export function TodoList({ initial = [], onChange }) {
  const [items, setItems] = useState(initial.map((t, i) => ({ id: i, text: t, done: false })));
  const [draft, setDraft] = useState('');
  const update = (next) => { setItems(next); onChange?.(next.map((i) => i.text)); };
  const add = () => { if (!draft.trim()) return; update([...items, { id: Date.now() + Math.random(), text: draft.trim(), done: false }]); setDraft(''); };
  return (
    <section>
      <h2>Todos ({items.filter((i) => !i.done).length} left)</h2>
      <input placeholder="What needs doing?" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
      <button onClick={add}>Add</button>
      <ul>
        {items.map((it) => (
          <li key={it.id} className={it.done ? 'done' : ''}>
            <label><input type="checkbox" checked={it.done} onChange={() => setItems(items.map((x) => x === it ? { ...x, done: !x.done } : x))} />{it.text}</label>
            <button onClick={() => update(items.filter((x) => x !== it))}>Delete</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
