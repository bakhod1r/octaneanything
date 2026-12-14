// Load a real `vite build` output under jsdom and drive it: who renders, do
// interactions work, does the sibling React component work, does state survive.
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';

export interface AppRun {
  /** Source modules present in the bundle (from the unminified module comments). */
  bundleHas: (file: string) => boolean;
  items: () => string[];
  compatHosts: () => number;
  itemInCompat: () => boolean;
  listInCompat: () => boolean;
  click: (label: string) => Promise<void>;
  clickText: (text: string) => Promise<void>;
  type: (label: string, value: string) => Promise<void>;
  text: (sel: string) => string;
  label: (label: string) => HTMLElement | null;
  errors: string[];
}

export async function runApp(app: string, preScript?: string): Promise<AppRun> {
  const dist = path.join(app, 'dist');
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  const src = /src="([^"]+\.js)"/.exec(html)![1]!;
  const js = fs.readFileSync(path.join(dist, src), 'utf8');
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
  const w = dom.window;
  const errors: string[] = [];
  w.addEventListener('error', (e) => errors.push(e.message));
  w.console.error = (...a: unknown[]) => errors.push(a.map(String).join(' '));
  if (preScript) w.eval(preScript);
  w.eval(js.replace(/import\.meta\.url/g, '"http://localhost/x.js"'));
  const tick = () => new Promise((r) => setTimeout(r, 30));
  await tick();
  await tick();
  const doc = w.document;
  const byLabel = (l: string) => doc.querySelector(`[aria-label="${l}"]`) as HTMLElement | null;
  const click = async (el: Element) => {
    el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    await tick();
  };
  return {
    bundleHas: (f) => js.includes('src/' + f),
    items: () => [...doc.querySelectorAll('li')].map((l) => l.textContent ?? ''),
    compatHosts: () => doc.querySelectorAll('[data-octane-compat]').length,
    itemInCompat: () => !!doc.querySelector('li')?.closest('[data-octane-compat]'),
    listInCompat: () => !!doc.querySelector('.todo-list')?.closest('[data-octane-compat]'),
    click: async (l) => click(byLabel(l)!),
    clickText: async (t) => click([...doc.querySelectorAll('button')].find((b) => b.textContent === t)!),
    type: async (l, v) => {
      const el = byLabel(l) as HTMLInputElement;
      Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(el, v);
      el.dispatchEvent(new w.Event('input', { bubbles: true }));
      await tick();
    },
    text: (s) => doc.querySelector(s)?.textContent ?? '',
    label: byLabel,
    errors,
  };
}

/** The full interaction script; returns failed expectations (empty = all good). */
export async function exercise(r: AppRun): Promise<string[]> {
  const fails: string[] = [];
  const ok = (c: boolean, m: string) => {
    if (!c) fails.push(m);
  };
  ok(r.items().length === 2, `two items rendered, got ${r.items().join('|')}`);
  await r.click('star milk');
  ok(r.label('star milk')?.textContent === '*', 'star click (local state)');
  await r.type('new todo', 'bread');
  ok(r.label('star milk')?.textContent === '*', 'item state survives parent re-render');
  await r.clickText('add');
  ok(r.items().length === 3 && r.items()[2]!.includes('bread'), 'add works');
  ok(r.label('star milk')?.textContent === '*', 'item state survives list change');
  await r.click('toggle eggs');
  ok((r.label('toggle eggs') as HTMLInputElement | null)?.checked === true && r.text('.left') === '2 left', `toggle callback crosses the boundary (${r.text('.left')})`);
  await r.click('remove milk');
  ok(r.items().length === 2 && !r.label('star milk'), 'remove callback works');
  await r.clickText('count');
  ok(r.text('.counter output') === '1', 'sibling React Counter works');
  ok(r.errors.length === 0, 'no errors: ' + r.errors.join(' / ').slice(0, 300));
  return fails;
}
