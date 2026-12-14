<script>
  import Slots from './Slots.svelte';
</script>

<Slots let:item>
  <b slot="row">{item}</b>
</Slots>
