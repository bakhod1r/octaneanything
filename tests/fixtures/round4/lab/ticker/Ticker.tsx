import { useEffect, useState } from 'react';
export function Ticker({ onKey }: { onKey: (k: string) => void }) {
  const [k, setK] = useState('');
  useEffect(() => {
    const h = (e: KeyboardEvent) => { setK(e.key); onKey(e.key); };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [onKey]);
  return <div><input aria-label="Box" /><p>{'Last: ' + k}</p></div>;
}
