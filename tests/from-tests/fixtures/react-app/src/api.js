export async function fetchUser(id) { const r = await fetch(`/api/users/${id}`); return r.json(); }
