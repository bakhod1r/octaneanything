import { useEffect, useState } from 'preact/hooks';
import { Children, forwardRef } from 'preact/compat';

// shared React detectors, reported under the preact- prefix
export const Field = forwardRef<HTMLInputElement, { items: unknown[] }>(function Field(props, ref) {
  const [n, setN] = useState(0);
  useEffect(() => { document.title = String(n); });
  for (const it of props.items) {
    useState(it);
  }
  return <div ref={ref as never}>{Children.map(props.items as never, (c) => c)}{n && <i />}</div>;
});

export function Clean({ label }: { label: string }) {
  const [on, setOn] = useState(false);
  useEffect(() => { document.title = label; }, [label]);
  return <button onClick={() => setOn(!on)}>{on ? 'on' : label}</button>;
}
