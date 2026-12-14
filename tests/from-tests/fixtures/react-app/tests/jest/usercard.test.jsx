import { render, screen } from '@testing-library/react';
import { UserCard } from '../../src/UserCard.jsx';
jest.mock('../../src/api.js', () => ({ fetchUser: jest.fn(async () => ({ name: 'Jo', email: 'jo@example.test' })) }));
test('jest: mocked module + findBy', async () => {
  render(<UserCard id={3} />);
  await screen.findByText('Jo');
});
