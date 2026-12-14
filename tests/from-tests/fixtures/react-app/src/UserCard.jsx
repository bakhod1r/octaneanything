import { useEffect, useState } from 'react';
import { fetchUser } from './api.js';
export function UserCard({ id }) {
  const [user, setUser] = useState(null);
  useEffect(() => { let live = true; fetchUser(id).then((u) => live && setUser(u)); return () => { live = false; }; }, [id]);
  if (!user) return <p>Loading…</p>;
  return <article><h3>{user.name}</h3><p>{user.email}</p></article>;
}
