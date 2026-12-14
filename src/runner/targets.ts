// Resolve a Target to DOM elements, identically for every framework.
// Roles and accessible names are a deliberately small subset of ARIA: enough
// for forms, buttons, links, lists and headings. Both sides use the same code,
// so a gap here cannot create a difference, only a missing target.
import type { Target } from '../types.js';

const INPUT_ROLES: Record<string, string> = {
  button: 'button',
  submit: 'button',
  reset: 'button',
  image: 'button',
  checkbox: 'checkbox',
  radio: 'radio',
  range: 'slider',
  number: 'spinbutton',
  search: 'searchbox',
  email: 'textbox',
  tel: 'textbox',
  text: 'textbox',
  url: 'textbox',
};

/** Input types with no ARIA role (ARIA in HTML): target them by label. */
const NO_ROLE_INPUTS = new Set(['password', 'hidden', 'file', 'color', 'date', 'datetime-local', 'month', 'time', 'week']);

/** Roles whose accessible name may come from their content (ARIA "name from content"). */
const NAME_FROM_CONTENT = new Set([
  'button', 'link', 'heading', 'option', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'checkbox', 'radio',
  'switch', 'cell', 'columnheader', 'rowheader', 'row', 'tooltip', 'treeitem', 'gridcell', 'listitem',
]);

export function roleOf(el: Element): string | null {
  const explicit = el.getAttribute('role');
  if (explicit) return explicit.trim().split(/\s+/)[0] ?? null;
  const tag = el.tagName.toLowerCase();
  switch (tag) {
    case 'button':
      return 'button';
    case 'a':
      return el.hasAttribute('href') ? 'link' : null;
    case 'input': {
      const type = (el.getAttribute('type') ?? 'text').toLowerCase();
      if (NO_ROLE_INPUTS.has(type)) return null;
      return INPUT_ROLES[type] ?? 'textbox';
    }
    case 'textarea':
      return 'textbox';
    case 'select':
      return el.hasAttribute('multiple') || Number(el.getAttribute('size') ?? 0) > 1 ? 'listbox' : 'combobox';
    case 'option':
      return 'option';
    case 'ul':
    case 'ol':
      return 'list';
    case 'li':
      return 'listitem';
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6':
      return 'heading';
    case 'form':
      return 'form';
    case 'img':
      return el.getAttribute('alt') === '' ? 'presentation' : 'img';
    case 'nav':
      return 'navigation';
    case 'main':
      return 'main';
    case 'table':
      return 'table';
    case 'tr':
      return 'row';
    case 'td':
      return 'cell';
    case 'th':
      return 'columnheader';
    case 'dialog':
      return 'dialog';
    case 'summary':
      return 'button';
    default:
      return null;
  }
}

function text(el: Element | null | undefined): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export function labelTextOf(el: Element): string {
  const doc = el.ownerDocument;
  const parts: string[] = [];
  const id = el.getAttribute('id');
  if (id) {
    for (const l of Array.from(doc.querySelectorAll('label'))) {
      if (l.getAttribute('for') === id) parts.push(text(l));
    }
  }
  const wrapping = el.closest('label');
  if (wrapping) parts.push(text(wrapping));
  return parts.filter(Boolean).join(' ');
}

export function accessibleName(el: Element): string {
  const doc = el.ownerDocument;
  const labelledby = el.getAttribute('aria-labelledby');
  if (labelledby) {
    const t = labelledby
      .split(/\s+/)
      .map((id) => text(doc.getElementById(id)))
      .filter(Boolean)
      .join(' ');
    if (t) return t;
  }
  const aria = el.getAttribute('aria-label');
  if (aria && aria.trim()) return aria.trim();
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    const type = (el.getAttribute('type') ?? '').toLowerCase();
    if (tag === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) {
      return el.getAttribute('value') ?? (type === 'submit' ? 'Submit' : type === 'reset' ? 'Reset' : '');
    }
    const l = labelTextOf(el);
    if (l) return l;
    return el.getAttribute('placeholder') ?? el.getAttribute('title') ?? '';
  }
  if (tag === 'img') return el.getAttribute('alt') ?? '';
  // Only some roles take their name from their text (a form or a list does not).
  const role = roleOf(el);
  if (role === null || NAME_FROM_CONTENT.has(role)) {
    const t = text(el);
    if (t) return t;
  }
  return el.getAttribute('title') ?? '';
}

function nameMatches(actual: string, wanted: string): boolean {
  return actual.replace(/\s+/g, ' ').trim() === wanted.replace(/\s+/g, ' ').trim();
}

