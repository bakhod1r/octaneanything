import { useEffect, useRef, useState } from 'react';
export function SearchBox({ onSearch, delay = 300 }) {
  const [q, setQ] = useState('');
  const [caps, setCaps] = useState(false);
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } const t = setTimeout(() => onSearch?.(q), delay); return () => clearTimeout(t); }, [q]);
  return (
    <div>
      <label htmlFor="sb-q">Search</label>
      <input id="sb-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => setCaps(e.shiftKey)} />
      {caps && <small>Shift held</small>}
      <label htmlFor="sb-scope">Scope</label>
      <input id="sb-scope" defaultValue="all" />
      <label htmlFor="sb-file">Attachment</label>
      <input id="sb-file" type="file" onChange={(e) => setQ(e.target.files[0]?.name ?? '')} />
      <span title="Help" onMouseEnter={(e) => e.currentTarget.setAttribute('data-open', '')} onMouseLeave={(e) => e.currentTarget.removeAttribute('data-open')}>?</span>
    </div>
  );
}
