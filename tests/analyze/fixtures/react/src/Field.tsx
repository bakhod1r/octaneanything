import React, { forwardRef, useEffect, useState } from 'react';
import { Button } from './Button';

export const Field = forwardRef<HTMLInputElement, { items: string[] }>(function Field({ items }, ref) {
  const [text, setText] = useState('');
  useEffect(() => {
    console.log(text);
  });
  const count = items.length;
  return (
    <label>
      <input ref={ref} value={text} onChange={(e) => { e.persist(); setText(e.target.value); console.log(e.nativeEvent); }} />
      <textarea onChange={() => {}} />
      {count && <b>{count}</b>}
      <Button label="ok" />
    </label>
  );
});
