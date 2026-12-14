import { useEffect } from 'octane';
export function L({ onTick }: { onTick?: () => void }) @{ useEffect(() => { setInterval(() => onTick?.(), 20); }, []); <button>{'Stop'}</button> }
