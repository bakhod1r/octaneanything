import { useState } from 'octane';
export function Toggle() @{ const [on, setOn] = useState(false); <button onClick={() => setOn(!on)}>{on ? 'On' : 'Off'}</button> }
