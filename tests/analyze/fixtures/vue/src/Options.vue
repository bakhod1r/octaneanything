<script>
import base from './base.js';
export default {
  mixins: [base],
  directives: { tip: {} },
  data() { return { n: 1 }; },
  methods: { inc() { this.n++; } },
};
</script>
<template><div v-tip="n" @click="inc">{{ n }}</div></template>
