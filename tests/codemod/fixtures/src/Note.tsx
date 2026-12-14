import { useState } from 'react';
import TextareaAutosize from 'react-textarea-autosize';
export function Note() {
  const [v, setV] = useState('');
  return <div><TextareaAutosize aria-label="note" value={v} onChange={(e) => setV(e.target.value)} minRows={2} /><span>{v.length} chars</span></div>;
}
