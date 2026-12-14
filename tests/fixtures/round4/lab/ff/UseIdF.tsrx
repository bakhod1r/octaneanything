import { useId, useState } from 'octane';
export function UseIdF({ label = 'Email' }: { label?: string }) @{
  const id = useId();
  const [v, setV] = useState('');
  <div><label for={id}>{label}</label><input id={id} value={v} onInput={(e) => setV(e.currentTarget.value)} /><p aria-describedby={id}>{v}</p></div>
}
