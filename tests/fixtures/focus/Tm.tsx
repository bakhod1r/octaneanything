import { useEffect, useState } from 'react';
export function Tm() {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  useEffect(() => {
    if (!busy) return;
    const t = setTimeout(() => { setBusy(false); setDone((d) => d + 1); }, 50);
    return () => clearTimeout(t);
  }, [busy]);
  return (
    <div>
      <button disabled={busy} onClick={() => setBusy(true)}>Save</button>
      <output>{done}</output>
    </div>
  );
}
