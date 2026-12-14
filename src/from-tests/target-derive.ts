// How a captured element becomes a scenario target. The test's own query is reused when
// it maps to a target kind AND the tool's resolver finds that element with it (adding
// `nth` when it matches several); otherwise the tool's bestTarget; CSS path last.
import type { Target } from '../types.js';
import { bestTarget, findAll } from '../runner/targets.js';
import type { DerivedTarget } from './types.js';

export interface QueryRec {
  query: string;
  args: unknown[];
  nth?: number;
  within?: boolean;
}

const QUERY_RE = /^(get|query|find)(All)?By(Role|LabelText|Text|PlaceholderText|TestId|DisplayValue|AltText|Title)$/;

/** A Testing Library query as a Target, or null when it has no exact equivalent. */
export function queryToTarget(rec: QueryRec): Target | null {
  const m = QUERY_RE.exec(rec.query);
  if (!m) return null;
  const kind = m[3]!;
  const a = rec.args;
  const s = (x: unknown): x is string => typeof x === 'string';
  const opts = (a[1] && typeof a[1] === 'object' ? a[1] : {}) as Record<string, unknown>;
  if (opts.exact === false || opts.normalizer !== undefined) return null;
  if (!s(a[0])) return null;
  switch (kind) {
    case 'Role': {
      if (Object.keys(opts).some((k) => k !== 'name')) return null;
      if (opts.name === undefined) return { role: a[0] };
      return s(opts.name) ? { role: a[0], name: opts.name } : null;
    }
    case 'LabelText': return { label: a[0] };
    case 'Text': return opts.selector !== undefined || opts.ignore !== undefined ? null : { text: a[0] };
    case 'TestId': return { testId: a[0] };
    case 'PlaceholderText': return { placeholder: a[0] };
    case 'DisplayValue': return { value: a[0] };
    case 'AltText': return { alt: a[0] };
    case 'Title': return { title: a[0] };
    default: return null;
  }
}

export function describeQuery(rec: QueryRec): string {
  const args = rec.args.map((x) => (x instanceof RegExp ? String(x) : typeof x === 'function' ? 'fn' : JSON.stringify(x))).join(', ');
  return `${rec.within ? 'within(..).' : ''}${rec.query}(${args})${rec.nth !== undefined ? `[${rec.nth}]` : ''}`;
}

/** The target for `el`, re-checked against `root` with the tool's own resolver. */
export function deriveTarget(el: Element, root: Element, rec?: QueryRec): DerivedTarget {
  const tryT = (t: Target | null, how: string): DerivedTarget | null => {
    if (!t) return null;
    const hits = findAll(root, t);
    const i = hits.indexOf(el);
    if (i < 0) return null;
    if (hits.length === 1) return { target: t, how, from: '' };
    return { target: { ...t, nth: i }, how: how + '+nth', from: '' };
  };
  let r = rec ? tryT(queryToTarget(rec), 'query') : null;
  if (!r) {
    const t = bestTarget(el, root);
    r = { target: t, how: t.css !== undefined ? 'css-fragile' : 'derived', from: '' };
  }
  r.from = rec ? describeQuery(rec) : `element <${el.tagName.toLowerCase()}> (no query captured)`;
  return r;
}
