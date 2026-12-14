import { useState } from 'octane';
export function Pg({ total = 30, pageSize = 10 }: { total?: number; pageSize?: number }) @{
  const [page, setPage] = useState(1);
  const pages = Math.ceil(total / pageSize);
  const nums: number[] = [];
  for (let i = 1; i <= pages; i++) { if (i <= 3) nums.push(i); }
  <nav>
    @for (const n of nums; index i; key n) {
      <button onClick={() => setPage(n)}>{n === page ? '[' + n + ']' : String(n)}</button>
    }
  </nav>
}
