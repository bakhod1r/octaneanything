// The mapping table: one recorded testing-library call -> scenario steps, or a refusal.
// Keyed by what src/scenario.ts accepts today: a step the validator rejects is refused
// with "step not supported", so new step kinds light up here without edits.
//
//   call                           steps                                  fidelity
//   user.click/dblClick/hover      click/dblclick/hover                   exact
//   user.unhover                   unhover                                exact
//   user.clear                     clear                                  approx
//   user.type(el, "ab{Enter}")     click, type, keydown+keyup             exact (click skipped with skipClick)
//   user.keyboard / {Tab}          type|keydown+keyup / tab               exact / approx
//   user.paste                     paste (text field)                     approx
//   user.tab                       tab                                    approx (focus order)
//   user.selectOptions             select per value                       approx
//   user.upload                    upload {files: name,type,size}         approx (content is zeros)
//   user.tripleClick/pointer/copy/cut/deselectOptions                     refused
//   fireEvent.click/dblClick       click/dblclick (+modifiers)            approx (step adds pointer events, moves focus)
//   fireEvent.change|input         select | check/uncheck | clear+type | upload
//   fireEvent.keyDown/keyUp        keydown/keyup (+modifiers)             approx
//   fireEvent.submit/focus         submit / focus                         exact
//   fireEvent.blur                 blur, only when the element had focus  exact
//   fireEvent.mouseOver/Enter      hover                                  approx
//   fireEvent.mouseLeave/Out       unhover                                approx
//   any other fireEvent.*                                                 refused
//   VTU trigger / setValue         as the fireEvent / user rows above
//   rerender / setProps / unmount  rerender / unmount                     exact
//   fake-clock advance, real gap   wait                                   approx
import { validateStep } from '../scenario.js';
import type { Step, Target } from '../types.js';
import { keysToSteps } from './keys.js';
import type { Action, FireInit, Mapped } from './types.js';

const refuse = (reason: string): Mapped => ({ ok: false, reason });

export function mapAction(a: Action): Mapped {
  const m = mapRaw(a);
  if (!m.ok) return m;
  for (const s of m.steps) {
    try {
      validateStep(s, a.api);
    } catch (e) {
      return refuse(`${a.api}: step not supported (${(e as Error).message.replace(/^.*?: /, '')})`);
    }
  }
  return m;
}

function mods(init: FireInit | null | undefined): { shift?: boolean; ctrl?: boolean; alt?: boolean; meta?: boolean } {
  const o: { shift?: boolean; ctrl?: boolean; alt?: boolean; meta?: boolean } = {};
  if (init?.shiftKey) o.shift = true;
  if (init?.ctrlKey) o.ctrl = true;
  if (init?.altKey) o.alt = true;
  if (init?.metaKey) o.meta = true;
  return o;
}

function mapRaw(a: Action): Mapped {
  switch (a.kind) {
    case 'rerender':
      if (a.refused) return refuse(a.refused);
      return { ok: true, steps: [{ do: 'rerender', props: a.props ?? {} }], approx: [] };
    case 'unmount':
      return { ok: true, steps: [{ do: 'unmount' }], approx: [] };
    case 'wait':
      return {
        ok: true,
        steps: [{ do: 'wait', ms: a.ms ?? 0 }],
        approx: [a.fake ? `fake timers advanced; replayed as a real ${a.ms}ms wait${a.capped ? ' (capped at 10000)' : ''}` : `test waited ~${a.gap}ms; replayed as a ${a.ms}ms wait (real time, may vary between runs)`],
      };
    case 'fire':
      return mapFire(a);
    case 'user':
      return mapUser(a);
    case 'vtu-setValue':
      return mapSetValue(a);
  }
}

function needTarget(a: Action): Target | null {
  return a.target?.target ?? null;
}

