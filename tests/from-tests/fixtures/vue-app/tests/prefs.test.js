import { it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import Prefs from '../src/Prefs.vue';
it('saves the chosen size (provide via global)', async () => {
  const w = mount(Prefs, { global: { provide: { theme: 'dark' } } });
  await w.find('select').setValue('l');
  await w.find('form').trigger('submit');
  expect(w.emitted('save')[0][0]).toEqual({ size: 'l' });
});
it('saves the default size', async () => {
  const w = mount(Prefs, { attachTo: document.body });
  await w.find('select').setValue('s');
  await w.find('button').trigger('click');
  expect(w.emitted('save')).toBeTruthy();
  w.unmount();
});
