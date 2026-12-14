<script>
  export let value = 0;
  $: doubled = value * 2;
</script>

<p>{doubled}</p>
