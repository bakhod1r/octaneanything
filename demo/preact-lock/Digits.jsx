// Repro: a controlled input that rejects an edit. Preact 10 leaves the rejected
// text in the DOM; React and Octane snap the input back to the state value.
import { useState } from 'preact/hooks';
export function Digits() {
  const [v, setV] = useState('');
  return (
    <div>
    <label>
      Digits
      <input value={v} onInput={(e) => { const x = e.currentTarget.value; if (/^[0-9]*$/.test(x)) setV(x); }} />
    </label>
      <output>{v}</output>
  </div>
  );
}
