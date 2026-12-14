// Environment-independent page core: steps, target resolution, observation, prop
// mapping, step labels. No Node and no jsdom imports: everything it needs from the
// environment comes through `PageHost`, so it can be bundled for a real browser.
// `child.ts` is the jsdom host (environment, error hooks, job/out protocol).
import type { DomElement, Modifiers, Observation, Probe, SpyCall, Step, Target, UploadFile } from '../types.js';
import { controlStates, normalizeChildren, normalizeElement, pathOf, scanIds } from '../normalize.js';
import { bestTarget, cssPath, describeTarget, findAll } from './targets.js';

const modInit = (m: Modifiers | undefined) => ({ shiftKey: !!m?.shift, ctrlKey: !!m?.ctrl, altKey: !!m?.alt, metaKey: !!m?.meta });
function modLabel(m: Modifiers): string {
  const on = (['shift', 'ctrl', 'alt', 'meta'] as const).filter((k) => m[k]);
  return on.length ? ` (${on.join('+')})` : '';
}
import { hydrateProps, serializeValue } from './serialize.js';

export interface Handle {
  /** Element the framework wraps the component in (Angular host, custom element). */
  host?: Element;
  /** The adapter's own judgement that the host carries behavior (Angular host bindings). */
  keepHost?: boolean;
  rerender?(props: Record<string, unknown>): unknown;
  unmount?(): unknown;
}
export interface Runtime {
  mount(container: HTMLElement, props: Record<string, unknown>, component: unknown): Handle | Promise<Handle>;
  settle?(): unknown;
  act?(fn: () => unknown): Promise<unknown>;
}

/** What the environment provides to the page core. */
export interface PageHost {
  win: Window & typeof globalThis;
  /** Run fn inside the framework's act, then settle; errors are recorded, never thrown. */
  act(fn: () => unknown): Promise<void>;
  /** Record a runner message in the errors channel. */
  error(msg: string): void;
  /** Drain the console and errors channels for one observation. */
  drain(): { console: Observation['console']; errors: string[] };
  /** Real-time sleep (the `wait` step). */
  sleep(ms: number): Promise<void>;
  /** Fake clock only: run the timers due within `ms`, then settle (the `advance` step). */
  advance?(ms: number): Promise<void>;
  hostMode?: 'children' | 'keep';
  side?: 'original' | 'port';
  propMap?: Record<string, string>;
}

export interface Ctx {
  handle: Handle | null;
  makeProps(p: Record<string, unknown>): Record<string, unknown>;
}

export const initialTitle = 'octane-anything';
/** Prefix of the fatal message when the component's mount threw. */
export const MOUNT_FAILED = 'mount failed:';
const POLL_MS = 10;
const hasMods = (m: Modifiers) => !!(m.shift || m.ctrl || m.alt || m.meta);
const INTERACTIVE = 'button, a[href], input, textarea, select, summary, [role=button], [role=checkbox], [role=tab], [role=switch], [role=link], [role=menuitem], [tabindex], form';

export function stepLabel(s: Step): string {
  const t = 'target' in s && s.target ? ' ' + describeTarget(s.target) : '';
  switch (s.do) {
    case 'type': return `type ${JSON.stringify(s.text)} into${t}`;
    case 'select': return `select ${JSON.stringify(s.option)} in${t}`;
    case 'keydown': case 'keyup': return `${s.do} ${s.key}${t}${modLabel(s)}`;
    case 'click': case 'dblclick': return `${s.do}${t}${modLabel(s)}`;
    case 'tab': return s.shift ? 'shift+tab' : 'tab';
    case 'paste': return `paste ${JSON.stringify(s.text)} into${t}`;
    case 'upload': return `upload ${s.files.map((f) => f.name).join(', ') || '(no files)'} to${t}`;
    case 'waitFor': return `waitFor${s.gone ? ' gone' : ''} ${s.target ? describeTarget(s.target) : 'text=' + JSON.stringify(s.text)}`;
    case 'rerender': return `rerender ${JSON.stringify(s.props)}`;
    case 'wait': return `wait ${s.ms}ms`;
    case 'advance': return `advance ${s.ms}ms`;
    default: return s.do + t;
  }
}

export function isTextField(el: Element): el is HTMLInputElement | HTMLTextAreaElement {
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea') return true;
  if (tag !== 'input') return false;
  const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
  return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'hidden', 'range', 'color'].includes(type);
}

/** Fields whose presence blocks implicit submission when a form has no submit button (HTML spec). */
const BLOCKING = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'date', 'month', 'week', 'time', 'datetime-local', 'number']);

