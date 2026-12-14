import { it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Counter } from '../../src/Counter.jsx';
import { Toast } from '../../src/Toast.jsx';
import { Panel } from '../../src/Panel.jsx';

it('two separate renders in one test', () => {
  render(<Counter label="A" />);
  render(<Toast message="hello" onDismiss={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Increment' }));
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
});
it('inline composition of two components', () => {
  render(<div><Counter label="B" /><Toast message="x" /></div>);
  fireEvent.click(screen.getByRole('button', { name: 'Increment' }));
});
it('non-serializable props (element, render fn)', () => {
  render(<Panel title="Box" footer={<em>foot</em>} icon={() => <i>*</i>}>body</Panel>);
});
