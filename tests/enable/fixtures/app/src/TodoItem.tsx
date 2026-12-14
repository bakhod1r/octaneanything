import { useState } from 'react';
export type Todo = { id: number; text: string; done: boolean };
export function TodoItem({ item, onToggle, onRemove }: { item: Todo; onToggle: (id: number) => void; onRemove: (id: number) => void }) {
  const [stars, setStars] = useState(0);
  return (
    <li className={item.done ? 'done' : 'open'}>
      <input type="checkbox" aria-label={'toggle ' + item.text} checked={item.done} onChange={() => onToggle(item.id)} />
      <span>{item.text}</span>
      <button aria-label={'star ' + item.text} onClick={() => setStars(stars + 1)}>{'*'.repeat(stars) || 'star'}</button>
      <button aria-label={'remove ' + item.text} onClick={() => onRemove(item.id)}>x</button>
    </li>
  );
}
