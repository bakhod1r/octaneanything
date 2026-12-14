import { useState } from 'react';
type Todo = { id: number; text: string; done: boolean };
export function TodoList({ onCount }: { onCount?: (n: number) => void }) {
  const [todos, setTodos] = useState<Todo[]>([]);
  const [text, setText] = useState('');
  const add = () => {
    if (!text.trim()) return;
    const next = [...todos, { id: todos.length + 1, text, done: false }];
    setTodos(next); setText(''); onCount?.(next.length);
  };
  return (
    <div>
      <input aria-label="new" value={text} onChange={(e) => setText(e.target.value)} />
      <button onClick={add}>add</button>
      {todos.length === 0 && <p>empty</p>}
      <ul>
        {todos.map((t) => (
          <li key={t.id} className={t.done ? 'done' : ''}>
            <label><input type="checkbox" checked={t.done} onChange={() => setTodos(todos.map((x) => x.id === t.id ? { ...x, done: !x.done } : x))} />{t.text}</label>
          </li>
        ))}
      </ul>
    </div>
  );
}
