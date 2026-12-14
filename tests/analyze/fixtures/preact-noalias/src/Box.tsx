import { useState } from 'react';

// react and preact both installed, no alias config detectable: stays react (documented limit)
export function Box() {
  const [q, setQ] = useState('');
  return <input value={q} onChange={(e) => setQ(e.target.value)} />;
}
