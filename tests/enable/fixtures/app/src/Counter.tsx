import { useState } from 'react';
export function Counter() {
  const [n, setN] = useState(0);
  return <p className="counter"><button onClick={() => setN(n + 1)}>count</button><output>{n}</output></p>;
}
