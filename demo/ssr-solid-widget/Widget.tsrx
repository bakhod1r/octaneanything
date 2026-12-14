import { useEffect, useRef, useState } from 'octane';

export function Widget({ title, items, initialName = '', plan = 'pro' }: {
  title: string; items: { id: number; name: string; done?: boolean }[]; initialName?: string; plan?: string;
}) @{
  const [count, setCount] = useState(0);
  const [name, setName] = useState(initialName);
  const [agree, setAgree] = useState(true);
  const bio = useRef<HTMLTextAreaElement | null>(null);
  const planEl = useRef<HTMLSelectElement | null>(null);
  // The original's one-way `value={...}` writes the property only when its expression changes; user edits persist in between.
  useEffect(() => {
    if (bio.current && bio.current.value !== 'Hi ' + name) bio.current.value = 'Hi ' + name;
  }, [name]);
  // Same for <select value={plan}>: written when `plan` changes; no matching option selects nothing (selectedIndex -1).
  useEffect(() => {
    const el = planEl.current;
    if (!el) return;
    const i = Array.from(el.options).findIndex((o) => o.value === plan);
    if (el.selectedIndex !== i) el.selectedIndex = i;
  }, [plan]);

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
    <select aria-label="Plan" ref={planEl} defaultValue={plan}>
      <option value="free">Free</option>
      <option value="pro">Pro</option>
    </select>
    <textarea aria-label="Bio" ref={bio} defaultValue={'Hi ' + name}></textarea>
    <span style={{ color: 'red', marginTop: '2px' }}>{name.length} chars</span>
  </section>
  <style>.count { font-weight: bold; }</style>
  </>
}
