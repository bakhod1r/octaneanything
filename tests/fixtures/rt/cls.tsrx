import { useState } from 'octane';
export function C() @{ const [on, setOn] = useState(false); <div><span>{'x'}</span><button onClick={() => setOn(!on)}>{'T'}</button></div> }