export function createPage(host: PageHost) {
  const win = host.win;
  const document = win.document;
  const act = host.act;
  let spyLog: SpyCall[] = [];
  let lastPrevented: boolean | undefined;
  let headBaseline = new Set<Node>();
  let currentHost: Element | null = null;
  let currentKeepHost = false;

  // Every submit, however it started (submit step, Enter, a submit button's click),
  // is seen here last, after the component's handlers: record whether its default
  // action (navigation) was prevented.
  win.addEventListener('submit', (e) => {
    lastPrevented = e.defaultPrevented;
  });

  /** Value of a text field when it last gained focus, to fire `change` on blur like a browser. */
  const valueAtFocus = new WeakMap<Element, string>();

  function isFocusable(el: Element): boolean {
    const tag = el.tagName.toLowerCase();
    if ((el as HTMLButtonElement).disabled) return false;
    if (['input', 'select', 'textarea', 'button', 'summary'].includes(tag)) return true;
    if (tag === 'a' && el.hasAttribute('href')) return true;
    return el.hasAttribute('tabindex') || (el as HTMLElement).isContentEditable === true;
  }

  async function commitAndBlurActive(): Promise<void> {
    const a = document.activeElement;
    if (!a || a === document.body) return;
    await act(() => {
      if (isTextField(a) && valueAtFocus.has(a) && valueAtFocus.get(a) !== a.value) {
        a.dispatchEvent(new win.Event('change', { bubbles: true }));
      }
      valueAtFocus.delete(a);
      (a as HTMLElement).blur();
    });
  }

  async function focusOn(el: Element): Promise<void> {
    if (isDisabled(el)) return;
    if (document.activeElement === el) return;
    await commitAndBlurActive();
    await act(() => {
      (el as HTMLElement).focus();
    });
    if (isTextField(el)) valueAtFocus.set(el, el.value);
  }

  function mouse(el: Element, type: string, extra: MouseEventInit = {}): boolean {
    const bubbles = !['mouseenter', 'mouseleave', 'pointerenter', 'pointerleave'].includes(type);
    const Ctor = type.startsWith('pointer') && win.PointerEvent ? win.PointerEvent : win.MouseEvent;
    return el.dispatchEvent(new Ctor(type, { bubbles, cancelable: true, composed: true, button: 0, view: win, ...extra }));
  }

  /**
   * A user cannot interact with a disabled control: a browser sends it no mouse
   * events and cannot focus or edit it. jsdom would still deliver a synthetic
   * event to listeners on the element itself (Angular, vanilla) while delegating
   * frameworks ignore it, so the runner does what a browser does: nothing.
   */
  function isDisabled(el: Element): boolean {
    try {
      return el.matches(':disabled');
    } catch {
      return (el as HTMLButtonElement).disabled === true;
    }
  }

  async function click(el: Element, detail = 1, mods?: Modifiers): Promise<void> {
    if (isDisabled(el)) return;
    // An element the previous action removed cannot be clicked again.
    if (!el.isConnected) return;
    const m = modInit(mods);
    await act(() => {
      mouse(el, 'pointerdown', { detail, ...m });
      mouse(el, 'mousedown', { detail, ...m });
    });
    if (isFocusable(el)) await focusOn(el);
    else if (document.activeElement && document.activeElement !== document.body && !el.contains(document.activeElement)) {
      // Clicking a non-focusable spot still blurs the focused field in a browser.
      await commitAndBlurActive();
    }
    await act(() => {
      mouse(el, 'pointerup', { detail, ...m });
      mouse(el, 'mouseup', { detail, ...m });
      mouse(el, 'click', { detail, ...m });
    });
  }

  /**
   * Whether a browser would insert this character: not into a read-only field, not past
   * maxlength, and only characters a number field accepts (digits, sign, point, exponent).
   */
  function accepts(el: HTMLInputElement | HTMLTextAreaElement, ch: string): boolean {
    if (el.readOnly) return false;
    const max = el.maxLength;
    if (typeof max === 'number' && max >= 0 && el.value.length >= max) return false;
    if (el.tagName.toLowerCase() === 'input' && (el as HTMLInputElement).type === 'number' && !/[0-9eE+\-.]/.test(ch)) return false;
    return true;
  }

  function nativeValueSetter(el: Element): ((v: string) => void) | undefined {
    const proto = el.tagName.toLowerCase() === 'textarea' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
    return Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  }

  function key(el: Element, type: 'keydown' | 'keyup' | 'keypress', k: string, mods?: Modifiers): boolean {
    const init: KeyboardEventInit = { key: k, bubbles: true, cancelable: true, composed: true };
    // Without modifiers the event is built exactly as before (recordings depend on nothing else).
    return el.dispatchEvent(new win.KeyboardEvent(type, mods ? { ...init, ...modInit(mods) } : init));
  }

  // ------------------------------------------------------------ keyboard activation
  /** Element whose Space keydown was not prevented: its keyup activates it (HTML). */
  let spaceArmed: Element | null = null;
  function activationKind(el: Element): 'button' | 'link' | 'toggle' | 'summary' | null {
    const tag = el.tagName.toLowerCase();
    if (tag === 'button') return 'button';
    if (tag === 'input') {
      const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
      if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
      if (type === 'checkbox' || type === 'radio') return 'toggle';
      return null;
    }
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (tag === 'summary') return 'summary';
    return null;
  }
  /**
   * Default activation behavior of keys (HTML): Enter on keydown activates a button,
   * link or summary; Space activates a button, checkbox, radio or summary on keyup
   * (when its keydown was not prevented). Enter in a field submits implicitly.
   * Activation is a click with detail 0. `go` is false when the key event was prevented.
   */
  async function activation(el: Element, type: 'keydown' | 'keyup', k: string, go: boolean, mods?: Modifiers): Promise<void> {
    const kind = activationKind(el);
    const clickIt = async () => {
      if (isDisabled(el) || !el.isConnected) return;
      await act(() => { mouse(el, 'click', { detail: 0, ...modInit(mods) }); });
    };
    if (type === 'keydown') {
      if (k === ' ') spaceArmed = go && (kind === 'button' || kind === 'toggle' || kind === 'summary') ? el : null;
      if (!go) return;
      if (k === 'Enter') {
        if (kind === 'button' || kind === 'link' || kind === 'summary') await clickIt();
        else await implicitSubmit(el);
      }
      return;
    }
    if (k === ' ') {
      const armed = spaceArmed === el;
      spaceArmed = null;
      if (armed && go) await clickIt();
    }
  }

  // ------------------------------------------------------------ tab order
  /** Effective tabindex: the attribute when valid, else 0 for natively focusable elements, else -1. */
  function tabIndexOf(el: Element): number {
    const a = el.getAttribute('tabindex');
    if (a !== null && /^\s*-?\d+\s*$/.test(a)) return parseInt(a, 10);
    const tag = el.tagName.toLowerCase();
    if (tag === 'input') return (el as HTMLInputElement).type === 'hidden' ? -1 : 0;
    if (['select', 'textarea', 'button', 'iframe'].includes(tag)) return 0;
    if (tag === 'a' || tag === 'area') return el.hasAttribute('href') ? 0 : -1;
    if (tag === 'summary') return el.parentElement?.tagName === 'DETAILS' && el.parentElement.querySelector(':scope > summary') === el ? 0 : -1;
    if ((el as HTMLElement).isContentEditable || el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === '') return 0;
    return -1;
  }
  /** Not rendered or not reachable: hidden, display:none / visibility:hidden (inline), inert, inside a closed <details>. */
  function unreachable(el: Element): boolean {
    for (let cur: Element | null = el; cur && cur !== document.documentElement; cur = cur.parentElement) {
      if (cur.hasAttribute('hidden') || cur.hasAttribute('inert')) return true;
      const st = (cur as HTMLElement).style;
      if (st && (st.display === 'none' || (cur === el && st.visibility === 'hidden'))) return true;
      if (cur !== el && cur.tagName === 'DETAILS' && !cur.hasAttribute('open')) {
        const summary = cur.querySelector(':scope > summary');
        if (!summary || !summary.contains(el)) return true;
      }
    }
    try {
      const cs = win.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return true;
    } catch { /* no computed style: inline checks only */ }
    return false;
  }
  /** Sequential focus navigation order (HTML): positive tabindex ascending, then 0 in document order. */
  function tabOrder(forward: boolean): Element[] {
    const all = Array.from(document.body.querySelectorAll('*')).filter((e) => tabIndexOf(e) >= 0 && !isDisabled(e) && !unreachable(e));
    // A radio group is one stop: its checked radio, else its first (forward) or last (backward).
    const groups = new Map<string, Element[]>();
    for (const e of all) {
      if (e.tagName === 'INPUT' && (e as HTMLInputElement).type === 'radio' && (e as HTMLInputElement).name) {
        const r = e as HTMLInputElement;
        const k = (r.form ? 'f' : 'd') + ':' + r.name;
        const g = groups.get(k) ?? [];
        g.push(e);
        groups.set(k, g);
      }
    }
    const keep = new Set<Element>();
    for (const g of groups.values()) {
      const checked = g.find((e) => (e as HTMLInputElement).checked);
      keep.add(checked ?? (forward ? g[0]! : g[g.length - 1]!));
    }
    const list = all.filter((e) => !(e.tagName === 'INPUT' && (e as HTMLInputElement).type === 'radio' && (e as HTMLInputElement).name) || keep.has(e));
    const pos = list.filter((e) => tabIndexOf(e) > 0).sort((a, b) => tabIndexOf(a) - tabIndexOf(b));
    return [...pos, ...list.filter((e) => tabIndexOf(e) === 0)];
  }
  async function tab(shift: boolean): Promise<void> {
    const active = document.activeElement;
    const from = active && active !== document.body ? active : null;
    const mods = { shift };
    let go = true;
    await act(() => { go = key(from ?? document.body, 'keydown', 'Tab', mods); });
    if (go) {
      const list = tabOrder(!shift);
      const i = from ? list.indexOf(from) : -1;
      let next: Element | undefined;
      if (from && i === -1) {
        // Focused but not in the order (tabindex=-1): continue from its position in the document.
        next = shift ? [...list].reverse().find((e) => from.compareDocumentPosition(e) & 2) : list.find((e) => from.compareDocumentPosition(e) & 4);
      } else if (shift) next = i === -1 ? list[list.length - 1] : list[i - 1];
      else next = list[i + 1];
      // Past either end, focus leaves the page (to the browser's own UI): the document has none.
      if (next) await focusOn(next);
      else await commitAndBlurActive();
    }
    const now = document.activeElement ?? document.body;
    await act(() => { key(now, 'keyup', 'Tab', mods); });
  }

  // ------------------------------------------------------------ paste / upload
  async function paste(el: Element, text: string): Promise<void> {
    if (isDisabled(el)) return;
    await focusOn(el);
    await act(() => {
      const data = { types: ['text/plain'], getData: (t: string) => (/^text(\/plain)?$/i.test(t) ? text : '') };
      const ev = new win.Event('paste', { bubbles: true, cancelable: true, composed: true });
      Object.defineProperty(ev, 'clipboardData', { value: data });
      if (!el.dispatchEvent(ev)) return;
      if (!isTextField(el) || el.readOnly) return;
      // A single-line field drops line breaks; maxlength truncates the insertion.
      let ins = el.tagName === 'INPUT' ? text.replace(/[\r\n]+/g, '') : text;
      const max = el.maxLength;
      if (typeof max === 'number' && max >= 0) ins = ins.slice(0, Math.max(0, max - el.value.length));
      if (!ins) return;
      if (!el.dispatchEvent(new win.InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertFromPaste', data: ins }))) return;
      const next = (isSanitized(el) ? rawText.get(el) ?? el.value : el.value) + ins;
      nativeValueSetter(el)?.call(el, next);
      if (isSanitized(el)) rawText.set(el, next);
      el.dispatchEvent(new win.InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: ins }));
    });
  }

  async function upload(el: Element, files: UploadFile[]): Promise<void> {
    if (el.tagName !== 'INPUT' || (el as HTMLInputElement).type !== 'file') {
      host.error('octane-anything: upload target is not an <input type=file>');
      return;
    }
    if (isDisabled(el)) return;
    const chosen = ((el as HTMLInputElement).multiple ? files : files.slice(0, 1)).map(
      (f) => new win.File([f.text ?? 'x'.repeat(f.size ?? 0)], f.name, { type: f.type ?? '', lastModified: 0 }),
    );
    // jsdom cannot build a FileList: an array with item() stands in, on the element itself.
    let list: File[] & { item?: (i: number) => File | null } = Object.assign([...chosen], { item: (i: number) => chosen[i] ?? null });
    const valueDesc = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value');
    Object.defineProperty(el, 'files', { configurable: true, get: () => list });
    Object.defineProperty(el, 'value', {
      configurable: true,
      get: () => (list.length ? 'C:\\fakepath\\' + list[0]!.name : ''),
      set: (v: string) => {
        // Setting "" clears the selection, as in a browser; other values are ignored.
        if (v === '' || v === null) list = Object.assign([], { item: () => null });
        else valueDesc?.set?.call(el, v);
      },
    });
    await act(() => {
      el.dispatchEvent(new win.Event('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
  }

  /** What the user has typed into a sanitized field (number, date, ...), which may not be a valid value yet. */
  const rawText = new WeakMap<Element, string>();
  function isSanitized(el: Element): boolean {
    return el.tagName === 'INPUT' && ['number', 'date', 'time', 'month', 'week', 'datetime-local', 'color', 'range'].includes((el as HTMLInputElement).type);
  }

  async function typeInto(el: Element, textToType: string): Promise<void> {
    if (isDisabled(el)) return;
    await focusOn(el);
    if (!isTextField(el)) {
      for (const ch of textToType) await act(() => { key(el, 'keydown', ch); key(el, 'keyup', ch); });
      return;
    }
    const setter = nativeValueSetter(el);
    for (const ch of textToType) {
      await act(() => {
        const go = key(el, 'keydown', ch);
        if (go && accepts(el, ch)) {
          key(el, 'keypress', ch);
          // Sanitized types (number, date, ...) hide invalid intermediate text ("-" on the way
          // to "-4"): keep what the user typed so far and let the control sanitize it, as a
          // browser keeps its own edit buffer.
          const sanitized = isSanitized(el);
          const next = (sanitized ? rawText.get(el) ?? el.value : el.value) + ch;
          el.dispatchEvent(new win.InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: ch }));
          setter?.call(el, next);
          if (sanitized) rawText.set(el, next);
          el.dispatchEvent(new win.InputEvent('input', { bubbles: true, inputType: 'insertText', data: ch }));
        }
        key(el, 'keyup', ch);
      });
    }
  }

  async function clearField(el: Element): Promise<void> {
    if (isDisabled(el)) return;
    await focusOn(el);
    if (!isTextField(el)) return;
    // Clearing an empty field changes nothing, so a browser fires no input event.
    if (el.value === '') return;
    if (el.readOnly) return;
    rawText.set(el, '');
    await act(() => {
      nativeValueSetter(el)?.call(el, '');
      el.dispatchEvent(new win.InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
    });
  }

  async function selectOption(el: Element, option: string): Promise<boolean> {
    if (el.tagName.toLowerCase() !== 'select') return false;
    if (isDisabled(el)) return true;
    const sel = el as HTMLSelectElement;
    const opt = Array.from(sel.options).find((o) => o.value === option) ??
      Array.from(sel.options).find((o) => (o.textContent ?? '').trim() === option);
    if (!opt) return false;
    await focusOn(el);
    await act(() => {
      if (sel.multiple) opt.selected = !opt.selected;
      else sel.value = opt.value;
      sel.dispatchEvent(new win.Event('input', { bubbles: true }));
      sel.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
    return true;
  }

  /**
   * HTML implicit submission for Enter in a field: never from a textarea; through the
   * form's default button (a click on it) if it has one, and not when that button is
   * disabled; with no submit button only when the form has exactly one blocking field.
   */
  async function implicitSubmit(el: Element): Promise<void> {
    if (el.tagName !== 'INPUT') return;
    const input = el as HTMLInputElement;
    if (!BLOCKING.has((input.type || 'text').toLowerCase())) return;
    const form = input.form;
    if (!form) return;
    const submitter = Array.from(form.elements).find(
      (e) => (e.tagName === 'BUTTON' && ((e as HTMLButtonElement).type || 'submit') === 'submit') || (e.tagName === 'INPUT' && ['submit', 'image'].includes((e as HTMLInputElement).type)),
    );
    if (submitter) {
      if ((submitter as HTMLButtonElement).disabled) return;
      await act(() => {
        (submitter as HTMLElement).dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, view: win }));
      });
      return;
    }
    const blocking = Array.from(form.elements).filter((e) => e.tagName === 'INPUT' && BLOCKING.has(((e as HTMLInputElement).type || 'text').toLowerCase()));
    if (blocking.length === 1) await submit(form);
  }

  async function submit(el: Element): Promise<void> {
    const form = el.tagName.toLowerCase() === 'form' ? el : el.closest('form');
    if (!form) {
      host.error('octane-anything: submit target is not inside a <form>');
      return;
    }
    await act(() => {
      const SubmitEvent = (win as unknown as { SubmitEvent?: typeof Event }).SubmitEvent ?? win.Event;
      form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
    });
  }

  function compareRootOf(container: HTMLElement): Element {
    const mode = host.hostMode ?? (currentKeepHost ? 'keep' : 'children');
    if (currentHost && mode !== 'keep' && container.contains(currentHost)) {
      // An open shadow root is what the user sees inside a custom element.
      return (currentHost.shadowRoot as unknown as Element | null) ?? currentHost;
    }
    return container;
  }

  function interactive(root: Element): Element[] {
    return Array.from(root.querySelectorAll(INTERACTIVE));
  }

  async function runStep(step: Step, ctx: Ctx, container: HTMLElement): Promise<Partial<Observation>> {
    const extra: Partial<Observation> = {};
    const resolve = (t: Target | undefined): Element | null => {
      if (!t) return document.activeElement ?? document.body;
      let hits = findAll(compareRootOf(container), t);
      // Content the component put outside its container (portals, dialogs) is reachable too.
      if (!hits.length) hits = findAll(document.body, t).filter((e) => !container.contains(e));
      // Generated steps keep the element's identity when its label changes.
      if (!hits.length && t.fallback) {
        hits = findAll(compareRootOf(container), t.fallback);
        if (hits.length) return hits[0]!;
      }
      if (hits.length !== 1 && t.nth === undefined) extra.matches = hits.length;
      const el = hits[t.nth ?? 0] ?? null;
      if (!el) {
        extra.missingTarget = describeTarget(t);
        extra.candidates = interactive(document.body).slice(0, 20).map((e) => describeTarget(bestTarget(e, compareRootOf(container))));
      }
      return el;
    };
    switch (step.do) {
      case 'click': {
        const el = resolve(step.target);
        if (el) await click(el, 1, hasMods(step) ? step : undefined);
        break;
      }
      case 'tab':
        await tab(step.shift === true);
        break;
      case 'paste': {
        const el = resolve(step.target);
        if (el) await paste(el, step.text);
        break;
      }
      case 'upload': {
        const el = resolve(step.target);
        if (el) await upload(el, step.files);
        break;
      }
      case 'unhover': {
        const el = resolve(step.target);
        if (el) await act(() => {
          const rel = { relatedTarget: document.body };
          mouse(el, 'pointerout', rel); mouse(el, 'pointerleave', rel); mouse(el, 'mouseout', rel); mouse(el, 'mouseleave', rel);
        });
        break;
      }
      case 'waitFor': {
        const limit = Math.max(0, Math.min(step.timeoutMs ?? 1000, 10_000));
        const present = (): boolean => {
          if (step.target) return findAll(compareRootOf(container), step.target).length > 0 || findAll(document.body, step.target).some((e) => !container.contains(e));
          const want = (step.text ?? '').replace(/\s+/g, ' ').trim();
          return (document.body.textContent ?? '').replace(/\s+/g, ' ').includes(want);
        };
        const want = !step.gone;
        // Polling counts slices, not wall time: the result is only pass or timeout.
        let waited = 0;
        while (present() !== want) {
          if (waited >= limit) {
            extra.waitTimedOut = stepLabel(step);
            break;
          }
          const slice = Math.min(POLL_MS, limit - waited) || POLL_MS;
          await act(() => host.sleep(slice));
          waited += slice;
        }
        break;
      }
      case 'dblclick': {
        const el = resolve(step.target);
        if (el) {
          const mods = hasMods(step) ? step : undefined;
          await click(el, 1, mods);
          // The second click lands where the first did: if the first click replaced the
          // element, a browser hits the replacement, so the target is resolved again.
          const again = el.isConnected ? el : (resolve(step.target) ?? el);
          delete extra.missingTarget;
          delete extra.candidates;
          await click(again, 2, mods);
          if (again.isConnected && !isDisabled(again)) await act(() => mouse(again, 'dblclick', { detail: 2, ...modInit(mods) }));
        }
        break;
      }
      case 'focus': {
        const el = resolve(step.target);
        if (el) await focusOn(el);
        break;
      }
      case 'blur': {
        const el = resolve(step.target);
        if (el && document.activeElement === el) await commitAndBlurActive();
        break;
      }
      case 'hover': {
        const el = resolve(step.target);
        if (el) await act(() => {
          mouse(el, 'pointerover'); mouse(el, 'pointerenter'); mouse(el, 'mouseover'); mouse(el, 'mouseenter'); mouse(el, 'mousemove');
        });
        break;
      }
      case 'type': {
        const el = resolve(step.target);
        if (el) await typeInto(el, step.text);
        break;
      }
      case 'clear': {
        const el = resolve(step.target);
        if (el) await clearField(el);
        break;
      }
      case 'check':
      case 'uncheck': {
        const el = resolve(step.target) as HTMLInputElement | null;
        if (el && !!el.checked !== (step.do === 'check')) await click(el);
        break;
      }
      case 'select': {
        const el = resolve(step.target);
        if (el && !(await selectOption(el, step.option))) extra.missingTarget = `option ${JSON.stringify(step.option)}`;
        break;
      }
      case 'submit': {
        const el = resolve(step.target);
        if (el) await submit(el);
        break;
      }
      case 'keydown':
      case 'keyup': {
        const el = resolve(step.target);
        // A browser cannot focus a disabled control, so a key never reaches it (Radix's roving focus
        // handles keys on a disabled tab; the port need not copy that unreachable path).
        if (el && !isDisabled(el)) {
          if (step.target) await focusOn(el);
          let go = true;
          const mods = hasMods(step) ? step : undefined;
          await act(() => { go = key(el, step.do, step.key, mods); });
          await activation(el, step.do, step.key, go, mods);
        }
        break;
      }
      case 'rerender':
        await act(async () => {
          await ctx.handle?.rerender?.(ctx.makeProps(step.props));
        });
        break;
      case 'wait':
        await act(() => host.sleep(Math.max(0, Math.min(step.ms, 10_000))));
        break;
      case 'advance':
        if (host.advance) await host.advance(Math.max(0, Math.min(step.ms, 600_000)));
        else host.error('octane-anything: advance needs "clock": "fake" in unit.json');
        break;
      case 'unmount':
        await act(async () => {
          await ctx.handle?.unmount?.();
        });
        ctx.handle = null;
        break;
      default:
        host.error(`octane-anything: unknown step ${JSON.stringify(step)}`);
    }
    return extra;
  }

  function hiddenHelper(el: Element): boolean {
    for (let cur: Element | null = el; cur && cur !== document.body; cur = cur.parentElement) {
      if (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true' || cur.hasAttribute('inert')) return true;
      if ((cur as HTMLInputElement).type === 'hidden' && cur.tagName === 'INPUT') return true;
      const st = (cur as HTMLElement).style;
      if (st && (st.display === 'none' || st.visibility === 'hidden')) return true;
      if (cur.getAttribute('tabindex') === '-1' && cur === el && !/^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(cur.tagName)) return true;
    }
    return false;
  }

  /** Styling in <head> is not compared: <style> and stylesheet links, from any framework. */
  function isStyling(n: Node): boolean {
    if (n.nodeType !== 1) return true;
    const el = n as Element;
    const tag = el.tagName.toLowerCase();
    return tag === 'style' || (tag === 'link' && /stylesheet/i.test(el.getAttribute('rel') ?? ''));
  }
  function nodesAsParent(nodes: Node[]): Parameters<typeof normalizeChildren>[0] {
    return { nodeType: 1, nodeValue: null, childNodes: nodes as unknown as ArrayLike<never> };
  }

  function observe(at: Observation['at'], container: HTMLElement, label?: string): Observation {
    const root = compareRootOf(container);
    // Framework-generated ids (useId) are numbered by first appearance, document order.
    scanIds([document.documentElement]);
    // Focus fixup, done deterministically: a browser drops focus from an element
    // that became disabled at its next rendering update; jsdom does it on a timer.
    const was = document.activeElement as HTMLButtonElement | null;
    if (was && was !== document.body && was.disabled) was.blur();
    const active = document.activeElement;
    let focus: string | null = null;
    // In "keep" mode paths start at the single root element, named "(root)" on both sides.
    let mapPath = (p: string) => p;
    if (host.hostMode === 'keep') {
      const kids = Array.from(root.children);
      if (kids.length === 1) {
        const seg = pathOf(kids[0]!, root);
        mapPath = (p) => (p === seg ? '(root)' : p.startsWith(seg + ' > ') ? '(root)' + p.slice(seg.length) : p);
      }
    }
    if (active && active !== document.body) {
      if (root.contains(active)) focus = mapPath(pathOf(active, root));
      else if (!container.contains(active) && document.body.contains(active)) focus = '(outside) ' + pathOf(active, document.body);
      else focus = '(outside component)';
    }
    // Everything added to the document outside the container: body children and
    // nodes appended to <html> itself (next to head and body).
    const outsideNodes = [
      ...Array.from(document.body.childNodes).filter((n) => n !== container),
      ...Array.from(document.documentElement.childNodes).filter((n) => n !== document.head && n !== document.body && n.nodeType === 1),
    ];
    const outside = normalizeChildren(nodesAsParent(outsideNodes));
    const headNodes = Array.from(document.head.childNodes).filter((n) => !headBaseline.has(n) && !isStyling(n));
    const head = headNodes.map((n) => normalizeElement(n as unknown as Parameters<typeof normalizeElement>[0]));
    const outsideControls = outsideNodes
      .filter((n): n is Element => n.nodeType === 1)
      .flatMap((el) => controlStates(el).map((c) => ({ ...c, path: '(outside) ' + c.path })));
    const drained = host.drain();
    const mode = host.hostMode ?? (currentKeepHost ? 'keep' : 'children');
    let dom = normalizeChildren(root as unknown as Parameters<typeof normalizeChildren>[0]);
    // "host": "keep": the original's host element and the port's single root element are
    // the same thing under different tag names; compare them with the tag mapped.
    if (host.hostMode === 'keep') {
      const els = dom.filter((n) => typeof n !== 'string');
      if (els.length === 1 && dom.every((n) => typeof n !== 'string' || n.trim() === '')) dom = [{ ...(els[0] as DomElement), tag: '(root)' }];
    }
    const o: Observation = {
      at,
      dom,
      controls: [...controlStates(root).map((c) => ({ ...c, path: mapPath(c.path) })), ...outsideControls],
      focus,
      spies: spyLog.map((c) => ({ name: c.name, args: c.args })),
      console: drained.console,
      errors: drained.errors,
    };
    // Children mode: what the original sets on its host element (attributes, classes,
    // set declaratively or imperatively) is still behavior. The port has no host, so any
    // such attribute is a difference ("host" channel).
    if (currentHost && mode !== 'keep' && container.contains(currentHost)) {
      const attrs = normalizeElement(currentHost as unknown as Parameters<typeof normalizeElement>[0]).attrs;
      if (Object.keys(attrs).length) o.host = attrs;
    }
    if (outside.length) o.outside = outside;
    if (head.length) o.head = head;
    if (label) o.step = label;
    if (document.title !== initialTitle) o.title = document.title;
    if (lastPrevented !== undefined) {
      (o as Observation & { submitPrevented?: boolean }).submitPrevented = lastPrevented;
      lastPrevented = undefined;
    }
    spyLog = [];
    return o;
  }

  function mapProps(p: Record<string, unknown>): Record<string, unknown> {
    if (host.side !== 'port') return p;
    const out: Record<string, unknown> = {};
    const put = (k: string, v: unknown) => {
      out[host.propMap?.[k] ?? k] = v;
    };
    for (const [k, v] of Object.entries(p)) {
      // Legacy event objects ({"$events": {"ping": spy}}, Svelte 4 style) become on<Event> props for the port.
      if (k === '$events' && v && typeof v === 'object') {
        for (const [ev, fn] of Object.entries(v as Record<string, unknown>)) put('on' + ev[0]!.toUpperCase() + ev.slice(1), fn);
        continue;
      }
      put(k, v);
    }
    return out;
  }

  /** Starter/fuzz targets of the component. */
  function collect(container: HTMLElement, probe: Map<string, Probe['elements'][number]>): void {
    const root = compareRootOf(container);
    // Elements of the component (inside its container, or visible content it put
    // outside), never hidden helper nodes (a library's measuring textarea,
    // aria-hidden or display:none subtrees).
    for (const el of interactive(document.body)) {
      if (!container.contains(el) && !Array.from(document.body.children).some((c) => c !== container && c.contains(el))) continue;
      if (hiddenHelper(el)) continue;
      const target = bestTarget(el, container.contains(el) ? root : document.body);
      const tag = el.tagName.toLowerCase();
      const type = ((el as HTMLInputElement).type ?? '').toLowerCase();
      let kind: Probe['elements'][number]['kind'] = 'other';
      if (tag === 'form') kind = 'form';
      else if (tag === 'select') kind = 'select';
      else if (isTextField(el)) kind = 'text';
      else if (tag === 'input' && type === 'checkbox') kind = 'checkbox';
      else if (tag === 'input' && type === 'radio') kind = 'radio';
      else if (tag === 'input' && type === 'file') kind = 'file';
      else if (tag === 'button' || tag === 'a' || tag === 'summary' || el.getAttribute('role')) kind = 'button';
      const entry: Probe['elements'][number] = { target, kind };
      if (kind === 'select') entry.options = Array.from((el as HTMLSelectElement).options).map((o) => o.value);
      if (container.contains(el) && !('css' in target)) {
        entry.css = cssPath(el, root);
        // "host": "keep": the original's host element and the port's root element differ in tag, so the path must not name it.
        if (host.hostMode === 'keep') entry.css = entry.css.replace(/^:scope > [^>]+/, ':scope > *');
      }
      probe.set(JSON.stringify(target), entry);
    }
  }

  /** Reset page state before a scenario; returns the fresh container. */
  function begin(): { container: HTMLElement; ctx: Ctx } {
    document.body.innerHTML = '';
    for (const n of Array.from(document.documentElement.childNodes)) if (n !== document.head && n !== document.body) n.parentNode?.removeChild(n);
    document.title = initialTitle;
    headBaseline = new Set(Array.from(document.head.childNodes));
    spyLog = [];
    currentHost = null;
    const record = (name: string, args: unknown[]) => spyLog.push({ name, args: args.map((a) => serializeValue(a)) });
    const container = document.createElement('div');
    container.setAttribute('id', 'octane-anything-root');
    document.body.appendChild(container);
    const ctx: Ctx = { handle: null, makeProps: (p) => mapProps(hydrateProps(p, record)) };
    return { container, ctx };
  }

  async function mount(runtime: Runtime, component: unknown, ctx: Ctx, container: HTMLElement, props: Record<string, unknown>): Promise<void> {
    // A throw from mount is fatal for the scenario (an adapter's self-check message must
    // reach the user, not sit in the errors channel behind missing targets).
    let failed: unknown = null;
    await act(async () => {
      try {
        ctx.handle = (await runtime.mount(container, ctx.makeProps(props), component)) ?? null;
      } catch (e) {
        failed = e;
        return;
      }
      currentHost = ctx.handle?.host ?? null;
      currentKeepHost = ctx.handle?.keepHost === true;
    });
    if (failed) {
      const m = failed && typeof failed === 'object' && 'message' in failed ? `${(failed as Error).name || 'Error'}: ${(failed as Error).message}` : String(failed);
      throw new Error(`${MOUNT_FAILED} ${m}`);
    }
  }

  /** Tear down the page after a scenario (body and head additions). */
  function end(): void {
    document.body.innerHTML = '';
    for (const n of Array.from(document.documentElement.childNodes)) if (n !== document.head && n !== document.body) n.parentNode?.removeChild(n);
    for (const n of Array.from(document.head.childNodes)) if (!headBaseline.has(n)) n.parentNode?.removeChild(n);
  }

  /** Path of a node, for serialized values (spy arguments that are elements). */
  function describe(n: unknown): string {
    const el = n as Element;
    if (!el || el.nodeType !== 1) return '#' + String((n as Node)?.nodeName ?? 'node').toLowerCase();
    const c = document.getElementById('octane-anything-root');
    const root = c ? compareRootOf(c) : document.body;
    if (root.contains(el)) return pathOf(el, root);
    return document.body.contains(el) ? '(outside) ' + pathOf(el, document.body) : el.tagName.toLowerCase();
  }

  return { runStep, observe, mapProps, collect, begin, mount, end, describe, compareRootOf };
}
