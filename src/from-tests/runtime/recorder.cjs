// Runtime capture for `record --from-tests`. Plain CommonJS, no dependencies of its own.
// It runs INSIDE the user's test runner (vitest or jest), loaded by path from generated
// shim modules that stand in for @testing-library/react, @testing-library/user-event and
// @vue/test-utils. It only RECORDS: raw calls, the element each call acted on (as a target
// computed with the tool's own resolver), and what the DOM looked like afterwards.
// Turning calls into scenario steps happens in the tool (src/from-tests/map.ts).
//
// Environment: OCTANE_CORE_CJS (a bundle of the tool's target resolver, built per run),
// OCTANE_CAPTURE_OUT (jsonl file to append to), OCTANE_EXPORT_INDEX_FILE (project exports).
// State lives on globalThis so every copy of this file in one runner process shares it.
'use strict';
const fs = require('fs');
const CORE = require(process.env.OCTANE_CORE_CJS);

const G = (globalThis.__octaneRec ??= { out: process.env.OCTANE_CAPTURE_OUT, test: null, depth: 0, q: new WeakMap(), baseline: null, currentId: null });

const QUERY_RE = /^(get|query|find)(All)?By(Role|LabelText|Text|PlaceholderText|TestId|DisplayValue|AltText|Title)$/;
const WATCHED_GLOBALS = ['fetch', 'XMLHttpRequest', 'WebSocket', 'matchMedia', 'IntersectionObserver', 'ResizeObserver', 'localStorage', 'sessionStorage', 'Date', 'setTimeout', 'requestAnimationFrame', 'crypto'];
const TIMER_GLOBALS = ['Date', 'setTimeout', 'requestAnimationFrame'];

// Real-time gaps become `wait` steps only when something actually scheduled a timer long enough to
// sleep on (the test's own sleep, waitFor's polling and timeout, the component's debounce). A gap with
// only zero-delay timers (user-event's own pacing, React's scheduler) is machine load, not a wait:
// recording it made the generated scenarios depend on how busy the machine was.
const MIN_SLEEP_TIMER_MS = 20;
function installTimerSpy() {
  if (G.timerSpy) return;
  G.timerSpy = true;
  G.maxDelay = 0;
  const wrap = (target, name) => {
    const orig = target && target[name];
    if (typeof orig !== 'function' || orig.__octaneSpy) return;
    const spy = function (cb, d, ...rest) {
      const n = Number(d);
      if (Number.isFinite(n) && n > G.maxDelay) G.maxDelay = n;
      return orig.call(this, cb, d, ...rest);
    };
    spy.__octaneSpy = true;
    try { Object.defineProperty(target, name, { value: spy, configurable: true, writable: true }); } catch { /* keep */ }
  };
  const targets = [globalThis]; if (globalThis.window && globalThis.window !== globalThis) targets.push(globalThis.window);
  for (const t of targets) for (const n of ['setTimeout', 'setInterval']) wrap(t, n);
}
installTimerSpy();

function snapshotGlobals() {
  const o = {};
  for (const k of WATCHED_GLOBALS) { try { o[k] = globalThis[k]; } catch { o[k] = undefined; } }
  return o;
}
function fakeTimersActive() {
  const st = globalThis.setTimeout;
  return !!(st && (st.clock || st._isMockFunction || /fake|clock/i.test(st.name || '')));
}
function currentTestName() {
  if (G.currentId) return G.currentId;
  try {
    const st = globalThis.expect?.getState?.();
    if (st) return { file: st.testPath, name: st.currentTestName };
  } catch (e) { /* no expect */ }
  return { file: '?', name: '?' };
}
function test() {
  const id = currentTestName();
  if (!G.test || G.test.name !== id.name || G.test.file !== id.file) {
    G.test = { file: id.file, name: id.name, renders: [], unrouted: [], queries: 0 };
    G.lastReal = Date.now();
    G.lastFake = null;
    G.maxDelay = 0;
  }
  return G.test;
}

