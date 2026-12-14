import { useId, useState } from 'octane';
export function UseIdG({ label = 'Email' }: { label?: string }) @{
  const id = useId();
  const [v, setV] = useState('');
  <div>
    <label for={id + 'x'}>{label}</label>
    <input id={id} aria-describedby={id + '-hint'} aria-labelledby="static-lab" value={v} onInput={(e) => setV(e.currentTarget.value)} />
    <p id={id + '-hint'}>{v}</p>
    <span id="static-lab">{'lab'}</span>
  </div>
}
