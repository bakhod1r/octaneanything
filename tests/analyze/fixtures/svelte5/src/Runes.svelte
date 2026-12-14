<script>
  let { title } = $props();
  let n = $state(0);
  let d = $derived(n * 2);
  $effect(() => { console.log(d); });
</script>

<h1>{title} {d}</h1>
