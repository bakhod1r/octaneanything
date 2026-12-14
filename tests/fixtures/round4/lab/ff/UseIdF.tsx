import { useId, useState } from 'react';
export function UseIdF({ label = 'Email' }: { label?: string }) {
  const id = useId();
  const [v, setV] = useState('');
  return <div><label htmlFor={id}>{label}</label><input id={id} value={v} onChange={(e) => setV(e.target.value)} /><p aria-describedby={id}>{v}</p></div>;
}
