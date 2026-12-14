// The jsdom environment of a runner child: a JSDOM window whose DOM classes become
// Node globals (timers, fetch and the rest stay Node's until the host replaces them).
// Shared by the recording child (child.ts) and bench.
import { JSDOM, VirtualConsole } from 'jsdom';

const KEEP_NODE = new Set([
  'console', 'process', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate',
  'clearImmediate', 'queueMicrotask', 'structuredClone', 'performance', 'crypto', 'fetch', 'Request',
  'Response', 'Headers', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'AbortController',
  'AbortSignal', 'Buffer', 'global', 'globalThis', 'WebAssembly', 'atob', 'btoa', 'ReadableStream',
  'WritableStream', 'TransformStream', 'BroadcastChannel', 'MessageChannel', 'MessagePort', 'Blob', 'File',
  'FormData', 'WebSocket', 'localStorage', 'sessionStorage', 'Symbol', 'Promise', 'Array', 'Object',
]);
const LOWER_KEEP = ['window', 'document', 'navigator', 'location', 'history', 'getComputedStyle',
  'requestAnimationFrame', 'cancelAnimationFrame', 'matchMedia', 'getSelection', 'customElements', 'self',
  'innerWidth', 'innerHeight', 'devicePixelRatio', 'scrollTo', 'scrollX', 'scrollY', 'top', 'parent',
  'requestIdleCallback', 'cancelIdleCallback', 'name', 'frames', 'length'];

/** Create the jsdom window and install its globals. */
export function installJsdomGlobals(virtualConsole: VirtualConsole = new VirtualConsole()): { dom: JSDOM; win: Window & typeof globalThis } {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
    virtualConsole,
  });
  const win = dom.window as unknown as Window & typeof globalThis;
  for (const key of Object.getOwnPropertyNames(win)) {
    if (KEEP_NODE.has(key) || key.startsWith('_')) continue;
    if (/^[a-z]/.test(key) && !LOWER_KEEP.includes(key)) continue;
    try {
      const value = (win as unknown as Record<string, unknown>)[key];
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    } catch {
      // Some Node globals are non-configurable; keep Node's.
    }
  }
  for (const k of ['FormData', 'Blob', 'File', 'localStorage', 'sessionStorage']) {
    try {
      Object.defineProperty(globalThis, k, { value: (win as unknown as Record<string, unknown>)[k], configurable: true, writable: true });
    } catch { /* keep */ }
  }
  if (!('requestIdleCallback' in win)) {
    (globalThis as Record<string, unknown>).requestIdleCallback = (cb: (d: unknown) => void) =>
      setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 50 }), 1);
    (globalThis as Record<string, unknown>).cancelIdleCallback = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
  }
  if (!win.matchMedia) {
    const mm = (q: string) => ({ matches: false, media: q, onchange: null, addListener() {}, removeListener() {},
      addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false });
    (win as unknown as Record<string, unknown>).matchMedia = mm;
    (globalThis as Record<string, unknown>).matchMedia = mm;
  }
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  return { dom, win };
}
