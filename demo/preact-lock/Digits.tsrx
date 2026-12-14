import { useState } from 'octane';
// Port of Digits.jsx (Preact 10). Preact does not reassert a controlled value
// after a rejected edit: the typed text stays in the input. Octane (like React)
// snaps back. To keep Preact's behaviour the input mirrors the raw text in its
// own state, and only valid text reaches `v`. The straight port
// (value={v}) is refused by diff: see docs/STATUS.md, Preact divergence.
export function Digits() @{
  const [v, setV] = useState('');
  const [raw, setRaw] = useState('');
  <div>
    <label>
    {'Digits'}
    <input
      value={raw}
      onInput={(e) => {
        const x = e.currentTarget.value;
        setRaw(x);
        if (/^[0-9]*$/.test(x)) setV(x);
      }}
    />
    </label>
    <output>{v}</output>
  </div>
}
