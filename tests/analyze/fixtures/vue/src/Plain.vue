<script setup lang="ts">
import { ref, computed } from 'vue';
const count = ref(0);
const double = computed(() => count.value * 2);
</script>

<template>
  <!-- <Transition> in a comment is ignored -->
  <button @click="count++">{{ double }}</button>
  <input v-model="count" />
</template>
