import { useEffect } from 'react';
export function L({ onTick }: { onTick?: () => void }) { useEffect(() => { const id = setInterval(() => onTick?.(), 20); return () => clearInterval(id); }, []); return <button>Stop</button>; }
