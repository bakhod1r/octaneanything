import { useState } from 'react';
import { createPortal } from 'react-dom';
export function P() { const [open, setOpen] = useState(false); return <div><button onClick={() => setOpen(!open)}>Toggle</button>{open ? createPortal(<div role="dialog">Danger: delete everything?</div>, document.body) : null}</div>; }
