// user-event key descriptors ("ab{Enter}", "{Shift>}a{/Shift}", "[KeyA]") as scenario steps.
import type { Step, Target } from '../types.js';

export type KeyToken =
  | { char: string }
  | { key: string; mod: 'press' | 'down' | 'up' | 'repeat'; code: boolean };

/** Split a descriptor into characters and {key} / [code] tokens. "{{" and "[[" are literal. */
export function parseKeys(text: string): KeyToken[] {
  const out: KeyToken[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if ((c === '{' || c === '[') && text[i + 1] === c) {
      out.push({ char: c });
      i++;
      continue;
    }
    if (c === '{' || c === '[') {
      const close = c === '{' ? '}' : ']';
      const j = text.indexOf(close, i);
      if (j < 0) {
        out.push({ char: c });
        continue;
      }
      let body = text.slice(i + 1, j);
      i = j;
      let mod: 'press' | 'down' | 'up' | 'repeat' = 'press';
      if (body.startsWith('/')) {
        mod = 'up';
        body = body.slice(1);
      } else if (body.endsWith('>')) {
        mod = 'down';
        body = body.slice(0, -1);
      } else if (/>\d+\/?$/.test(body)) mod = 'repeat';
      out.push({ key: body, mod, code: c === '[' });
      continue;
    }
    out.push({ char: c });
  }
  return out;
}

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'CapsLock']);
/** Keys that edit the text or move the caret in user-event; the runner's keydown does neither. */
const EDITING_KEYS = new Set(['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'selectall']);

export type KeysResult = { ok: true; steps: Step[] } | { ok: false; reason: string };

/**
 * `text` typed or pressed on an element (`isText`: a text field). Plain characters into a
 * text field become one `type`; elsewhere they are keydown+keyup per character.
 */
export function keysToSteps(text: string, target: Target | undefined, isText: boolean): KeysResult {
  const steps: Step[] = [];
  let buf = '';
  const withTarget = <T extends object>(s: T): T => (target ? ({ ...s, target } as T) : s);
  const flush = () => {
    if (!buf) return;
    if (isText && target) steps.push({ do: 'type', target, text: buf });
    else for (const ch of buf) steps.push(withTarget({ do: 'keydown', key: ch }) as Step, withTarget({ do: 'keyup', key: ch }) as Step);
    buf = '';
  };
  for (const tk of parseKeys(text)) {
    if ('char' in tk) {
      buf += tk.char;
      continue;
    }
    flush();
    if (tk.code) return { ok: false, reason: `key by code [${tk.key}] (physical key codes have no step)` };
    if (tk.mod === 'repeat') return { ok: false, reason: `repeated key {${tk.key}} (no repeat step)` };
    if (MODIFIERS.has(tk.key) && tk.mod !== 'press') return { ok: false, reason: `modifier {${tk.key}${tk.mod === 'down' ? '>' : '/'}} held across keys (modifier state across steps is not supported)` };
    if (isText && EDITING_KEYS.has(tk.key)) return { ok: false, reason: `{${tk.key}} edits the field in user-event; the runner's keydown does not` };
    if (tk.key === 'Tab') {
      if (tk.mod !== 'press') return { ok: false, reason: '{Tab} held across keys' };
      steps.push({ do: 'tab' });
      continue;
    }
    const key = tk.key === 'Space' ? ' ' : tk.key;
    if (tk.mod !== 'up') steps.push(withTarget({ do: 'keydown', key }) as Step);
    if (tk.mod !== 'down') steps.push(withTarget({ do: 'keyup', key }) as Step);
  }
  flush();
  return { ok: true, steps };
}
