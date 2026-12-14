// a plain server helper in a React repo: shared module state is its job, not a component hazard
const cache = new Map<string, string>();
let hits = 0;
window.addEventListener('online', () => { hits = 0; });
export function get(k: string): string | undefined {
  hits++;
  document.body.dataset.hits = String(hits);
  return cache.get(k);
}
