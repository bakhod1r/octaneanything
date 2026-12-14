import { useState } from 'react';
export function Pg({ total = 30, pageSize = 10 }: { total?: number; pageSize?: number }) {
  const [page, setPage] = useState(1);
  const pages = Math.ceil(total / Math.max(1, pageSize));
  const nums: number[] = [];
  for (let i = 1; i <= pages; i++) { if (i <= 3) nums.push(i); }
  return (
    <nav>
      {nums.map((n) => (
        <button key={n} onClick={() => setPage(n)}>{n === page ? '[' + n + ']' : String(n)}</button>
      ))}
    </nav>
  );
}