function mapFire(a: Action): Mapped {
  const t = needTarget(a);
  if (!t || !a.el) return refuse(`${a.api}: no element`);
  const init = a.init ?? null;
  const tv = init?.target ?? {};
  const md = mods(init);
  const hasMods = Object.keys(md).length > 0;
  switch (a.name) {
    case 'click':
      if (init && ((init.button ?? 0) !== 0 || (init.detail ?? 0) > 1)) return refuse(`${a.api} with button/detail ${JSON.stringify({ button: init.button, detail: init.detail })}`);
      return { ok: true, steps: [{ do: 'click', target: t, ...md }], approx: [`${a.api}: one click event; the step also fires pointer/mouse events and moves focus`] };
    case 'dblClick':
      return { ok: true, steps: [{ do: 'dblclick', target: t, ...md }], approx: [`${a.api}: the step fires two full clicks before dblclick`] };
    case 'change':
    case 'input': {
      if (a.el.tag === 'select') {
        if ('value' in tv) return { ok: true, steps: [{ do: 'select', target: t, option: String(tv.value) }], approx: [`${a.api}: the step also fires input`] };
        return refuse(`${a.api} on a <select> without a value`);
      }
      if ('checked' in tv) return { ok: true, steps: [{ do: tv.checked ? 'check' : 'uncheck', target: t }], approx: [`${a.api}(checked): replayed as a click when the state differs`] };
      if ('files' in tv) {
        const files = (tv.files ?? []).map((f) => ({ name: f.name, ...(f.type ? { type: f.type } : {}), size: f.size }));
        return { ok: true, steps: [{ do: 'upload', target: t, files }], approx: [`${a.api}(files): replayed as upload; file contents are placeholders of the same size`] };
      }
      if ('value' in tv && a.el.text) {
        const v = String(tv.value);
        const steps: Step[] = [{ do: 'clear', target: t }];
        if (v) steps.push({ do: 'type', target: t, text: v });
        return { ok: true, steps, approx: [`${a.api} sets the whole value at once; replayed as clear + type (per-key events, change on blur)`] };
      }
      return refuse(`${a.api} on <${a.el.tag}> with ${JSON.stringify(init)}`);
    }
    case 'keyDown':
    case 'keyUp': {
      if (!init?.key) return refuse(`${a.api} without "key" (${JSON.stringify(init)})`);
      return { ok: true, steps: [{ do: a.name === 'keyDown' ? 'keydown' : 'keyup', target: t, key: init.key, ...md }], approx: [`${a.api}: the step focuses the target first${hasMods ? ' and holds the modifiers for this key only' : ''}`] };
    }
    case 'submit':
      return { ok: true, steps: [{ do: 'submit', target: t }], approx: [] };
    case 'focus':
    case 'focusIn':
      return { ok: true, steps: [{ do: 'focus', target: t }], approx: [] };
    case 'blur':
    case 'focusOut':
      if (!a.el.focused) return refuse(`${a.api} on an element that is not focused (the runner's blur only acts on the focused element)`);
      return { ok: true, steps: [{ do: 'blur', target: t }], approx: [] };
    case 'mouseOver':
    case 'mouseEnter':
    case 'pointerOver':
    case 'pointerEnter':
      return { ok: true, steps: [{ do: 'hover', target: t }], approx: [`${a.api}: the step fires the whole hover sequence`] };
    case 'mouseLeave':
    case 'mouseOut':
    case 'pointerLeave':
    case 'pointerOut':
      return { ok: true, steps: [{ do: 'unhover', target: t }], approx: [`${a.api}: the step fires the whole unhover sequence`] };
    default:
      return refuse(`${a.api} (no matching step)`);
  }
}

