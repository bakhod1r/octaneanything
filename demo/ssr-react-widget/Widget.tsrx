import { useState } from 'octane';

export function Widget({ title, items, initialName = '', plan = 'pro' }: {
  title: string; items: { id: number; name: string; done?: boolean }[]; initialName?: string; plan?: string;
}) @{
  const [count, setCount] = useState(0);
  const [name, setName] = useState(initialName);
  const [agree, setAgree] = useState(true);

  <>
  <section class="widget" data-kind="demo">
    <h2>{title}</h2>
    <p class="count">Count: {count}</p>
    <button type="button" disabled={count >= 3} onClick={() => setCount(count + 1)}>Add</button>
    @if (count > 0) {
      <p class="pos">Positive & "big" <b>{count}</b></p>
    } @else {
      <p class="zero">Zero</p>
    }
    <ul>
      @for (const item of items; key item.id) {
        <li class={item.done ? 'done' : undefined}>{item.name}</li>
      }
    </ul>
    <input aria-label="Name" value={name} onInput={(e) => setName(e.currentTarget.value)} />
    <input aria-label="Agree" type="checkbox" checked={agree} onChange={(e) => setAgree(e.currentTarget.checked)} />
    <select aria-label="Plan" value={plan} onChange={() => {}}>
      <option value="free">Free</option>
      <option value="pro">Pro</option>
    </select>
    <textarea aria-label="Bio" value={'Hi ' + name} onInput={() => {}}></textarea>
    <span style={{ color: 'red', marginTop: '2px' }}>{name.length} chars</span>
  </section>
  <style>.count { font-weight: bold; }</style>
  </>
}
