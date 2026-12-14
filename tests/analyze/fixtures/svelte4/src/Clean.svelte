<script>
  export let title;
  export let size;
  $$restProps;
</script>

<h1 class="t">{title}</h1>
<p>{size}</p>
<slot />
