<script lang="ts">
  let { initial = 20, onChange }: { initial?: number; onChange?: (celsius: number, fahrenheit: number) => void } = $props();

  let celsius = $state(initial);
  const fahrenheit = $derived(Math.round((celsius * 9) / 5 + 32));
  const label = $derived(celsius <= 0 ? 'Freezing' : celsius >= 30 ? 'Hot' : 'Mild');

  $effect(() => {
    onChange?.(celsius, fahrenheit);
  });

  function step(delta: number) {
    celsius = celsius + delta;
  }
</script>

<div class="temp">
  <label for="celsius">Celsius</label>
  <input
    id="celsius"
    type="number"
    value={celsius}
    oninput={(e) => {
      const v = e.currentTarget.valueAsNumber;
      if (!Number.isNaN(v)) celsius = v;
    }}
  />
  <button onclick={() => step(-10)}>-10</button>
  <button onclick={() => step(10)}>+10</button>
  <p>{fahrenheit} °F</p>
  <p class:warn={label !== 'Mild'}>{label}</p>
</div>

<style>
  .warn { color: crimson; }
</style>
