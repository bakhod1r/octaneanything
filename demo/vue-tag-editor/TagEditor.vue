<script setup lang="ts">
import { computed, ref } from 'vue';

const props = withDefaults(defineProps<{ initial?: string[]; max?: number }>(), {
  initial: () => [],
  max: 3,
});
const emit = defineEmits<{ change: [tags: string[]]; full: [] }>();

const tags = ref<string[]>([...props.initial]);
const draft = ref('');
const remaining = computed(() => props.max - tags.value.length);

function commit(next: string[]) {
  tags.value = next;
  emit('change', next);
}

function add() {
  const t = draft.value.trim();
  if (!t || tags.value.includes(t) || remaining.value <= 0) return;
  const next = [...tags.value, t];
  commit(next);
  draft.value = '';
  if (next.length === props.max) emit('full');
}

function remove(t: string) {
  commit(tags.value.filter((x) => x !== t));
}
</script>

<template>
  <div class="tags">
    <ul v-if="tags.length">
      <li v-for="t in tags" :key="t">
        <span>{{ t }}</span>
        <button :aria-label="'Remove ' + t" @click="remove(t)">x</button>
      </li>
    </ul>
    <p v-else class="empty">No tags</p>
    <input v-model="draft" aria-label="New tag" :disabled="remaining <= 0" @keydown.enter.prevent="add" />
    <button :disabled="remaining <= 0" @click="add">Add</button>
    <small>{{ remaining }} left</small>
  </div>
</template>

<style scoped>
.tags li { display: inline-block; }
</style>
