import { render, act } from '@testing-library/react';
import { Toast } from '../../src/Toast.jsx';
test('jest: fake timers auto-dismiss', () => {
  jest.useFakeTimers();
  const onDismiss = jest.fn();
  render(<Toast message="Hi" duration={1000} onDismiss={onDismiss} />);
  act(() => { jest.advanceTimersByTime(1000); });
  expect(onDismiss).toHaveBeenCalledWith('timeout');
  jest.useRealTimers();
});
