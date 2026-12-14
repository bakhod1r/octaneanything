import { defineComponent, h, inject } from 'vue';
export const Widget = defineComponent({
  setup() {
    const theme = inject('theme');
    return () => h('div', String(theme));
  },
});
