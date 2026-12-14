import { it, expect, vi, afterEach } from 'vitest';
afterEach(() => vi.useRealTimers());
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SearchBox } from '../../src/SearchBox.jsx';

it('debounced search with real timers and findBy-ish wait', async () => {
  const onSearch = vi.fn();
  const user = userEvent.setup();
  render(<SearchBox onSearch={onSearch} delay={50} />);
  await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'cats');
  await new Promise((r) => setTimeout(r, 120));
  expect(onSearch).toHaveBeenLastCalledWith('cats');
});
it('debounced search with fake timers', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const onSearch = vi.fn();
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(<SearchBox onSearch={onSearch} />);
  await user.type(screen.getByLabelText('Search'), 'dogs');
  await vi.advanceTimersByTimeAsync(300);
  expect(onSearch).toHaveBeenCalledWith('dogs');
  vi.useRealTimers();
});
it('shift modifier, tab, hover, upload, paste, pointer', async () => {
  const user = userEvent.setup();
  render(<SearchBox onSearch={vi.fn()} />);
  await user.click(screen.getByLabelText('Search'));
  await user.keyboard('{Shift>}a{/Shift}');
  await user.tab();
  await user.keyboard('x');
  await user.hover(screen.getByTitle('Help'));
  await user.unhover(screen.getByTitle('Help'));
  await user.upload(screen.getByLabelText('Attachment'), new File(['hi'], 'notes.txt', { type: 'text/plain' }));
  await user.click(screen.getByLabelText('Search'));
  await user.paste('pasted');
  await user.pointer({ keys: '[MouseLeft]', target: screen.getByLabelText('Scope') });
});
