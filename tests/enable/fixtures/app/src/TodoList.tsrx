import { useState } from 'octane';
import { TodoItem } from './TodoItem';
type Todo = { id: number; text: string; done: boolean };
export function TodoList({ initial = [] }: { initial?: string[] }) @{
  const [todos, setTodos] = useState<Todo[]>(() => initial.map((text, i) => ({ id: i + 1, text, done: false })));
  const [text, setText] = useState('');
  const add = () => {
    if (!text.trim()) return;
    setTodos([...todos, { id: todos.length + 1, text, done: false }]);
    setText('');
  };
  <section class="todo-list">
    <input aria-label="new todo" value={text} onInput={(e) => setText(e.currentTarget.value)} />
    <button onClick={add}>add</button>
    <ul>
      {todos.map((t) => (
        <TodoItem key={t.id} item={t}
          onToggle={(id) => setTodos(todos.map((x) => (x.id === id ? { ...x, done: !x.done } : x)))}
          onRemove={(id) => setTodos(todos.filter((x) => x.id !== id))} />
      ))}
    </ul>
    <p class="left">{String(todos.filter((t) => !t.done).length)} left</p>
  </section>
}
