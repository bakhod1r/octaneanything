import { useState } from 'react';
export function Widget({ title, items, initialName = '', plan = 'pro' }) {
  const [count, setCount] = useState(0);
  const [name, setName] = useState(initialName);
  const [agree, setAgree] = useState(true);
  return (
    <section className="widget" data-kind="demo">
      <h2>{title}</h2>
      <p className="count">Count: {count}</p>
      <button type="button" disabled={count >= 3} onClick={() => setCount(count + 1)}>Add</button>
      {count > 0 ? <p className="pos">Positive &amp; "big" <b>{count}</b></p> : <p className="zero">Zero</p>}
      <ul>
        {items.map((item) => <li key={item.id} className={item.done ? 'done' : undefined}>{item.name}</li>)}
      </ul>
      <input aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
      <input aria-label="Agree" type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
      <select aria-label="Plan" value={plan} onChange={() => {}}>
        <option value="free">Free</option>
        <option value="pro">Pro</option>
      </select>
      <textarea aria-label="Bio" value={'Hi ' + name} onChange={() => {}} />
      <span style={{ color: 'red', marginTop: '2px' }}>{name.length} chars</span>
    </section>
  );
}
