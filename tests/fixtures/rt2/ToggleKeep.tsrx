import { useState } from 'octane';
export function Toggle() @{
  const [on, setOn] = useState<boolean | null>(null);
  <div aria-expanded={on === null ? undefined : String(on)} class={on ? 'open' : undefined}>
    <button onClick={() => setOn(!on)}>{on ? 'On' : 'Off'}</button>
  </div>
}
