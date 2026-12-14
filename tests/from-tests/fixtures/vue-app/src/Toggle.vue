<script setup>
const props = defineProps({ modelValue: Boolean, label: String });
const emit = defineEmits(['update:modelValue']);
</script>
<template>
  <label class="toggle"><input type="checkbox" :checked="modelValue" @change="emit('update:modelValue', $event.target.checked)" /> {{ label }}</label>
</template>
