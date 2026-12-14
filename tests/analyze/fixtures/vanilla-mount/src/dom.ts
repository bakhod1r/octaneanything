// reads the DOM only: a helper, not a mount
export function findBlocks(container: HTMLElement): Element[] {
  return Array.from(container.querySelectorAll('[data-block]')).filter((e) => e.textContent);
}

export function textOf(element: Element): string {
  return element.textContent ?? '';
}

// writes the DOM: a mount
export function mountBadge(container: HTMLElement, label: string): void {
  const el = document.createElement('span');
  el.textContent = label;
  container.appendChild(el);
}
