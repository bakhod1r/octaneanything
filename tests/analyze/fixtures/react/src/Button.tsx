import { useEffect, useState } from 'react';

export function Button({ label }: { label: string }) {
  const [isOpen, setOpen] = useState(false);
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    document.title = label;
  }, [label]);
  return (
    <div>
      <button onClick={() => setOpen(!isOpen)}>{label}</button>
      {isOpen && <span>open</span>}
      {label.length > 0 && <i>has label</i>}
      <input type="checkbox" checked={checked} onChange={() => setChecked(!checked)} />
    </div>
  );
}
