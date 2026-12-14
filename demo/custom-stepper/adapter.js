// Custom adapter for the Stepper widget. The contract (docs/how-it-works.md):
//   mount(container, props, component) -> { rerender(props), unmount(), host? }
//   settle()  optional, flush pending work
//   act(fn)   optional, wrap one user action
// `component` is the export named in unit.json (here the Stepper class).
export function mount(container, props, Stepper) {
  const el = document.createElement('div');
  container.appendChild(el);
  const widget = new Stepper(el, props);
  return {
    // An owner re-rendering passes its whole props object: a prop it no longer passes
    // goes back to its default, as with component props (setOptions alone would keep
    // the old option: found by the held-out check, see docs/decisions.md).
    rerender(next) { widget.setOptions({ min: 0, max: 10, ...next }); },
    unmount() { widget.destroy(); el.remove(); },
  };
}

export async function settle() {
  // The widget is synchronous; nothing to flush.
}
