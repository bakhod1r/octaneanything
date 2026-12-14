<script>
  import { createEventDispatcher, setContext } from 'svelte';
  import { writable } from 'svelte/store';
  export let value = 0;
  export let max = 5;
  export let label;
  const dispatch = createEventDispatcher();
  const theme = writable('light');
  setContext('theme', theme);
  $: stars = Array.from({ length: max }, (_, i) => i < value);
  function pick(n) {
    value = n;
    dispatch('change', n);
  }
</script>

<div class="rating">
  {#each stars as on, i}
    <button on:click={() => pick(i + 1)} class:on>{i + 1}</button>
  {/each}
  <span>{$theme}</span>
</div>
