import { useState } from 'octane';
export function W() @{ const [n, setN] = useState(0); <div><p><b>{'Total'}</b><i>{n}</i></p><button onClick={() => setN(n + 1)}>{'Add'}</button></div> }
