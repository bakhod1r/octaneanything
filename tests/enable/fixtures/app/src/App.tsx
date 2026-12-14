import { TodoList } from './TodoList';
import { Counter } from './Counter';
export function App() {
  return (
    <main>
      <h1>Todos</h1>
      <TodoList initial={['milk', 'eggs']} />
      <Counter />
    </main>
  );
}
