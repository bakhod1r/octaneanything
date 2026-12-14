import { useEffect, useRef, useState } from 'react';
export function RenderCount() {
  const renders = useRef(0);
  const [n, setN] = useState(0);
  const [log, setLog] = useState('');
  useEffect(() => { renders.current += 1; document.title = 'n=' + n; });
  return (
    <div>
      <button onClick={() => setN(n + 1)}>bump</button>
      <button onClick={() => setLog(document.title)}>read</button>
      <span>{log}</span>
    </div>
  );
}
