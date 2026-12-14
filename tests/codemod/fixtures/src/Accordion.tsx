import { useState } from 'react';
export function Accordion({ title, body }: { title: string; body: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button onClick={() => setOpen(!open)}>{title}</button>
      {open ? <p>{body}</p> : <small>closed</small>}
    </div>
  );
}
