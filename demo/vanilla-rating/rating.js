// A plain DOM widget: createRating(container, props) -> { update, destroy }.
export function createRating(container, props) {
  let current = { max: 5, label: 'Rating', ...props };
  let value = current.initial ?? 0;

  const root = document.createElement('div');
  root.className = 'rating';
  container.appendChild(root);

  function set(next) {
    value = next;
    render();
    current.onChange?.(value);
  }

  function render() {
    root.textContent = '';
    const group = document.createElement('div');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', current.label);
    for (let i = 1; i <= current.max; i++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = i <= value ? '★' : '☆';
      b.setAttribute('aria-label', i + (i === 1 ? ' star' : ' stars'));
      b.setAttribute('aria-pressed', String(i === value));
      b.addEventListener('click', () => set(i === value ? 0 : i));
      group.appendChild(b);
    }
    root.appendChild(group);
    const out = document.createElement('p');
    out.textContent = value === 0 ? 'Not rated' : value + ' of ' + current.max;
    root.appendChild(out);
    if (value > 0) {
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.textContent = 'Clear';
      clear.addEventListener('click', () => set(0));
      root.appendChild(clear);
    }
  }

  render();
  return {
    update(next) {
      current = { max: 5, label: 'Rating', ...next };
      if (value > current.max) value = current.max;
      render();
    },
    destroy() {
      root.remove();
    },
  };
}
