import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Counter } from '../../src/Counter.jsx';

it('increments, rerenders with a new step, unmounts', () => {
  const onChange = vi.fn();
  const { rerender, unmount, getByText } = render(<Counter initial={2} onChange={onChange} />);
  fireEvent.click(getByText('Increment'));
  expect(screen.getByTestId('count').textContent).toBe('3');
  rerender(<Counter initial={2} step={5} onChange={onChange} />);
  fireEvent.click(screen.getByRole('button', { name: 'Increment' }));
  unmount();
  expect(onChange).toHaveBeenLastCalledWith(8);
});
it('reset via container.querySelector', () => {
  const { container } = render(<Counter initial={1} />);
  fireEvent.click(screen.getByText('Decrement'));
  fireEvent.click(container.querySelector('.reset'));
  expect(screen.getByTestId('count').textContent).toBe('1');
});
it('keyboard arrows on the output', async () => {
  const user = userEvent.setup();
  render(<Counter step={2} />);
  screen.getByTestId('count').focus();
  await user.keyboard('{ArrowUp}{ArrowUp}{ArrowDown}');
  expect(screen.getByTestId('count').textContent).toBe('2');
});
function clickTimes(name, n) { for (let i = 0; i < n; i++) fireEvent.click(screen.getByRole('button', { name })); }
it('helper loop clicks increment 3 times', () => {
  render(<Counter label={'Clicks'} />);
  clickTimes('Increment', 3);
});
it('computed props', () => {
  const base = { initial: 10 };
  const props = { ...base, step: base.initial / 2 };
  render(<Counter {...props} />);
  fireEvent.click(screen.getByText('Increment'));
});
