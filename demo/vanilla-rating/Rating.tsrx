import { useLayoutEffect, useRef, useState } from 'octane';

// Port of rating.js. Same props; `initial` seeds the value once.
export function Rating({ max = 5, label = 'Rating', initial = 0, onChange }: {
  max?: number;
  label?: string;
  initial?: number;
  onChange?: (value: number) => void;
}) @{
  const [value, setValue] = useState(initial);
  // The original clamps its value to `max` on every update() from its owner,
  // but not when it is created: an out-of-range `initial` shows as is until then.
  const mounted = useRef(false);
  useLayoutEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (value > max) setValue(max);
  }, null);

  function set(next: number) {
    setValue(next);
    onChange?.(next);
  }

  const stars = Array.from({ length: max }, (_, k) => k + 1);

  <div class="rating">
    <div role="group" aria-label={label}>
      @for (const i of stars; key i) {
        <button
          type="button"
          aria-label={i + (i === 1 ? ' star' : ' stars')}
          aria-pressed={String(i === value)}
          onClick={() => set(i === value ? 0 : i)}
        >
          {i <= value ? '★' : '☆'}
        </button>
      }
    </div>
    <p>{value === 0 ? 'Not rated' : value + ' of ' + max}</p>
    @if (value > 0) {
      <button type="button" onClick={() => set(0)}>Clear</button>
    }
  </div>
}
