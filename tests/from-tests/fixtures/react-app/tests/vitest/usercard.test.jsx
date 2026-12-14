import { it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { UserCard } from '../../src/UserCard.jsx';
vi.mock('../../src/api.js', () => ({ fetchUser: vi.fn(async (id) => ({ name: 'Ada ' + id, email: 'ada@example.test' })) }));
it('loads the user (mocked module, findBy)', async () => {
  render(<UserCard id={7} />);
  expect(await screen.findByRole('heading', { name: 'Ada 7' })).toBeTruthy();
});