// ---------- props ----------
const SKIP = Symbol('skip');
function isMock(fn) { return typeof fn === 'function' && (fn._isMockFunction || (fn.mock && Array.isArray(fn.mock.calls))); }
function serializeProps(props, path, issues, spies) {
  const out = {};
  for (const [k, v] of Object.entries(props)) {
    const r = serializeValue(v, `${path}.${k}`, issues, spies, k);
    if (r !== SKIP) out[k] = r;
  }
  return out;
}
function serializeValue(v, path, issues, spies, key) {
  if (v === undefined) return { $undefined: true };
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') { if (!Number.isFinite(v)) { issues.push(`prop ${path}: non-finite number`); return SKIP; } return v; }
  if (typeof v === 'function') {
    if (isMock(v)) {
      const given = typeof v.getMockName === 'function' ? v.getMockName() : '';
      const name = given && !/^(vi\.fn|jest\.fn)\(\)$|^spy$/.test(given) ? given : key;
      spies.push({ name, fn: v, path });
      if (typeof v.getMockImplementation === 'function' && v.getMockImplementation()) issues.push(`approx: spy ${path} has an implementation; the scenario spy returns undefined`);
      return { $spy: name };
    }
    issues.push(`prop ${path}: plain function (${v.name || 'anonymous'}) is not serializable`);
    return SKIP;
  }
  if (typeof v === 'object') {
    if (v.$$typeof) { issues.push(`prop ${path}: element/JSX is not serializable`); return SKIP; }
    if (Array.isArray(v)) return v.map((x, i) => { const r = serializeValue(x, `${path}[${i}]`, issues, spies, key); return r === SKIP ? null : r; });
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) { issues.push(`prop ${path}: ${proto?.constructor?.name ?? 'object'} instance is not serializable`); return SKIP; }
    const o = {};
    for (const [k, x] of Object.entries(v)) { const r = serializeValue(x, `${path}.${k}`, issues, spies, k); if (r !== SKIP) o[k] = r; }
    return o;
  }
  issues.push(`prop ${path}: ${typeof v} is not serializable`);
  return SKIP;
}

// ---------- state, targets ----------
function stateOf(container) {
  const d = container.ownerDocument; const a = d.activeElement;
  let focus = null;
  if (a && a !== d.body && container.contains(a)) focus = CORE.pathOf(a, container);
  else if (a && a !== d.body && d.body.contains(a)) focus = '(outside) ' + CORE.pathOf(a, d.body);
  return { controls: CORE.controlStates(container), focus };
}
function targetFor(el, root) {
  // Label lookups need the document (the runner mounts attached); VTU mounts detached by default.
  if (!root.isConnected && root.ownerDocument?.body) {
    const doc = root.ownerDocument; const parent = root.parentNode; const next = root.nextSibling;
    doc.body.appendChild(root);
    try { return CORE.deriveTarget(el, root, G.q.get(el)); } finally { if (parent) parent.insertBefore(root, next); else root.remove(); }
  }
  return CORE.deriveTarget(el, root, G.q.get(el));
}
const tag = (el) => el?.tagName?.toLowerCase();
const isText = (el) => tag(el) === 'textarea' || (tag(el) === 'input' && !['checkbox', 'radio', 'file', 'button', 'submit', 'reset', 'range', 'color', 'hidden', 'image'].includes((el.type || 'text').toLowerCase()));
function facts(el) {
  return { tag: tag(el), type: el.type ?? null, text: isText(el), multiple: !!el.multiple, focused: el.ownerDocument.activeElement === el, files: el.type === 'file' };
}

