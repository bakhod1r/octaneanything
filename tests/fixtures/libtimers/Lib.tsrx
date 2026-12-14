import { useState } from 'octane';
export function Lib() @{
  const [n, setN] = useState(0);
  <button onClick={(e) => { setN(n + 1); const el = e.currentTarget; setTimeout(() => el.setAttribute('data-t', '1'), 0); requestAnimationFrame(() => el.setAttribute('data-r', '1')); setTimeout(() => el.setAttribute('data-slow', '1'), 50); }}>{`go ${n}`}</button>
}
