import { useState } from 'react';
export function C() { const [on, setOn] = useState(false); return <div><span className={on ? 'svelte-active' : 'svelte-idle'}>x</span><button onClick={() => setOn(!on)}>T</button></div>; }
