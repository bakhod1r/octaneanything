import { useState } from 'react';
import { fmt } from './fmt';
export function H() { const [n, setN] = useState(0); return <button onClick={() => setN(n + 1)}>{fmt(n)}</button>; }
