import { forwardRef, useState } from 'react';
export const FancyInput = forwardRef<HTMLInputElement, { label: string; onValue?: (v: string) => void }>(
  function FancyInput({ label, onValue }, ref) {
    const [value, setValue] = useState('');
    return (
      <label className="fancy">
        {label}
        <input ref={ref} value={value} onChange={(e) => { setValue(e.target.value.toUpperCase()); onValue?.(e.target.value); }} />
        <output>{value.length}</output>
      </label>
    );
  },
);
