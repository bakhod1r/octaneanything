<script>
  // Svelte 4 original: class component, export let props, $: reactivity,
  // createEventDispatcher, a bind:-able prop, onMount, a keyed each.
  import { createEventDispatcher, onMount } from 'svelte';

  export let max = 5;
  export let value = 0;
  export let label = 'Rating';
  // bind:-able: written by the component, read by a parent through bind:last.
  export let last = 0;

  const dispatch = createEventDispatcher();
  let hover = 0;
  let ready = false;
  let current;
  $: current = value;

  onMount(() => {
    ready = true;
  });

  $: stars = Array.from({ length: max }, (_, i) => i + 1);
  $: shown = hover || current;
  $: words = shown === 0 ? 'none' : shown === max ? 'perfect' : shown + ' of ' + max;

  function pick(n) {
    current = n === current ? 0 : n;
    last = current;
    dispatch('change', current);
  }
</script>

<div class="rating" class:ready>
  <span id="rating-label">{label}</span>
  <div role="radiogroup" aria-labelledby="rating-label">
    {#each stars as n (n)}
      <button
        type="button"
        role="radio"
        aria-checked={n === current ? 'true' : 'false'}
        aria-label={'Star ' + n}
        class:lit={n <= shown}
        on:click={() => pick(n)}
        on:mouseenter={() => (hover = n)}
        on:mouseleave={() => (hover = 0)}>{n <= shown ? '★' : '☆'}</button>
    {/each}
  </div>
  <p>{words}</p>
  {#if current > 0}
    <button type="button" on:click={() => pick(current)}>Clear</button>
  {/if}
</div>

<style>
  .lit { color: gold; }
</style>
