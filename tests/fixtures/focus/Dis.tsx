import { useState } from 'react';
export function Dis() {
  const [off, setOff] = useState(false);
  const [n, setN] = useState(0);
  return (
    <div>
      <button disabled={off} onClick={() => { setOff(true); setN(n + 1); }}>Go</button>
      <button onClick={() => setOff(false)}>Reset</button>
      <output>{n}</output>
    </div>
  );
}
