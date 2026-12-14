import { useEffect, useState } from 'react';
export function Delayed({ delay = 30, text = 'Done' }: { delay?: number; text?: string }) {
  const [on, setOn] = useState(false);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!on) return;
    const t = setTimeout(() => setShown(true), delay);
    return () => clearTimeout(t);
  }, [on, delay]);
  return (
    <div>
      <button onClick={() => { setOn(!on); setShown(false); }}>{on ? 'Stop' : 'Start'}</button>
      {shown ? <p>{text}</p> : null}
    </div>
  );
}
