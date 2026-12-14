export function Badge({ count, max = 99 }: { count: number; max?: number }) {
  if (count <= 0) return <span className="badge empty">none</span>;
  return <span className="badge">{count > max ? max + '+' : String(count)}</span>;
}
