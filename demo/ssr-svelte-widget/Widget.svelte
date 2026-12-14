<script>
  let { title, items, initialName = '', plan = 'pro' } = $props();
  let count = $state(0);
  let name = $state(initialName);
  let agree = $state(true);
</script>
<section class="widget" data-kind="demo">
  <h2>{title}</h2>
  <p class="count">Count: {count}</p>
  <button type="button" disabled={count >= 3} onclick={() => count++}>Add</button>
  {#if count > 0}
    <p class="pos">Positive &amp; "big" <b>{count}</b></p>
  {:else}
    <p class="zero">Zero</p>
  {/if}
  <ul>
    {#each items as item (item.id)}
      <li class={item.done ? 'done' : undefined}>{item.name}</li>
    {/each}
  </ul>
  <input aria-label="Name" bind:value={name}>
  <input aria-label="Agree" type="checkbox" bind:checked={agree}>
  <select aria-label="Plan" value={plan}>
    <option value="free">Free</option>
    <option value="pro">Pro</option>
  </select>
  <textarea aria-label="Bio" value={'Hi ' + name}></textarea>
  <span style:color="red" style:margin-top="2px">{name.length} chars</span>
</section>
<style>.count { font-weight: bold; }</style>
