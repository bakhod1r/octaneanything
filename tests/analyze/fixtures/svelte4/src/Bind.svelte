<script>
  import Rating from './Rating.svelte';
  let name = '';
  let score = 3;
  let box;
  function fade(node) { return {}; }
  function tip(node) { return { destroy() {} }; }
</script>

<input bind:value={name} bind:this={box} use:tip />
<Rating bind:value={score} label="x" />
<p transition:fade>{name}</p>
