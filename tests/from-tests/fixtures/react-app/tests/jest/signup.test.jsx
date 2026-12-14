import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SignupForm } from '../../src/SignupForm.jsx';

test('jest: fireEvent fill and submit', () => {
  const onSubmit = jest.fn();
  render(<SignupForm onSubmit={onSubmit} />);
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Kay' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
  expect(onSubmit).toHaveBeenCalledWith({ name: 'Kay', news: false, plan: 'free' });
});
test('jest: userEvent type and submit', async () => {
  const onSubmit = jest.fn();
  const user = userEvent.setup();
  render(<SignupForm onSubmit={onSubmit} plans={['a', 'b']} />);
  await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Kay');
  await user.selectOptions(screen.getByRole('combobox'), 'B');
  await user.click(screen.getByText('Create account'));
  expect(onSubmit).toHaveBeenCalledWith({ name: 'Kay', news: false, plan: 'b' });
});
test('jest: Enter keyDown alone does not submit', () => {
  const onSubmit = jest.fn();
  render(<SignupForm onSubmit={onSubmit} initialName="Grace" />);
  fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' });
  expect(onSubmit).not.toHaveBeenCalled();
});
test('jest: empty submit shows the error (same as a vitest test)', () => {
  const onSubmit = jest.fn();
  render(<SignupForm onSubmit={onSubmit} />);
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
  expect(screen.getByRole('alert').textContent).toBe('Name is required');
});