function mapUser(a: Action): Mapped {
  const t = needTarget(a);
  const method = a.name ?? '';
  const arg0 = a.args?.[0];
  switch (method) {
    case 'tab': {
      const shift = (arg0 as { shift?: boolean } | undefined)?.shift === true;
      return { ok: true, steps: [{ do: 'tab', ...(shift ? { shift: true } : {}) }], approx: ['user.tab: replayed as the tab step (focus order in jsdom)'] };
    }
    case 'tripleClick': return refuse('user.tripleClick (no triple-click step)');
    case 'pointer': return refuse('user.pointer (no raw pointer step)');
    case 'copy': case 'cut': return refuse(`user.${method} (no clipboard step)`);
    case 'deselectOptions': return refuse('user.deselectOptions (no deselect step)');
    case 'setup': return refuse('user.setup');
    case 'keyboard': {
      if (typeof arg0 !== 'string') return refuse('user.keyboard with a non-string argument');
      const r = keysToSteps(arg0, t ?? undefined, !!a.el?.text);
      return r.ok ? { ok: true, steps: r.steps, approx: [] } : refuse(`user.keyboard: ${r.reason}`);
    }
    case 'paste': {
      if (typeof arg0 !== 'string') return refuse('user.paste of a non-string (DataTransfer)');
      if (!t || !a.el?.text) return refuse('user.paste outside a text field');
      return { ok: true, steps: [{ do: 'paste', target: t, text: arg0 }], approx: ['user.paste: replayed as the paste step'] };
    }
  }
  if (!t || !a.el) return refuse(`${a.api}: no element`);
  switch (method) {
    case 'click': return { ok: true, steps: [{ do: 'click', target: t }], approx: [] };
    case 'dblClick': return { ok: true, steps: [{ do: 'dblclick', target: t }], approx: [] };
    case 'hover': return { ok: true, steps: [{ do: 'hover', target: t }], approx: [] };
    case 'unhover': return { ok: true, steps: [{ do: 'unhover', target: t }], approx: [] };
    case 'clear': return { ok: true, steps: [{ do: 'clear', target: t }], approx: ['user.clear: user-event selects all and deletes; the step sets "" and fires input'] };
    case 'upload': {
      const files = (arg0 as { name: string; type: string; size: number }[] | undefined) ?? [];
      return { ok: true, steps: [{ do: 'upload', target: t, files: files.map((f) => ({ name: f.name, ...(f.type ? { type: f.type } : {}), size: f.size })) }], approx: ['user.upload: file contents are placeholders of the same size'] };
    }
    case 'type': {
      const text = String(arg0 ?? '');
      const opts = (a.args?.[1] ?? {}) as { skipClick?: boolean; initialSelection?: boolean };
      if (opts.initialSelection) return refuse('user.type with initialSelection (no caret step)');
      const ks = keysToSteps(text, t, a.el.text);
      if (!ks.ok) return refuse(`user.type: ${ks.reason}`);
      return { ok: true, steps: [...(opts.skipClick ? [] : [{ do: 'click', target: t } as Step]), ...ks.steps], approx: [] };
    }
    case 'selectOptions': {
      const vals = ((arg0 as unknown[]) ?? []).map((v) => (v === null || v === undefined ? '' : String(v)));
      if (vals.length > 1 && !a.el.multiple) return refuse('user.selectOptions with several values on a single select');
      return { ok: true, steps: vals.map((v) => ({ do: 'select', target: t, option: v }) as Step), approx: ['user.selectOptions: user-event also clicks; the step fires input+change'] };
    }
    default:
      return refuse(`user.${method} (no matching step)`);
  }
}

function mapSetValue(a: Action): Mapped {
  const t = needTarget(a);
  if (!t || !a.el) return refuse('setValue: no element');
  const v = a.value;
  if (a.el.tag === 'select') return { ok: true, steps: [{ do: 'select', target: t, option: String(v) }], approx: ['setValue on a select: replayed as select'] };
  if (a.el.type === 'checkbox') return { ok: true, steps: [{ do: v ? 'check' : 'uncheck', target: t }], approx: [] };
  if (a.el.type === 'radio') return { ok: true, steps: [{ do: 'check', target: t }], approx: [] };
  if (a.el.text) {
    const s = v === null || v === undefined ? '' : String(v);
    return { ok: true, steps: [{ do: 'clear', target: t }, ...(s ? [{ do: 'type', target: t, text: s } as Step] : [])], approx: ['setValue sets the value and fires input once; replayed as clear + type'] };
  }
  return refuse(`setValue on <${a.el.tag}>`);
}
