<script lang="ts">
  let { start = 0 } = $props();
  let n = $state(start);
  const doubled = $derived(n * 2);
  $effect(() => {
    console.log(doubled);
  });
</script>

<button onclick={() => n++}>{doubled}</button>
