export function mount(container, props) {
  const el = document.createElement('div');
  el.textContent = props.label;
  container.appendChild(el);
  return () => el.remove();
}
