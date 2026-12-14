<script setup>
import { ref } from 'vue'
const props = defineProps({ title: String, items: Array, initialName: { type: String, default: '' }, plan: { type: String, default: 'pro' } })
const count = ref(0)
const name = ref(props.initialName)
const agree = ref(true)
</script>
<template>
  <section class="widget" data-kind="demo">
    <h2>{{ title }}</h2>
    <p class="count">Count: {{ count }}</p>
    <button type="button" :disabled="count >= 3" @click="count++">Add</button>
    <p v-if="count > 0" class="pos">Positive &amp; "big" <b>{{ count }}</b></p>
    <p v-else class="zero">Zero</p>
    <ul>
      <li v-for="item in items" :key="item.id" :class="item.done ? 'done' : undefined">{{ item.name }}</li>
    </ul>
    <input aria-label="Name" v-model="name">
    <input aria-label="Agree" type="checkbox" v-model="agree">
    <select aria-label="Plan" :value="plan">
      <option value="free">Free</option>
      <option value="pro">Pro</option>
    </select>
    <textarea aria-label="Bio" :value="'Hi ' + name"></textarea>
    <span :style="{ color: 'red', marginTop: '2px' }">{{ name.length }} chars</span>
  </section>
</template>
<style scoped>.count { font-weight: bold; }</style>
