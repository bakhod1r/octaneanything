import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { UserCard } from '../../src/UserCard.jsx';
afterEach(() => vi.unstubAllGlobals());
it('loads the user (stubbed fetch, waitFor)', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ name: 'Bo', email: 'bo@example.test' }) })));
  render(<UserCard id={1} />);
  await waitFor(() => expect(screen.getByText('Bo')).toBeTruthy());
});
