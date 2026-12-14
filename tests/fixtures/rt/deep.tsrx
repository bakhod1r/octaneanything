import { useState } from 'octane';
export function D() @{ const [n, setN] = useState(0); <div><button onClick={() => setN(n >= 7 ? n : n + 1)}>{'Inc'}</button><output>{n}</output></div> }
