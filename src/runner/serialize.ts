// Serialize spy arguments into JSON that does not depend on the framework.
// React passes SyntheticEvents, Octane passes native Events: both become
// {"$event": type}. DOM nodes become {"$node": tag}.

let describe: (node: unknown) => string = (n) => {
  const tag = (n as { tagName?: string }).tagName;
  return tag ? tag.toLowerCase() : '#' + String((n as { nodeName?: string }).nodeName ?? 'node').toLowerCase();
};

/** The child sets this so nodes are described by their path in the component. */
export function setDescriber(fn: (node: unknown) => string): void {
  describe = fn;
}

/**
 * Event fields that are compared: type, the target's path, and key/value/checked
 * where present. Not compared: timestamps, coordinates, the event's identity, and
 * React's SyntheticEvent extras.
 */
function eventSummary(o: Record<string, unknown>): Record<string, unknown> {
  const native = (o.nativeEvent && typeof o.nativeEvent === 'object' ? o.nativeEvent : o) as Record<string, unknown>;
  const out: Record<string, unknown> = { $event: String(o.type) };
  const target = (native.target ?? o.target) as Record<string, unknown> | null | undefined;
  if (target && typeof target === 'object' && 'nodeType' in target) {
    out.target = describe(target);
    if (typeof target.value === 'string' && ['input', 'textarea', 'select'].includes(String((target as { tagName?: string }).tagName ?? '').toLowerCase())) out.value = target.value;
    if (typeof target.checked === 'boolean' && String((target as { type?: string }).type) in { checkbox: 1, radio: 1 }) out.checked = target.checked;
  }
  if (typeof native.key === 'string') out.key = native.key;
  return out;
}

export function serializeValue(v: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (v === null) return null;
  const t = typeof v;
  if (t === 'string' || t === 'boolean') return v;
  if (t === 'number') {
    if (Object.is(v, -0)) return { $number: '-0' };
    return Number.isFinite(v as number) ? v : { $number: String(v) };
  }
  if (t === 'undefined') return { $undefined: true };
  if (t === 'bigint') return { $bigint: String(v) };
  if (t === 'symbol') return { $symbol: String(v) };
  if (t === 'function') return { $fn: true };
  const o = v as Record<string, unknown>;
  if (isEventLike(o)) return eventSummary(o);
  if (isNodeLike(o)) return { $node: describe(o) };
  if (seen.has(o)) return { $cycle: true };
  if (depth > 5) return { $depth: true };
  seen.add(o);
  try {
    if (Array.isArray(o)) return o.map((x) => serializeValue(x, depth + 1, seen));
    if (o instanceof Date) return { $date: isNaN(o.getTime()) ? 'Invalid' : o.toISOString() };
    if (o instanceof Map) return { $map: [...o.entries()].map(([k, x]) => [serializeValue(k, depth + 1, seen), serializeValue(x, depth + 1, seen)]) };
    if (o instanceof Set) return { $set: [...o].map((x) => serializeValue(x, depth + 1, seen)) };
    if (o instanceof Error) return { $error: `${o.name}: ${o.message}` };
    if (typeof (o as { then?: unknown }).then === 'function') return { $promise: true };
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(o).sort()) out[k] = serializeValue(o[k], depth + 1, seen);
    return out;
  } finally {
    seen.delete(o);
  }
}

function isEventLike(o: Record<string, unknown>): boolean {
  // Native Event, or a framework wrapper around one (React SyntheticEvent has nativeEvent).
  const E = (globalThis as { Event?: unknown }).Event as (abstract new (...a: never[]) => unknown) | undefined;
  if (E && o instanceof E) return true;
  return typeof o.type === 'string' && typeof o.preventDefault === 'function' && 'nativeEvent' in o;
}

function isNodeLike(o: Record<string, unknown>): boolean {
  const N = (globalThis as { Node?: unknown }).Node as (abstract new (...a: never[]) => unknown) | undefined;
  return !!N && o instanceof N;
}

/** Turn scenario props into live props: {"$spy": "name"} markers become recording functions. */
export function hydrateProps(
  props: Record<string, unknown>,
  record: (name: string, args: unknown[]) => void,
): Record<string, unknown> {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (typeof o.$spy === 'string' && Object.keys(o).length <= 2) {
        const name = o.$spy;
        const returns = o.returns;
        return (...args: unknown[]) => {
          record(name, args);
          return returns;
        };
      }
      if (o.$undefined === true) return undefined;
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(o)) out[k] = walk(x);
      return out;
    }
    return v;
  };
  return walk(props) as Record<string, unknown>;
}