// ---------- renders and actions ----------
function liveRenders(t) { return t.renders.filter((x) => !x.unmounted); }
function renderFor(el) {
  const t = test();
  for (let i = t.renders.length - 1; i >= 0; i--) {
    const r = t.renders[i];
    if (!r.unmounted && r.container && el && r.container.contains(el)) return r;
  }
  return null;
}
function snapInto(r, a) {
  if (!r.container) return;
  a.dom = r.container.innerHTML;
  a.state = stateOf(r.container);
  a.spy = Object.fromEntries(r.spies.map((s) => [s.name, s.fn.mock.calls.length]));
  if (r.vue && r.vueWrapper) { const em = r.vueWrapper.emitted(); for (const e of r.emitSpies) a.spy[e.name] = (em[e.name] ?? []).length; }
}
function push(r, a) { r.actions.push(a); snapInto(r, a); }
function checkpoint(why) {
  if (G.inAct) return; // inside act(): React has not committed yet; act's own checkpoint follows
  const t = G.test; if (!t) return;
  const live = liveRenders(t); if (!live.length) return;
  if (fakeTimersActive()) {
    const now = Date.now();
    if (G.lastFake != null && now > G.lastFake) {
      const ms = now - G.lastFake;
      for (const x of live) push(x, { kind: 'wait', api: `fake-clock advance (${why})`, ms: Math.min(ms, 10000), capped: ms > 10000, fake: true });
    }
    G.lastFake = now;
    return;
  }
  const real = Date.now() - (G.lastReal ?? Date.now());
  const slept = (G.maxDelay ?? 0) >= MIN_SLEEP_TIMER_MS;
  G.maxDelay = 0;
  // Gaps right after waitFor/findBy are waiting by definition; elsewhere only a long gap (a sleep) counts. Either way a timer long enough to sleep on must have been scheduled, so machine load does not change the output.
  if (slept && real >= (/waitFor|findBy/.test(why) ? 40 : 100)) {
    const ms = Math.min(10000, Math.ceil((real * 1.5) / 50) * 50);
    for (const x of live) push(x, { kind: 'wait', api: `real-time gap (${why})`, ms, gap: real });
  }
  G.lastReal = Date.now();
}
// One call into the testing library. Returns a handle to finish with afterAction().
function begin(info, el) {
  const t = test();
  checkpoint(info.api);
  const r = el ? renderFor(el) : liveRenders(t).at(-1);
  if (!r) { t.unrouted.push(`${info.api}: target is outside every rendered container (portal, document, or stale element)`); return null; }
  const a = { ...info, el: el ? facts(el) : null, target: el ? targetFor(el, r.container) : null };
  r.actions.push(a);
  return { r, a };
}
function afterAction(h) {
  if (h) snapInto(h.r, h.a);
  G.lastReal = Date.now();
  if (fakeTimersActive()) G.lastFake = Date.now();
}

// ---------- queries ----------
function wrapQueryFn(fn, name, within) {
  if (typeof fn !== 'function' || !QUERY_RE.test(name)) return fn;
  const tagEl = (el, args, nth) => { if (el && typeof el === 'object' && el.nodeType === 1) G.q.set(el, { query: name, args, nth, within }); };
  const tagRes = (res, args) => { if (Array.isArray(res)) res.forEach((e, i) => tagEl(e, args, i)); else tagEl(res, args); return res; };
  return function (...args) {
    const t = G.test; if (t) { t.queries++; checkpoint('query'); }
    const res = fn.apply(this, args);
    if (res && typeof res.then === 'function') return res.then((v) => { checkpoint('findBy'); return tagRes(v, args); });
    G.lastReal = Date.now(); // a sync query's own run time is not a wait in the test
    return tagRes(res, args);
  };
}
function wrapQueries(obj, within, skipFirstArg) {
  const o = { ...obj };
  for (const k of Object.keys(obj)) {
    if (!QUERY_RE.test(k)) continue;
    if (skipFirstArg) {
      const f = obj[k];
      const inner = wrapQueryFn((...rest) => f(G.pendingContainer, ...rest), k, true);
      o[k] = (c, ...rest) => { G.pendingContainer = c; return inner(...rest); };
    } else o[k] = wrapQueryFn(obj[k], k, within);
  }
  return o;
}

// ---------- fireEvent init, files ----------
function fileDescs(files) {
  if (!files) return [];
  return Array.from(files).map((f) => ({ name: String(f?.name ?? 'file'), type: String(f?.type ?? ''), size: Number(f?.size ?? 0) }));
}
function pickInit(init) {
  if (!init || typeof init !== 'object') return null;
  const o = {};
  for (const k of ['key', 'code', 'shiftKey', 'ctrlKey', 'altKey', 'metaKey', 'button', 'detail']) if (init[k] !== undefined) o[k] = init[k];
  if (init.target && typeof init.target === 'object') {
    o.target = {};
    for (const k of ['value', 'checked']) if (k in init.target) o.target[k] = init.target[k];
    if ('files' in init.target) o.target.files = fileDescs(init.target.files);
  }
  return o;
}

