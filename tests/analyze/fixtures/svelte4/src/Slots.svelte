<script>
  export let items = [];
</script>

<ul>
  {#each items as item}
    <li><slot name="row" {item}>{item}</slot></li>
  {/each}
</ul>
<header><slot name="head" /></header>
<footer><slot count={items.length} /></footer>
