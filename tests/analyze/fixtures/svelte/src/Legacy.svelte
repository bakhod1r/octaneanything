<script>
  import { writable } from 'svelte/store';
  import { setContext, createEventDispatcher } from 'svelte';
  import { fade } from 'svelte/transition';
  import { tooltip } from './actions.js';
  export let name = '';
  const count = writable(0);
  const dispatch = createEventDispatcher();
  setContext('k', count);
  $: upper = name.toUpperCase();
</script>

<input bind:value={name} use:tooltip />
<p transition:fade>{upper} {$count}</p>
{#await fetch('/x')}
  <span>loading</span>
{:then r}
  <span>{r.status}</span>
{/await}
