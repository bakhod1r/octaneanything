import { useState, useEffect } from 'octane';

// Port of Rating.svelte (Svelte 4). `current` follows the `value` prop only when
// the prop changes (`$: current = value`). `last` is bind:-able: its writes reach
// the parent through onLastChange (the interface map turns `onbind:last` into it).
// The dispatcher's `change` event is onChange. Svelte 4 prints an undefined
// text expression as "undefined", hence String(label).
//
// Svelte 4 props: `export let x = d` applies the default once, at creation. A
// prop the parent passed and later drops becomes undefined (it is not reset
// to the default), so `ever` remembers which props were ever given.
export function Rating({ max: maxProp, value: valueProp, label: labelProp, onChange, onLastChange }: { max?: number; value?: number; label?: string; onChange?: (v: number) => void; onLastChange?: (v: number) => void }) @{
  const [ever, setEver] = useState({ max: maxProp !== undefined, value: valueProp !== undefined, label: labelProp !== undefined });
  if ((maxProp !== undefined && !ever.max) || (valueProp !== undefined && !ever.value) || (labelProp !== undefined && !ever.label)) {
    setEver({ max: ever.max || maxProp !== undefined, value: ever.value || valueProp !== undefined, label: ever.label || labelProp !== undefined });
  }
  const max = maxProp === undefined && !ever.max ? 5 : (maxProp as number);
  const label = labelProp === undefined && !ever.label ? 'Rating' : (labelProp as string);
  const initialValue = valueProp ?? 0;
  const [value, setValue] = useState<number | undefined>(initialValue);
  const [seen, setSeen] = useState<number | undefined>(valueProp);
  const [last, setLast] = useState(0);
  const [hover, setHover] = useState(0);
  const [ready, setReady] = useState(false);
  if (seen !== valueProp) {
    setSeen(valueProp);
    setValue(valueProp === undefined && !ever.value ? 0 : valueProp);
  }

  useEffect(() => {
    setReady(true);
  }, []);

  const stars = Array.from({ length: max }, (_, i) => i + 1);
  const shown = hover || value;
  const v = value as number;
  const words = shown === 0 ? 'none' : shown === max ? 'perfect' : shown + ' of ' + max;

  function pick(n: number) {
    const next = n === v ? 0 : n;
    setValue(next);
    if (next !== last) onLastChange?.(next);
    setLast(next);
    onChange?.(next);
  }

  <div class={ready ? 'rating ready' : 'rating'}>
    <span id="rating-label">{String(label)}</span>
    <div role="radiogroup" aria-labelledby="rating-label">
      @for (const n of stars; key n) {
        <button
          type="button"
          role="radio"
          aria-checked={n === value ? 'true' : 'false'}
          aria-label={'Star ' + n}
          class={n <= shown ? 'lit' : undefined}
          onClick={() => pick(n)}
          onMouseEnter={() => setHover(n)}
          onMouseLeave={() => setHover(0)}
        >
          {n <= shown ? '★' : '☆'}
        </button>
      }
    </div>
    <p>{words}</p>
    @if (v > 0) {
      <button type="button" onClick={() => pick(v)}>{'Clear'}</button>
    }
  </div>
}
