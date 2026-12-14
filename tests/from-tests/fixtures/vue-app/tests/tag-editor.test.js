import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import TagEditor from '../src/TagEditor.vue';

describe('TagEditor', () => {
  it('adds with setValue + click', async () => {
    const w = mount(TagEditor, { props: { max: 2 } });
    await w.find('input').setValue('red');
    await w.find('button.add').trigger('click');
    expect(w.emitted('change')[0]).toEqual([['red']]);
  });
  it('adds with Enter via trigger(keydown.enter)', async () => {
    const w = mount(TagEditor);
    await w.get('#tag-new').setValue('blue');
    await w.get('#tag-new').trigger('keydown.enter');
    expect(w.findAll('li')).toHaveLength(1);
  });
  it('removes with findAll()[i] and setProps', async () => {
    const w = mount(TagEditor, { props: { initial: ['a', 'b'], max: 4 } });
    await w.findAll('li button')[1].trigger('click');
    await w.setProps({ max: 1 });
    expect(w.emitted().change).toHaveLength(1);
  });
  it('emits full when over max', async () => {
    const w = mount(TagEditor, { props: { initial: ['x'], max: 1 } });
    await w.find('input').setValue('y');
    await w.find('input').trigger('keydown', { key: 'Enter' });
    expect(w.emitted('full')).toBeTruthy();
    w.unmount();
  });
});
