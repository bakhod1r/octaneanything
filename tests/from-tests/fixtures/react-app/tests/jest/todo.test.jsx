import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TodoList } from '../../src/TodoList.jsx';
test('jest: within row delete', async () => {
  const user = userEvent.setup();
  render(<TodoList initial={['a', 'b', 'c']} onChange={jest.fn()} />);
  const list = screen.getByRole('list');
  await user.click(within(list).getAllByRole('button', { name: 'Delete' })[2]);
});
