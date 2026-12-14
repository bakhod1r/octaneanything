// Parsing and validating scenarios.jsonl.
import type { Scenario, Step, Target } from './types.js';

const TARGET_KEYS = ['role', 'label', 'text', 'testId', 'css', 'placeholder', 'title', 'alt', 'value'] as const;
const TARGETED = new Set(['click', 'dblclick', 'focus', 'blur', 'hover', 'unhover', 'clear', 'check', 'uncheck', 'submit', 'type', 'select', 'paste', 'upload']);
const MODS = ['shift', 'ctrl', 'alt', 'meta'] as const;
function checkMods(o: Record<string, unknown>, where: string): void {
  for (const m of MODS) if (o[m] !== undefined && typeof o[m] !== 'boolean') fail(where, `"${m}" must be a boolean`);
}

export class ScenarioError extends Error {}

function fail(where: string, msg: string): never {
  throw new ScenarioError(`${where}: ${msg}`);
}

export function validateTarget(t: unknown, where: string): Target {
  if (!t || typeof t !== 'object' || Array.isArray(t)) fail(where, 'target must be an object');
  const o = t as Record<string, unknown>;
  const keys = TARGET_KEYS.filter((k) => o[k] !== undefined);
  if (keys.length !== 1) fail(where, `target needs exactly one of ${TARGET_KEYS.join(', ')} (got ${keys.join(', ') || 'none'})`);
  for (const k of Object.keys(o)) {
    if (![...TARGET_KEYS, 'name', 'nth'].includes(k as never)) fail(where, `unknown target key "${k}"`);
  }
  if (o.name !== undefined && o.role === undefined) fail(where, '"name" is only valid with "role"');
  if (o.nth !== undefined && (!Number.isInteger(o.nth) || (o.nth as number) < 0)) fail(where, '"nth" must be a non-negative integer');
  for (const k of [...TARGET_KEYS, 'name']) if (o[k] !== undefined && typeof o[k] !== 'string') fail(where, `"${k}" must be a string`);
  return o as Target;
}

export function validateStep(s: unknown, where: string): Step {
  if (!s || typeof s !== 'object') fail(where, 'step must be an object');
  const o = s as Record<string, unknown>;
  // `{ "advance": ms }` is the file form of the fake-clock step (internally { do: 'advance', ms }).
  if ('advance' in o && o.do === undefined) {
    const ms = o.advance;
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || ms > 600_000) fail(where, '"advance" must be a number of milliseconds between 0 and 600000');
    for (const k of Object.keys(o)) if (k !== 'advance') fail(where, `an "advance" step takes no other key (got "${k}")`);
    return { do: 'advance', ms };
  }
  const kind = o.do;
  if (typeof kind !== 'string') fail(where, 'step needs "do"');
  if (TARGETED.has(kind)) validateTarget(o.target, where);
  switch (kind) {
    case 'click': case 'dblclick':
      checkMods(o, where);
      break;
    case 'focus': case 'blur': case 'hover': case 'unhover': case 'clear':
    case 'check': case 'uncheck': case 'submit':
      break;
    case 'tab':
      if (o.shift !== undefined && typeof o.shift !== 'boolean') fail(where, '"shift" must be a boolean');
      break;
    case 'paste':
      if (typeof o.text !== 'string') fail(where, 'paste needs "text"');
      break;
    case 'upload': {
      if (!Array.isArray(o.files)) fail(where, 'upload needs "files": [{ "name": ... }]');
      for (const f of o.files as unknown[]) {
        const x = f as Record<string, unknown>;
        if (!x || typeof x !== 'object' || typeof x.name !== 'string') fail(where, 'each upload file needs a "name"');
        if (x.type !== undefined && typeof x.type !== 'string') fail(where, 'file "type" must be a string');
        if (x.text !== undefined && typeof x.text !== 'string') fail(where, 'file "text" must be a string');
        if (x.size !== undefined && (!Number.isInteger(x.size) || (x.size as number) < 0 || (x.size as number) > 10_000_000)) fail(where, 'file "size" must be an integer 0..10000000');
      }
      break;
    }
    case 'waitFor': {
      const has = (o.target !== undefined ? 1 : 0) + (o.text !== undefined ? 1 : 0);
      if (has !== 1) fail(where, 'waitFor needs exactly one of "target" or "text"');
      if (o.target !== undefined) validateTarget(o.target, where);
      if (o.text !== undefined && typeof o.text !== 'string') fail(where, '"text" must be a string');
      if (o.gone !== undefined && typeof o.gone !== 'boolean') fail(where, '"gone" must be a boolean');
      if (o.timeoutMs !== undefined && (typeof o.timeoutMs !== 'number' || o.timeoutMs < 0 || o.timeoutMs > 10_000)) fail(where, 'waitFor "timeoutMs" must be between 0 and 10000');
      break;
    }
    case 'type':
      if (typeof o.text !== 'string') fail(where, 'type needs "text"');
      break;
    case 'select':
      if (typeof o.option !== 'string') fail(where, 'select needs "option" (value or text)');
      break;
    case 'keydown': case 'keyup':
      if (typeof o.key !== 'string') fail(where, `${kind} needs "key"`);
      if (o.target !== undefined) validateTarget(o.target, where);
      checkMods(o, where);
      break;
    case 'rerender':
      if (!o.props || typeof o.props !== 'object' || Array.isArray(o.props)) fail(where, 'rerender needs "props" object');
      break;
    case 'wait':
      if (typeof o.ms !== 'number' || o.ms < 0 || o.ms > 10_000) fail(where, 'wait needs "ms" between 0 and 10000');
      break;
    case 'advance':
      fail(where, 'write the step as { "advance": <ms> }');
      break;
    case 'unmount':
      break;
    default:
      fail(where, `unknown step "${kind}"`);
  }
  return o as Step;
}

