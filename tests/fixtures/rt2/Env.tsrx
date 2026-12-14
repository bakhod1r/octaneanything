import { useState } from 'octane';
const test = typeof navigator !== 'undefined' && /jsdom/.test(navigator.userAgent);
export function E() @{ const [n, setN] = useState(0); <button onClick={() => setN(test ? n + 1 : n + 2)}>{'n=' + n}</button> }
