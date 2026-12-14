import { useRef, useEffect } from 'react';
export function I() { const r = useRef<HTMLInputElement>(null); useEffect(() => { r.current!.indeterminate = true; }, []); return <label><input ref={r} type="checkbox" /> All</label>; }
