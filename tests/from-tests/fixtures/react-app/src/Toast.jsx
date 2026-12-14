import { useEffect, useState } from 'react';
export function Toast({ message, duration = 3000, onDismiss }) {
  const [open, setOpen] = useState(true);
  useEffect(() => { if (!open) return; const t = setTimeout(() => { setOpen(false); onDismiss?.('timeout'); }, duration); return () => clearTimeout(t); }, [open, duration]);
  if (!open) return null;
  return <div role="status">{message}<button onClick={() => { setOpen(false); onDismiss?.('click'); }}>Dismiss</button></div>;
}