// ---------- React Testing Library ----------
function resolveIdentity(type) {
  if (typeof type === 'string') return { kind: 'host', name: type };
  if (typeof type === 'symbol') return { kind: 'fragment', name: String(type) };
  if (type && typeof type === 'object' && type.$$typeof) {
    const s = String(type.$$typeof);
    if (/provider|context/i.test(s)) return { kind: 'provider', name: s };
    if (/memo|forward_ref|lazy/i.test(s)) return resolveIdentity(type.type ?? type.render);
    return { kind: 'object', name: s };
  }
  if (typeof type === 'function') return { kind: 'component', name: type.displayName || type.name || 'anonymous', ref: type };
  return { kind: 'unknown', name: String(type) };
}
function describeTree(el, depth = 0) {
  if (el == null || typeof el === 'boolean') return null;
  if (typeof el !== 'object') return { text: String(el) };
  if (Array.isArray(el)) return { list: el.map((x) => describeTree(x, depth + 1)) };
  if (!el.$$typeof) return { other: true };
  const id = resolveIdentity(el.type);
  const { children, ...rest } = el.props ?? {};
  return { type: { kind: id.kind, name: id.name }, ref: id.ref, propsRaw: rest, children: children === undefined ? undefined : describeTree(children, depth + 1) };
}
function envIssues() {
  const now = snapshotGlobals();
  const env = [];
  for (const k of WATCHED_GLOBALS) if (G.baseline && now[k] !== G.baseline[k]) env.push(TIMER_GLOBALS.includes(k) ? 'fake-timers' : `stubbed-global:${k}`);
  return [...new Set(env)];
}

function wrapRTL(real) {
  const w = { ...real };
  w.render = function (ui, options = {}) {
    const t = test();
    checkpoint('render');
    const result = real.render(ui, options);
    const r = { index: t.renders.length, container: result.container, actions: [], spies: [], issues: [], unmounted: false };
    const id = resolveIdentity(ui?.type);
    r.root = { kind: id.kind, name: id.name };
    r.componentRef = id.ref;
    if (options.wrapper) {
      r.wrapper = { name: options.wrapper.displayName || options.wrapper.name || 'anonymous', ref: options.wrapper };
      try {
        const MARK = { $$typeof: Symbol.for('react.element'), type: '__octane_slot__', props: {}, key: null, ref: null };
        r.wrapperTree = describeTree(options.wrapper({ children: MARK }));
      } catch (e) { r.wrapperTree = { error: `calling wrapper outside render failed: ${String(e.message).split('\n')[0]}` }; }
    }
    for (const k of ['container', 'baseElement', 'hydrate', 'queries', 'legacyRoot']) if (options[k] !== undefined) r.issues.push(`render option "${k}" (not reproducible by the runner)`);
    const hasElementChildren = (c) => c != null && typeof c === 'object' && (Array.isArray(c) ? c.some(hasElementChildren) : !!c.$$typeof);
    if (id.kind !== 'component' || hasElementChildren(ui.props?.children)) { r.tree = describeTree(ui); if (id.kind === 'component') r.root.kind = 'composition'; }
    else r.props = serializeProps(ui.props ?? {}, 'props', r.issues, r.spies);
    r.env = envIssues();
    r.mount = {};
    snapInto(r, r.mount);
    t.renders.push(r);
    G.lastReal = Date.now(); if (fakeTimersActive()) G.lastFake = Date.now();
    const bound = wrapQueries(result, false, false);
    bound.rerender = (next) => {
      checkpoint('rerender');
      const res = result.rerender(next);
      const nid = resolveIdentity(next?.type);
      if (nid.ref !== r.componentRef) push(r, { kind: 'rerender', api: 'rerender', refused: `rerender with a different root (${nid.name})` });
      else { const iss = []; const props = serializeProps(next.props ?? {}, 'rerender', iss, r.spies); r.issues.push(...iss); push(r, { kind: 'rerender', api: 'rerender', props }); }
      G.lastReal = Date.now();
      return res;
    };
    bound.unmount = () => { checkpoint('unmount'); const res = result.unmount(); r.unmounted = true; push(r, { kind: 'unmount', api: 'unmount' }); return res; };
    return bound;
  };
  w.screen = wrapQueries(real.screen, false, false);
  for (const k of Object.keys(real)) if (QUERY_RE.test(k)) w[k] = wrapQueries({ [k]: real[k] }, true, true)[k];
  w.within = w.getQueriesForElement = (el, ...rest) => wrapQueries(real.within(el, ...rest), true, false);
  const fe = function (el, ev) { return real.fireEvent(el, ev); };
  for (const k of Object.keys(real.fireEvent)) {
    fe[k] = function (el, init) {
      if (G.depth > 0) return real.fireEvent[k](el, init);
      const h = begin({ kind: 'fire', api: `fireEvent.${k}`, name: k, init: pickInit(init) }, el);
      G.depth++;
      try { return real.fireEvent[k](el, init); } finally { G.depth--; afterAction(h); }
    };
  }
  w.fireEvent = fe;
  w.act = function (cb) {
    G.inAct = (G.inAct ?? 0) + 1;
    let res;
    try { res = real.act(cb); } finally { G.inAct--; }
    const done = () => checkpoint('act');
    done(); // React 18 act returns a thenable even for sync callbacks; most tests never await it
    if (res && typeof res.then === 'function') return res.then((v) => { done(); return v; });
    return res;
  };
  w.waitFor = async (...a) => { const v = await real.waitFor(...a); checkpoint('waitFor'); return v; };
  return w;
}

