import { useId, useState } from 'react';
export function UseIdG({ label = 'Email' }: { label?: string }) {
  const id = useId();
  const [v, setV] = useState('');
  return (
    <div>
      <label htmlFor={id}>{label}</label>
      <input id={id} aria-describedby={id + '-hint'} aria-labelledby="static-lab" value={v} onChange={(e) => setV(e.target.value)} />
      <p id={id + '-hint'}>{v}</p>
      <span id="static-lab">lab</span>
    </div>
  );
}
