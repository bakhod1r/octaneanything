<script lang="ts">
  import Runes from './Runes.svelte';
  let { label } = $props();
  const price = `${label}`;
</script>

<Runes />
<p>{label} {price}</p>
