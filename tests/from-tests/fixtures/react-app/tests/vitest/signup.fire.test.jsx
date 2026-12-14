import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { SignupForm } from '../../src/SignupForm.jsx';

describe('SignupForm (fireEvent)', () => {
  it('shows an error on empty submit', () => {
    const onSubmit = vi.fn();
    render(<SignupForm onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(screen.getByRole('alert').textContent).toBe('Name is required');
    expect(onSubmit).not.toHaveBeenCalled();
  });
  it('submits filled values', () => {
    const onSubmit = vi.fn();
    render(<SignupForm onSubmit={onSubmit} plans={['basic', 'plus']} />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ada' } });
    fireEvent.click(screen.getByLabelText('Send me the newsletter'));
    fireEvent.change(screen.getByLabelText('Plan'), { target: { value: 'plus' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Sign up' }));
    expect(onSubmit).toHaveBeenCalledWith({ name: 'Ada', news: true, plan: 'plus' });
  });
  it('submits with Enter key via keyDown', () => {
    const onSubmit = vi.fn();
    render(<SignupForm onSubmit={onSubmit} initialName="Grace" />);
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' });
    fireEvent.blur(screen.getByLabelText('Name'));
  });
  it.each([['free'], ['pro']])('select plan %s by regex query', (p) => {
    render(<SignupForm onSubmit={vi.fn()} />);
    fireEvent.change(screen.getByRole('combobox', { name: /plan/i }), { target: { value: p } });
    fireEvent.click(screen.getByText(/create/i));
  });
});
