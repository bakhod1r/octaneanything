import { useState } from 'octane';
export function H() @{ const [n, setN] = useState(0); <button onClick={() => setN(n + 1)}>{'Count: ' + n}</button> }