/** All elements below root matching the target, in document order. */
export function findAll(root: Element, t: Target): Element[] {
  const all = Array.from(root.querySelectorAll('*'));
  let found: Element[];
  if (t.testId !== undefined) found = all.filter((e) => e.getAttribute('data-testid') === t.testId);
  else if (t.role !== undefined)
    found = all.filter((e) => roleOf(e) === t.role && (t.name === undefined || nameMatches(accessibleName(e), t.name)));
  else if (t.label !== undefined)
    found = all.filter((e) => {
      const tag = e.tagName.toLowerCase();
      if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
        if (e.getAttribute('aria-label') === null && e.getAttribute('aria-labelledby') === null) return false;
      }
      return nameMatches(labelTextOf(e), t.label!) || nameMatches(accessibleName(e), t.label!);
    });
  else if (t.text !== undefined) {
    // The innermost elements whose own text equals the wanted text.
    found = all.filter((e) => nameMatches(text(e), t.text!) && !Array.from(e.children).some((c) => nameMatches(text(c), t.text!)));
  } else if (t.placeholder !== undefined) {
    found = all.filter((e) => e.hasAttribute('placeholder') && nameMatches(e.getAttribute('placeholder')!, t.placeholder!));
  } else if (t.title !== undefined) {
    found = all.filter((e) => e.hasAttribute('title') && nameMatches(e.getAttribute('title')!, t.title!));
  } else if (t.alt !== undefined) {
    found = all.filter((e) => /^(img|area|input)$/i.test(e.tagName) && e.hasAttribute('alt') && nameMatches(e.getAttribute('alt')!, t.alt!));
  } else if (t.value !== undefined) {
    found = all.filter((e) => {
      const v = displayValue(e);
      return v !== null && v === t.value;
    });
  } else if (t.css !== undefined) {
    try {
      found = Array.from(root.querySelectorAll(t.css));
    } catch {
      found = [];
    }
  } else found = [];
  return found;
}

/** What a field shows: text field value, or a select's selected option text. Null for non-fields. */
export function displayValue(e: Element): string | null {
  const tag = e.tagName.toLowerCase();
  if (tag === 'textarea') return (e as HTMLTextAreaElement).value;
  if (tag === 'select') {
    return Array.from((e as HTMLSelectElement).options).filter((o) => o.selected).map((o) => (o.textContent ?? '').replace(/\s+/g, ' ').trim()).join(', ');
  }
  if (tag === 'input') {
    const type = ((e as HTMLInputElement).type || 'text').toLowerCase();
    if (['checkbox', 'radio', 'file', 'hidden', 'image'].includes(type)) return null;
    return (e as HTMLInputElement).value;
  }
  return null;
}

export function describeTarget(t: Target): string {
  const bits: string[] = [];
  if (t.testId !== undefined) bits.push(`testId=${JSON.stringify(t.testId)}`);
  if (t.role !== undefined) bits.push(`role=${t.role}`);
  if (t.name !== undefined) bits.push(`name=${JSON.stringify(t.name)}`);
  if (t.label !== undefined) bits.push(`label=${JSON.stringify(t.label)}`);
  if (t.text !== undefined) bits.push(`text=${JSON.stringify(t.text)}`);
  if (t.placeholder !== undefined) bits.push(`placeholder=${JSON.stringify(t.placeholder)}`);
  if (t.title !== undefined) bits.push(`title=${JSON.stringify(t.title)}`);
  if (t.alt !== undefined) bits.push(`alt=${JSON.stringify(t.alt)}`);
  if (t.value !== undefined) bits.push(`value=${JSON.stringify(t.value)}`);
  if (t.css !== undefined) bits.push(`css=${JSON.stringify(t.css)}`);
  if (t.nth !== undefined) bits.push(`nth=${t.nth}`);
  return bits.join(' ');
}

/** A structural CSS selector for el relative to root (fallback locator). */
export function cssPath(el: Element, root: Element): string {
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== root) {
    const parent: Element | null = cur.parentElement;
    const tag = cur.tagName.toLowerCase();
    if (!parent) break;
    const same = Array.from(parent.children).filter((c) => c.tagName === cur!.tagName);
    parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(cur) + 1})` : tag);
    cur = parent;
  }
  return ':scope > ' + parts.join(' > ');
}

/** The most human, stable locator that uniquely resolves to el. */
export function bestTarget(el: Element, root: Element): Target {
  const candidates: Target[] = [];
  const testId = el.getAttribute('data-testid');
  if (testId) candidates.push({ testId });
  const role = roleOf(el);
  const name = accessibleName(el);
  if (role && name) candidates.push({ role, name });
  const label = labelTextOf(el);
  if (label) candidates.push({ label });
  const placeholder = el.getAttribute('placeholder');
  if (placeholder) candidates.push({ placeholder });
  for (const c of candidates) {
    const hits = findAll(root, c);
    if (hits.length === 1 && hits[0] === el) return c;
    const i = hits.indexOf(el);
    if (i > 0 || (i === 0 && hits.length > 1)) return { ...c, nth: i };
  }
  return { css: cssPath(el, root) };
}
