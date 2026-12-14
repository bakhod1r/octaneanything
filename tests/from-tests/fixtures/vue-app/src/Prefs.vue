<script setup>
import { ref, inject } from 'vue';
const theme = inject('theme', 'light');
const size = ref('m');
const emit = defineEmits(['save']);
</script>
<template>
  <form :class="theme" @submit.prevent="emit('save', { size })">
    <label for="p-size">Size</label>
    <select id="p-size" v-model="size"><option value="s">Small</option><option value="m">Medium</option><option value="l">Large</option></select>
    <button type="submit">Save</button>
  </form>
</template>
