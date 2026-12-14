import { createSignal, For, Show } from 'solid-js';
export function Widget(props) {
  const [count, setCount] = createSignal(0);
  const [name, setName] = createSignal(props.initialName ?? '');
  const [agree, setAgree] = createSignal(true);
  return (
    <section class="widget" data-kind="demo">
      <h2>{props.title}</h2>
      <p class="count">Count: {count()}</p>
      <button type="button" disabled={count() >= 3} onClick={() => setCount(count() + 1)}>Add</button>
      <Show when={count() > 0} fallback={<p class="zero">Zero</p>}>
        <p class="pos">Positive &amp; "big" <b>{count()}</b></p>
      </Show>
      <ul>
        <For each={props.items}>{(item) => <li class={item.done ? 'done' : undefined}>{item.name}</li>}</For>
      </ul>
      <input aria-label="Name" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
      <input aria-label="Agree" type="checkbox" checked={agree()} onChange={(e) => setAgree(e.currentTarget.checked)} />
      <select aria-label="Plan" value={props.plan ?? 'pro'}>
        <option value="free">Free</option>
        <option value="pro">Pro</option>
      </select>
      <textarea aria-label="Bio" value={'Hi ' + name()}></textarea>
      <span style={{ color: 'red', 'margin-top': '2px' }}>{name().length} chars</span>
    </section>
  );
}
