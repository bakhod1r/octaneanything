import { it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import Toggle from '../src/Toggle.vue';
it('toggle setValue(true) emits update:modelValue', async () => {
  const w = mount(Toggle, { props: { label: 'Dark mode', modelValue: false } });
  await w.find('input[type=checkbox]').setValue(true);
  expect(w.emitted('update:modelValue')[0]).toEqual([true]);
});