// ---------- user-event ----------
function ueArgs(method, args) {
  const o = args[2] && typeof args[2] === 'object' ? args[2] : {};
  switch (method) {
    case 'type': return [String(args[1] ?? ''), { skipClick: !!o.skipClick, initialSelection: o.initialSelectionStart !== undefined || o.initialSelectionEnd !== undefined }];
    case 'selectOptions': return [[].concat(args[1]).map((v) => (v && typeof v === 'object' ? (v.value ?? v.textContent ?? null) : v))];
    case 'upload': return [fileDescs([].concat(args[1]))];
    case 'keyboard': case 'paste': return [typeof args[0] === 'string' ? args[0] : null];
    case 'tab': return [{ shift: !!(args[0] && args[0].shift) }];
    default: return [];
  }
}
function focusedEl() { const a = document.activeElement; return a && a !== document.body ? a : null; }
function wrapUserApi(api) {
  const out = Object.create(api);
  for (const m of Object.keys(api).concat(Object.getOwnPropertyNames(Object.getPrototypeOf(api) ?? {}))) {
    const f = api[m];
    if (typeof f !== 'function' || m === 'constructor' || m === 'setup') continue;
    out[m] = async function (...args) {
      if (G.depth > 0) return f.apply(api, args);
      let h;
      if (m === 'tab') {
        G.depth++;
        let res;
        try { res = await f.apply(api, args); } finally { G.depth--; }
        h = begin({ kind: 'user', api: 'user.tab', name: 'tab', args: ueArgs('tab', args) }, focusedEl());
        if (!h) { const r = liveRenders(test()).at(-1); if (r) { push(r, { kind: 'user', api: 'user.tab', name: 'tab', args: ueArgs('tab', args), el: null, target: null }); } }
        afterAction(h);
        return res;
      }
      if (m === 'keyboard' || m === 'paste') h = begin({ kind: 'user', api: `user.${m}`, name: m, args: ueArgs(m, args) }, focusedEl());
      else h = begin({ kind: 'user', api: `user.${m}`, name: m, args: ueArgs(m, args) }, args[0] && args[0].nodeType === 1 ? args[0] : null);
      G.depth++;
      try { return await f.apply(api, args); } finally { G.depth--; afterAction(h); }
    };
  }
  return out;
}
function wrapUserEvent(real) {
  const d = real.default ?? real.userEvent ?? real;
  const wrapped = wrapUserApi(d);
  wrapped.setup = (...a) => wrapUserApi(d.setup(...a));
  return wrapped;
}

