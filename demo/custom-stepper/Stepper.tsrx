import { useLayoutEffect, useRef, useState } from 'octane';

// Port of stepper.js. Like the widget: the starting value is shown as given,
// and every options update from the owner clamps the value (reporting the
// clamp through onChange).
export function Stepper({ min = 0, max = 10, value: initial = 0, onChange }: {
  min?: number;
  max?: number;
  value?: number;
  onChange?: (value: number) => void;
}) @{
  const [value, setValue] = useState(initial);
  const clamp = (v: number) => Math.max(min, Math.min(max, v));

  function set(v: number) {
    const next = clamp(v);
    if (next === value) return;
    setValue(next);
    onChange?.(next);
  }

  const mounted = useRef(false);
  useLayoutEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    set(value);
  }, null);

  <div class="stepper">
    <button data-act="dec" aria-label="Decrease" disabled={value <= min} onClick={() => set(value - 1)}>-</button>
    <span class="value">{String(value)}</span>
    <button data-act="inc" aria-label="Increase" disabled={value >= max} onClick={() => set(value + 1)}>+</button>
  </div>
}
