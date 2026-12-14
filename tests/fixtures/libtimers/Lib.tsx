import { useState } from 'react';
import { deferMark } from 'oa-libtimer';
export function Lib() {
  const [n, setN] = useState(0);
  return <button onClick={(e) => { setN(n + 1); deferMark(e.currentTarget); }}>{`go ${n}`}</button>;
}