// ---------- Vue Test Utils ----------
const KEY_ALIAS = { enter: 'Enter', esc: 'Escape', space: ' ', tab: 'Tab', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', delete: 'Delete' };
const TRIGGER_MAP = { click: 'click', dblclick: 'dblClick', submit: 'submit', focus: 'focus', blur: 'blur', input: 'input', change: 'change', keydown: 'keyDown', keyup: 'keyUp', mouseenter: 'mouseEnter', mouseover: 'mouseOver', mouseleave: 'mouseLeave', mouseout: 'mouseOut' };
function wrapVTU(real) {
  const w = { ...real };
  w.mount = function (comp, options = {}) {
    const t = test();
    const vw = real.mount(comp, options);
    const r = { index: t.renders.length, container: vw.element.parentElement, actions: [], spies: [], issues: [], unmounted: false, vue: true };
    r.root = { kind: 'component', name: comp.name || comp.__name || (comp.__file ? comp.__file.split('/').pop().replace(/\.vue$/, '') : 'anonymous') };
    r.componentRef = comp;
    r.props = serializeProps(options.props ?? options.propsData ?? {}, 'props', r.issues, r.spies);
    const emits = Array.isArray(comp.emits) ? comp.emits : Object.keys(comp.emits ?? {});
    r.emitSpies = emits.map((e) => ({ prop: 'on' + e[0].toUpperCase() + e.slice(1), name: e }));
    for (const e of r.emitSpies) r.props[e.prop] = { $spy: e.name };
    r.vueWrapper = vw;
    if (options.global && Object.keys(options.global).length) r.issues.push(`mount option global.${Object.keys(options.global).join('/global.')} (plugins/stubs/provide are not reproducible)`);
    if (options.slots) r.issues.push('mount option slots (only a default string slot maps to children)');
    r.env = envIssues();
    r.mount = {};
    snapInto(r, r.mount);
    t.renders.push(r);
    G.lastReal = Date.now();
    return vw;
  };
  w.shallowMount = function (comp, options = {}) { const vw = w.mount(comp, { ...options, shallow: true }); test().renders.at(-1).issues.push('shallowMount: children are stubbed, the runner mounts them for real'); return vw; };
  const patch = (proto) => {
    if (!proto) return;
    const trig = proto.trigger, setV = proto.setValue, setProps = proto.setProps, unmount = proto.unmount;
    if (trig) proto.trigger = async function (evt, init) {
      if (G.depth > 0) return trig.call(this, evt, init);
      const el = this.element;
      const [base, ...modsK] = String(evt).split('.');
      let ini = init ? { ...init } : null;
      if ((base === 'keydown' || base === 'keyup') && modsK.length) {
        const k = modsK.filter((x) => KEY_ALIAS[x] || x.length === 1);
        const m = modsK.filter((x) => ['shift', 'ctrl', 'alt', 'meta'].includes(x));
        ini = { ...(init || {}), key: KEY_ALIAS[k[0]] ?? k[0] };
        for (const x of m) ini[x + 'Key'] = true;
      }
      if (base === 'change' || base === 'input') ini = { ...(ini || {}), target: { value: el.value } };
      const name = TRIGGER_MAP[base] ?? null;
      const h = begin({ kind: 'fire', api: `trigger('${evt}')`, name, init: pickInit(ini) }, el);
      G.depth++;
      try { return await trig.call(this, evt, init); } finally { G.depth--; afterAction(h); }
    };
    if (setV) proto.setValue = async function (v) {
      if (G.depth > 0) return setV.call(this, v);
      const h = begin({ kind: 'vtu-setValue', api: 'setValue', value: Array.isArray(v) ? null : typeof v === 'object' ? null : v }, this.element);
      G.depth++;
      try { return await setV.call(this, v); } finally { G.depth--; afterAction(h); }
    };
    if (setProps) proto.setProps = async function (p) {
      const t = test();
      const r = t.renders.find((x) => x.vueWrapper === this);
      const res = await setProps.call(this, p);
      if (r) { const iss = []; const props = { ...(r.lastProps ?? r.props), ...serializeProps(p, 'setProps', iss, r.spies) }; r.lastProps = props; r.issues.push(...iss); push(r, { kind: 'rerender', api: 'setProps', props }); }
      return res;
    };
    if (unmount) proto.unmount = function () {
      const t = test();
      const r = t.renders.find((x) => x.vueWrapper === this);
      const res = unmount.call(this);
      if (r) { r.unmounted = true; const a = { kind: 'unmount', api: 'unmount' }; push(r, a); delete a.spy; /* VTU clears emitted() on unmount: nothing to compare */ }
      return res;
    };
  };
  patch(real.BaseWrapper?.prototype);
  patch(real.VueWrapper?.prototype);
  patch(real.DOMWrapper?.prototype);
  return w;
}

// ---------- lifecycle ----------
function beforeTest(id) { G.currentId = id ?? null; G.test = null; test(); G.baseline ??= snapshotGlobals(); }
async function flush(importer) {
  const t = G.test;
  if (!t) return;
  checkpoint('end');
  G.test = null;
  if (!t.renders.length && !t.unrouted.length) return;
  let index = [];
  try { index = JSON.parse(fs.readFileSync(process.env.OCTANE_EXPORT_INDEX_FILE, 'utf8')); } catch (e) { /* no index: every render is refused as "not a project export" */ }
  const check = async (ref, name) => {
    if (!ref) return null;
    const named = index.filter((x) => x.name === name || x.export === name);
    for (const c of named.length ? named : index.slice(0, 300)) {
      try { const m = await importer(c.abs); if (m[c.export] === ref || (c.export === 'default' && (m.default === ref || m.default?.default === ref))) return { file: c.file, export: c.export }; } catch (e) { /* not importable here */ }
    }
    if (ref.__file) { const c = index.find((x) => ref.__file.endsWith(x.file)); if (c) return { file: c.file, export: c.export }; }
    return null;
  };
  const walk = async (tree) => {
    if (!tree || typeof tree !== 'object') return;
    if (tree.ref) tree.unit = await check(tree.ref, tree.type.name);
    delete tree.ref;
    if (tree.propsRaw) {
      const iss = [], spies = [];
      tree.props = serializeProps(tree.propsRaw, 'props', iss, spies);
      tree.spies = spies.map((s) => s.name);
      tree.issues = iss;
      delete tree.propsRaw;
    }
    if (tree.children) await walk(tree.children);
    if (tree.list) for (const x of tree.list) await walk(x);
  };
  for (const r of t.renders) {
    r.unit = await check(r.componentRef, r.root.name);
    if (r.componentRef && !r.unit) r.issues.push(`component ${r.root.name} is not an export of a project module (test-local, mocked, or re-wrapped)`);
    if (r.wrapper) { r.wrapper.unit = await check(r.wrapper.ref, r.wrapper.name); delete r.wrapper.ref; await walk(r.wrapperTree); }
    await walk(r.tree);
    delete r.componentRef; delete r.container; delete r.vueWrapper;
    r.spies = r.spies.map((s) => s.name);
  }
  const line = JSON.stringify({ file: t.file, test: t.name, renders: t.renders, unrouted: t.unrouted, queries: t.queries }, (k, v) => (typeof v === 'function' ? undefined : v));
  if (G.out) fs.appendFileSync(G.out, line + '\n');
}
function wrapTimerApi(vi) {
  for (const k of ['advanceTimersByTime', 'advanceTimersByTimeAsync', 'runAllTimers', 'runAllTimersAsync', 'runOnlyPendingTimers', 'runOnlyPendingTimersAsync', 'advanceTimersToNextTimer', 'advanceTimersToNextTimerAsync']) {
    const f = vi[k]; if (typeof f !== 'function' || f.__octane) continue;
    vi[k] = function (...a) { const r = f.apply(this, a); if (r && typeof r.then === 'function') return r.then((v) => { checkpoint(k); return v; }); checkpoint(k); return r; };
    vi[k].__octane = true;
  }
}
module.exports = { wrapTimerApi, checkpoint, wrapRTL, wrapUserEvent, wrapVTU, beforeTest, flush };
