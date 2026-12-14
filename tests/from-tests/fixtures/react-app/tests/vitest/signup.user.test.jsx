import { it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SignupForm } from '../../src/SignupForm.jsx';

let user;
beforeEach(() => { user = userEvent.setup(); });

it('types, checks, selects and submits', async () => {
  const onSubmit = vi.fn();
  render(<SignupForm onSubmit={onSubmit} />);
  await user.type(screen.getByLabelText('Name'), '  Ada  ');
  await user.click(screen.getByRole('checkbox', { name: 'Send me the newsletter' }));
  await user.selectOptions(screen.getByLabelText('Plan'), 'pro');
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  expect(onSubmit).toHaveBeenCalledWith({ name: 'Ada', news: true, plan: 'pro' });
});
it('clear and retype, then Enter', async () => {
  const onSubmit = vi.fn();
  render(<SignupForm onSubmit={onSubmit} initialName="Grace" />);
  await user.clear(screen.getByLabelText('Name'));
  await user.type(screen.getByLabelText('Name'), 'Lin{Enter}');
  expect(onSubmit).toHaveBeenCalledTimes(1);
});
it('direct API without setup', async () => {
  render(<SignupForm onSubmit={vi.fn()} />);
  await userEvent.type(screen.getByLabelText('Name'), 'Bo');
  await userEvent.dblClick(screen.getByLabelText('Send me the newsletter'));
});
it('maxLength stops typing at 20 characters', async () => {
  render(<SignupForm onSubmit={vi.fn()} />);
  await user.type(screen.getByLabelText('Name'), 'abcdefghijklmnopqrstuvwxyz');
  expect(screen.getByLabelText('Name').value).toHaveLength(20);
});
