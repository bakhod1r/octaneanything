import { render, screen, fireEvent } from '@testing-library/react';
import { Counter } from '../../src/Counter.jsx';
test('jest: rerender and unmount', () => {
  const onChange = jest.fn();
  const { rerender, unmount } = render(<Counter onChange={onChange} />);
  fireEvent.click(screen.getByRole('button', { name: 'Increment' }));
  rerender(<Counter onChange={onChange} label="Total" />);
  fireEvent.keyDown(screen.getByTestId('count'), { key: 'ArrowUp' });
  unmount();
});
