import { useState } from 'octane';
export function P() @{ const [open, setOpen] = useState(false); <div><button onClick={() => setOpen(!open)}>{'Toggle'}</button></div> }
