<script setup lang="ts">
import { ref, watch, provide } from 'vue';
import Plain from './Plain.vue';
const text = ref('');
const vFocus = { mounted: (el: HTMLElement) => el.focus() };
watch(text, () => {}, { flush: 'post' });
provide('key', text);
</script>

<template>
  <Transition name="fade"><div v-if="text">x</div></Transition>
  <KeepAlive><Plain /></KeepAlive>
  <Teleport to="body"><span /></Teleport>
  <input v-model.trim="text" ref="inputEl" v-focus />
  <slot name="row" :item="text" />
  <Plain>
    <template #item="{ value }">{{ value }}</template>
  </Plain>
</template>

<style scoped>
.x { color: red }
</style>
