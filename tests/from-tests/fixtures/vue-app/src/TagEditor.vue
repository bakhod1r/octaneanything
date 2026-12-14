<script setup>
import { ref } from 'vue';
const props = defineProps({ initial: { type: Array, default: () => [] }, max: { type: Number, default: 3 } });
const emit = defineEmits(['change', 'full']);
const tags = ref([...props.initial]);
const draft = ref('');
function add() {
  const t = draft.value.trim();
  if (!t || tags.value.includes(t)) return;
  if (tags.value.length >= props.max) { emit('full', t); return; }
  tags.value.push(t); draft.value = ''; emit('change', [...tags.value]);
}
function remove(t) { tags.value = tags.value.filter((x) => x !== t); emit('change', [...tags.value]); }
</script>
<template>
  <div class="tags">
    <ul><li v-for="t in tags" :key="t">{{ t }} <button :aria-label="`Remove ${t}`" @click="remove(t)">×</button></li></ul>
    <label for="tag-new">New tag</label>
    <input id="tag-new" v-model="draft" @keydown.enter="add" />
    <button class="add" @click="add">Add</button>
    <p v-if="tags.length >= max" role="status">Full ({{ max }})</p>
  </div>
</template>
