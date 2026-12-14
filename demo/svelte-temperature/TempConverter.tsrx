import { useEffect, useLayoutEffect, useRef, useState } from 'octane';

// Port of TempConverter.svelte. The Svelte $effect re-runs when celsius,
// fahrenheit or the onChange prop change; the omitted dependency list here is
// inferred by the Octane compiler from the same reads.
export function TempConverter({ initial = 20, onChange }: {
  initial?: number;
  onChange?: (celsius: number, fahrenheit: number) => void;
}) @{
  const [celsius, setCelsius] = useState(initial);
  const fahrenheit = Math.round((celsius * 9) / 5 + 32);
  const label = celsius <= 0 ? 'Freezing' : celsius >= 30 ? 'Hot' : 'Mild';

  useEffect(() => {
    onChange?.(celsius, fahrenheit);
  });

  // Svelte's `value={celsius}` is one-way: it writes the field when celsius
  // changes and leaves a rejected edit (an empty field) alone. A controlled
  // Octane `value` would snap the field back, so the field is uncontrolled and
  // written only when celsius changes.
  const field = useRef<HTMLInputElement | null>(null);
  useLayoutEffect(() => {
    if (field.current) field.current.value = String(celsius);
  }, [celsius]);

  <div class="temp">
    <label for="celsius">Celsius</label>
    <input
      id="celsius"
      type="number"
      ref={field}
      defaultValue={String(celsius)}
      onInput={(e) => {
        const v = e.currentTarget.valueAsNumber;
        if (!Number.isNaN(v)) setCelsius(v);
      }}
    />
    <button onClick={() => setCelsius(celsius - 10)}>-10</button>
    <button onClick={() => setCelsius(celsius + 10)}>+10</button>
    <p>{fahrenheit + ' °F'}</p>
    <p class={label !== 'Mild' ? 'warn' : ''}>{label}</p>
  </div>
}
