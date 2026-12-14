import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { Toast } from '../../src/Toast.jsx';

afterEach(() => vi.useRealTimers());
it('auto-dismisses after duration (fake timers)', () => {
  vi.useFakeTimers();
  const onDismiss = vi.fn();
  render(<Toast message="Saved" duration={500} onDismiss={onDismiss} />);
  act(() => { vi.advanceTimersByTime(500); });
  expect(onDismiss).toHaveBeenCalledWith('timeout');
});
it('dismisses on click (real timers)', () => {
  const onDismiss = vi.fn();
  render(<Toast message="Saved" onDismiss={onDismiss} />);
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByRole('status')).toBeNull();
});
