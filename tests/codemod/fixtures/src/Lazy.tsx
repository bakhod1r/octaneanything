import { Suspense, useState } from 'react';
function Inner({ n }: { n: number }) { return <b>inner {n}</b>; }
export function LazyBox() {
  const [n, setN] = useState(1);
  return (
    <Suspense fallback={<i>loading</i>}>
      <Inner n={n} />
      <button onClick={() => setN(n * 2)}>double</button>
    </Suspense>
  );
}
