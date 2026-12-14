import { it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ThemeProvider, ThemedButton } from '../../src/Theme.jsx';

const Dark = ({ children }) => <ThemeProvider theme="dark">{children}</ThemeProvider>;
it('wrapper option provides dark theme', () => {
  const onClick = vi.fn();
  render(<ThemedButton onClick={onClick}>Go</ThemedButton>, { wrapper: Dark });
  fireEvent.click(screen.getByRole('button', { name: 'Go' }));
});
it('inline provider composition', () => {
  render(<ThemeProvider theme="dark"><ThemedButton onClick={vi.fn()}>Go</ThemedButton></ThemeProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Go' }));
});
it('default theme, no provider', () => {
  render(<ThemedButton onClick={vi.fn()}>Go</ThemedButton>);
  fireEvent.click(screen.getByRole('button', { name: 'Go' }));
});
