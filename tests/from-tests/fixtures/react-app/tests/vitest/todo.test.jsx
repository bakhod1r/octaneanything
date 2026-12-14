import { it, expect, vi, beforeEach, describe } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TodoList } from '../../src/TodoList.jsx';

describe('TodoList', () => {
  let onChange, user;
  beforeEach(() => {
    onChange = vi.fn();
    user = userEvent.setup();
    render(<TodoList initial={['milk', 'eggs']} onChange={onChange} />);
  });
  it('adds an item with the placeholder input', async () => {
    await user.type(screen.getByPlaceholderText('What needs doing?'), 'bread');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(onChange).toHaveBeenCalledWith(['milk', 'eggs', 'bread']);
  });
  it('deletes the second row using within', async () => {
    const rows = screen.getAllByRole('listitem');
    await user.click(within(rows[1]).getByRole('button', { name: 'Delete' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });
  it('toggles done by label text', async () => {
    await user.click(screen.getByLabelText('eggs'));
    expect(screen.getByRole('heading').textContent).toContain('1 left');
  });
  it('conditional logic based on DOM', async () => {
    if (screen.queryByText('milk')) await user.click(within(screen.getAllByRole('listitem')[0]).getByRole('checkbox'));
    else await user.click(screen.getByRole('button', { name: 'Add' }));
  });
});
