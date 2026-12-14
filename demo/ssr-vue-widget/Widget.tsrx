import { useEffect, useRef, useState } from 'octane';

export function Widget({ title, items, initialName = '', plan = 'pro' }: {
  title: string; items: { id: number; name: string; done?: boolean }[]; initialName?: string; plan?: string;
}) @{
  const [count, setCount] = useState(0);
  const [name, setName] = useState(initialName);
  const [agree, setAgree] = useState(true);
  const bio = useRef<HTMLTextAreaElement | null>(null);
  const planEl = useRef<HTMLSelectElement | null>(null);
  // Vue's one-way `value={...}`: re-written whenever the component re-renders (deps below approximate Vue's template deps); user edits persist in between.
  useEffect(() => {
    if (!bio.current) return;
    bio.current.setAttribute('value', 'Hi ' + name); // Vue also leaves a `value` attribute (see below)
    if (bio.current.value !== 'Hi ' + name) bio.current.value = 'Hi ' + name;
  }, [count, name, agree, title, items, plan]);
  // Same for <select value={plan}>: re-written on every render of the component (Vue patches the DOM value against the current expression); no matching option selects nothing (selectedIndex -1).
  useEffect(() => {
    const el = planEl.current;
    if (!el) return;
    // Vue also leaves a `value` attribute on the <select> (visible in its DOM); mirrored so the DOM is identical.
    el.setAttribute('value', plan);
    const i = Array.from(el.options).findIndex((o) => o.value === plan);
    if (el.selectedIndex !== i) el.selectedIndex = i;
  }, [count, name, agree, title, items, plan]);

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