export function validateScenario(v: unknown, where: string): Scenario {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(where, 'scenario must be an object');
  const o = v as Record<string, unknown>;
  if (typeof o.name !== 'string' || !o.name) fail(where, 'scenario needs a non-empty "name"');
  const props = o.props ?? {};
  if (typeof props !== 'object' || Array.isArray(props) || props === null) fail(where, '"props" must be an object');
  const steps = o.steps ?? [];
  if (!Array.isArray(steps)) fail(where, '"steps" must be an array');
  for (const k of Object.keys(o)) if (!['name', 'props', 'steps', 'note'].includes(k)) fail(where, `unknown key "${k}"`);
  return {
    name: o.name,
    props: props as Record<string, unknown>,
    steps: steps.map((s, i) => validateStep(s, `${where} step ${i}`)),
  };
}

export function parseScenarios(text: string, file = 'scenarios.jsonl'): Scenario[] {
  const out: Scenario[] = [];
  const names = new Set<string>();
  text.split('\n').forEach((line, i) => {
    const t = line.trim();
    if (!t || t.startsWith('//')) return;
    let v: unknown;
    try {
      v = JSON.parse(t);
    } catch (e) {
      fail(`${file}:${i + 1}`, `invalid JSON (${(e as Error).message})`);
    }
    const sc = validateScenario(v, `${file}:${i + 1}`);
    if (names.has(sc.name)) fail(`${file}:${i + 1}`, `duplicate scenario name "${sc.name}"`);
    names.add(sc.name);
    out.push(sc);
  });
  return out;
}

export function scenariosToJsonl(list: Scenario[]): string {
  const file = (s: Scenario) => ({ ...s, steps: s.steps.map((st) => (st.do === 'advance' ? { advance: st.ms } : st)) });
  return list.map((s) => JSON.stringify(file(s))).join('\n') + (list.length ? '\n' : '');
}

export function hasInteraction(s: Scenario): boolean {
  return s.steps.some((st) => !['rerender', 'wait', 'waitFor', 'advance', 'unmount'].includes(st.do));
}

/** True when a scenario uses the fake-clock `advance` step. */
export function usesAdvance(s: Scenario): boolean {
  return s.steps.some((st) => st.do === 'advance');
}
