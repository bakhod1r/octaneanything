import { useEffect, useState } from 'octane';
export function Delayed({ delay = 30, text = 'Done' }: { delay?: number; text?: string }) @{
  const [on, setOn] = useState(false);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!on) return;
    const t = setTimeout(() => setShown(true), delay);
    return () => clearTimeout(t);
  }, [on, delay]);
  <div>
    <button onClick={() => { setOn(!on); setShown(false); }}>{on ? 'Stop' : 'Start'}</button>
    @if (shown) {
      <p>{text}</p>
    }
  </div>
}
