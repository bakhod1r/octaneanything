export function Rand() @{
  <p class={`r-${Math.random().toString(36).slice(2, 8)}`}>{`${crypto.randomUUID().slice(0, 8)}`}</p>
}
