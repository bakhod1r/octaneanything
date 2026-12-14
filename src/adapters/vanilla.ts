// Vanilla source adapter: plain JS/TS components with no framework.
// Supported shapes (unit.json "shape" overrides the guess):
//   "container": function (container, props) -> void | { update?(props), destroy?() }
//   "factory":   function (props) -> Node   (rerender replaces the node: state is not kept)
//   "element":   a custom element class, or a tag name string; props are set as
//                properties, on<Event> function props become event listeners.
// Anything else goes through the "custom" adapter.
import type { SourceAdapter } from './types.js';

export const vanillaAdapter: SourceAdapter = {
  kind: 'vanilla',
  requires: [],
  leftoverImports: [],
  detect(file, source) {
    if (!/\.(js|mjs|ts)$/.test(file)) return false;
    return !/from\s+['"](react|react-dom|vue|svelte|solid-js|@angular\/core|preact|lit)(\/[^'"]*)?['"]/.test(source);
  },
  runtimeSource: (ctx) => `const SHAPE = ${JSON.stringify(ctx.shape ?? null)};
let seq = 0;
function isElementClass(C) {
  return typeof C === 'function' && typeof HTMLElement !== 'undefined' && C.prototype instanceof HTMLElement;
}
function applyProps(el, props, listeners) {
  for (const [event, fn] of listeners) el.removeEventListener(event, fn);
  listeners.length = 0;
  for (const [k, v] of Object.entries(props)) {
    if (k === 'children') { el.textContent = v == null ? '' : String(v); continue; }
    if (/^on[A-Z]/.test(k) && typeof v === 'function') {
      const event = k.slice(2, 3).toLowerCase() + k.slice(3);
      const fn = (e) => v(e.detail !== undefined && e.detail !== null && e instanceof CustomEvent ? e.detail : e);
      el.addEventListener(event, fn);
      listeners.push([event, fn]);
      continue;
    }
    el[k] = v;
  }
}
export function mount(container, props, C) {
  const shape = SHAPE ?? (typeof C === 'string' || isElementClass(C) ? 'element' : typeof C === 'function' && C.length >= 2 ? 'container' : 'factory');
  if (shape === 'element') {
    let tag = C;
    if (typeof C !== 'string') {
      tag = customElements.getName ? customElements.getName(C) : null;
      if (!tag) { tag = 'oa-element-' + (++seq); customElements.define(tag, C); }
    }
    const el = document.createElement(tag);
    const listeners = [];
    applyProps(el, props, listeners);
    container.appendChild(el);
    return {
      host: el,
      rerender(next) { applyProps(el, next, listeners); },
      unmount() { el.remove(); },
    };
  }
  if (shape === 'container') {
    let result = C(container, props);
    return {
      rerender(next) {
        if (result && typeof result.update === 'function') result.update(next);
        else { result?.destroy?.(); container.textContent = ''; result = C(container, next); }
      },
      unmount() { result?.destroy?.(); container.textContent = ''; },
    };
  }
  let node = C(props);
  container.appendChild(node);
  return {
    rerender(next) { const n = C(next); node.replaceWith(n); node = n; },
    unmount() { node.remove(); },
  };
}
`,
  async plugins() {
    return [];
  },
};
