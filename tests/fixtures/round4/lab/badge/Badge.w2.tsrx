export function Badge({ count, max = 99 }: { count: number; max?: number }) @{
  @if (count <= 0) {
    <span class="badge empty">none</span>
  } @else {
    <span class="badge">{count >= max ? max + '+' : String(count)}</span>
  }
}
// x
