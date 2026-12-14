import { useState } from 'react';
export function D() { const [n, setN] = useState(0); return <div><button onClick={() => setN(n + 1)}>Inc</button><output>{n}</output></div>; }
