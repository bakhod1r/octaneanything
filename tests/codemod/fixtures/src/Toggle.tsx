import { useState } from 'react';
import { Switch } from '@headlessui/react';
export function Toggle({ onFlip }: { onFlip?: (v: boolean) => void }) {
  const [on, setOn] = useState(false);
  return <div><Switch checked={on} onChange={(v: boolean) => { setOn(v); onFlip?.(v); }} aria-label="power">{on ? 'ON' : 'OFF'}</Switch><p>{on ? 'enabled' : 'disabled'}</p></div>;
}
