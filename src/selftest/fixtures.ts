// Selftest fixtures: one small original per source adapter, a correct Octane
// port, and deliberately wrong ports that diff and gate must refuse.
import type { SourceKind } from '../types.js';
import { CHANNELS_FIXTURE } from './channels.js';
import type { Channel } from '../diff.js';

export interface Fixture {
  source: SourceKind;
  /** Files of the original, relative to the scratch repo. */
  files: Record<string, string>;
  original: { file: string; export: string };
  port: { file: string; export: string };
  scenarios: object[];
  unitExtra?: Record<string, unknown>;
  correct: string;
  /** gateOnly: the recorded scenarios cannot see it; only the held-out check can. */
  wrong: { name: string; source: string; gateOnly?: boolean }[];
  /** Shown instead of the source name. */
  label?: string;
  /** Run the channel mutation check on this fixture's wrong ports. */
  mutation?: boolean;
  /** With `mutation`: only these channels are checked on this fixture (default: every channel the generic fixtures cover). */
  channels?: Channel[];
  /**
   * Planted ports that only make sense under another unit.json (for example an Angular original in
   * "children" host mode, where the port has no host element). Each is recorded and judged under
   * its own unit.json (`unitExtra` replaces the fixture's), after the ordinary variants.
   */
  alt?: { name: string; source: string; unitExtra: Record<string, unknown> }[];
  /** Held-out budget of this fixture's gates when the quick one is too small to reach its planted port (the planted case needs a particular numeric value). */
  budget?: { fresh: number; perturbed: number };
  /** Packages that must be resolvable for this round to run. */
  needs: string[];
}

const SCENARIOS = [
  { name: 'mount', props: { title: 'Tasks', onAdd: { $spy: 'onAdd' } } },
  {
    name: 'add-two-and-bump',
    props: { title: 'Groceries', onAdd: { $spy: 'onAdd' } },
    steps: [
      { do: 'type', target: { label: 'New task' }, text: 'milk' },
      { do: 'click', target: { role: 'button', name: 'Add' } },
      { do: 'type', target: { label: 'New task' }, text: 'eggs' },
      { do: 'click', target: { role: 'button', name: 'Add' } },
      { do: 'click', target: { role: 'button', name: 'Bump 0' } },
    ],
  },
  {
    name: 'hide-and-show',
    props: { title: 'Tasks', onAdd: { $spy: 'onAdd' } },
    steps: [
      { do: 'click', target: { role: 'button', name: 'Hide' } },
      { do: 'click', target: { role: 'button', name: 'Show' } },
    ],
  },
];

/** The Octane port of the Panel component; `patch` plants one mistake. */
function panelPort(patch: (s: string) => string = (s) => s): string {
  return patch(`import { useState } from 'octane';

export function Panel({ title = 'Tasks', onAdd }: { title?: string; onAdd?: (text: string) => void }) @{
  const [text, setText] = useState('');
  const [items, setItems] = useState<string[]>([]);
  const [open, setOpen] = useState(true);
  const [n, setN] = useState(0);

  function add() {
    if (!text) return;
    setItems((prev) => [...prev, text]);
    onAdd?.(text);
    setText('');
  }

  <div class="panel">
    <h2>{title}</h2>
    <button onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>
    @if (open) {
      <ul>
        @for (const item of items; key item) {
          <li>{item}</li>
        }
      </ul>
    } @else {
      <p>Hidden</p>
    }
    <input aria-label="New task" value={text} onInput={(e) => setText(e.currentTarget.value)} />
    <button onClick={add}>Add</button>
    <button onClick={() => { setN((c) => c + 1); setN((c) => c + 1); }}>{'Bump ' + n}</button>
  </div>
}
`);
}

const WRONG_PORTS = [
  { name: 'wrong text', source: panelPort((s) => s.replace("{'Bump ' + n}", "{'Bumps ' + n}")) },
  { name: 'dropped handler', source: panelPort((s) => s.replace('    onAdd?.(text);\n', '')) },
  {
    name: 'stale closure',
    source: panelPort((s) => s.replace('setN((c) => c + 1); setN((c) => c + 1);', 'setN(n + 1); setN(n + 1);')),
  },
  {
    name: 'missing conditional branch',
    source: panelPort((s) => s.replace(' @else {\n      <p>Hidden</p>\n    }', '')),
  },
  {
    name: 'uncontrolled input',
    source: panelPort((s) => s.replace('value={text} onInput', 'defaultValue={text} onInput')),
  },
];

const REACT_PANEL = `import { useState } from 'react';

export function Panel({ title = 'Tasks', onAdd }: { title?: string; onAdd?: (text: string) => void }) {
  const [text, setText] = useState('');
  const [items, setItems] = useState<string[]>([]);
  const [open, setOpen] = useState(true);
  const [n, setN] = useState(0);

  function add() {
    if (!text) return;
    setItems((prev) => [...prev, text]);
    onAdd?.(text);
    setText('');
  }

  return (
    <div className="panel">
      <h2>{title}</h2>
      <button onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>
      {open ? (
        <ul>
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : (
        <p>Hidden</p>
      )}
      <input aria-label="New task" value={text} onChange={(e) => setText(e.target.value)} />
      <button onClick={add}>Add</button>
      <button onClick={() => { setN((c) => c + 1); setN((c) => c + 1); }}>{'Bump ' + n}</button>
    </div>
  );
}
`;

const VUE_PANEL = `<script setup lang="ts">
import { ref } from 'vue';
const props = withDefaults(defineProps<{ title?: string }>(), { title: 'Tasks' });
const emit = defineEmits<{ add: [text: string] }>();
const text = ref('');
const items = ref<string[]>([]);
const open = ref(true);
const n = ref(0);
function add() {
  if (!text.value) return;
  items.value = [...items.value, text.value];
  emit('add', text.value);
  text.value = '';
}
function bump() {
  n.value++;
  n.value++;
}
</script>

<template>
  <div class="panel">
    <h2>{{ props.title }}</h2>
    <button @click="open = !open">{{ open ? 'Hide' : 'Show' }}</button>
    <ul v-if="open"><li v-for="item in items" :key="item">{{ item }}</li></ul>
    <p v-else>Hidden</p>
    <input aria-label="New task" v-model="text" />
    <button @click="add">Add</button>
    <button @click="bump">{{ 'Bump ' + n }}</button>
  </div>
</template>
`;

const VANILLA_PANEL = `export function createPanel(container, props) {
  let current = props;
  let text = '';
  let items = [];
  let open = true;
  let n = 0;
  const root = document.createElement('div');
  root.className = 'panel';
  const h2 = document.createElement('h2');
  const toggle = document.createElement('button');
  const slot = document.createElement('div');
  const input = document.createElement('input');
  input.setAttribute('aria-label', 'New task');
  const addBtn = document.createElement('button');
  addBtn.textContent = 'Add';
  const bumpBtn = document.createElement('button');
  root.append(h2, toggle, slot, input, addBtn, bumpBtn);
  container.appendChild(root);
  // The list or the placeholder sits where the slot is.
  let shown = slot;
  function render() {
    h2.textContent = current.title ?? 'Tasks';
    toggle.textContent = open ? 'Hide' : 'Show';
    let next;
    if (open) {
      next = document.createElement('ul');
      for (const item of items) {
        const li = document.createElement('li');
        li.textContent = item;
        next.appendChild(li);
      }
    } else {
      next = document.createElement('p');
      next.textContent = 'Hidden';
    }
    shown.replaceWith(next);
    shown = next;
    input.value = text;
    bumpBtn.textContent = 'Bump ' + n;
  }
  toggle.addEventListener('click', () => { open = !open; render(); });
  input.addEventListener('input', () => { text = input.value; });
  addBtn.addEventListener('click', () => {
    if (!text) return;
    items = [...items, text];
    current.onAdd?.(text);
    text = '';
    render();
  });
  bumpBtn.addEventListener('click', () => { n += 2; render(); });
  render();
  return { update(next) { current = next; render(); }, destroy() { root.remove(); } };
}
`;

const SVELTE_PANEL = `<script lang="ts">
  let { title = 'Tasks', onAdd }: { title?: string; onAdd?: (text: string) => void } = $props();
  let text = $state('');
  let items = $state<string[]>([]);
  let open = $state(true);
  let n = $state(0);
  function add() {
    if (!text) return;
    items = [...items, text];
    onAdd?.(text);
    text = '';
  }
  function bump() {
    n++;
    n++;
  }
</script>

<div class="panel">
  <h2>{title}</h2>
  <button onclick={() => (open = !open)}>{open ? 'Hide' : 'Show'}</button>
  {#if open}
    <ul>
      {#each items as item (item)}
        <li>{item}</li>
      {/each}
    </ul>
  {:else}
    <p>Hidden</p>
  {/if}
  <input aria-label="New task" bind:value={text} />
  <button onclick={add}>Add</button>
  <button onclick={bump}>{'Bump ' + n}</button>
</div>

<style>
  .panel { padding: 1rem; }
</style>
`;

const SOLID_PANEL = `import { createSignal, For, Show } from 'solid-js';

export function Panel(props: { title?: string; onAdd?: (text: string) => void }) {
  const [text, setText] = createSignal('');
  const [items, setItems] = createSignal<string[]>([]);
  const [open, setOpen] = createSignal(true);
  const [n, setN] = createSignal(0);
  function add() {
    if (!text()) return;
    setItems([...items(), text()]);
    props.onAdd?.(text());
    setText('');
  }
  return (
    <div class="panel">
      <h2>{props.title ?? 'Tasks'}</h2>
      <button onClick={() => setOpen(!open())}>{open() ? 'Hide' : 'Show'}</button>
      <Show when={open()} fallback={<p>Hidden</p>}>
        <ul>
          <For each={items()}>{(item) => <li>{item}</li>}</For>
        </ul>
      </Show>
      <input aria-label="New task" value={text()} onInput={(e) => setText(e.currentTarget.value)} />
      <button onClick={add}>Add</button>
      <button onClick={() => { setN(n() + 1); setN(n() + 1); }}>{'Bump ' + n()}</button>
    </div>
  );
}
`;

const ANGULAR_PANEL = `import { Component, input, output, signal } from '@angular/core';

@Component({
  selector: 'app-panel',
  standalone: true,
  template: \`
    <div class="panel">
      <h2>{{ title() }}</h2>
      <button (click)="open.set(!open())">{{ open() ? 'Hide' : 'Show' }}</button>
      @if (open()) {
        <ul>
          @for (item of items(); track item) {
            <li>{{ item }}</li>
          }
        </ul>
      } @else {
        <p>Hidden</p>
      }
      <input aria-label="New task" [value]="text()" (input)="text.set($any($event.target).value)" />
      <button (click)="add()">Add</button>
      <button (click)="bump()">{{ 'Bump ' + n() }}</button>
    </div>
  \`,
})
export class Panel {
  title = input('Tasks');
  added = output<string>({ alias: 'add' });
  text = signal('');
  items = signal<string[]>([]);
  open = signal(true);
  n = signal(0);

  add() {
    const t = this.text();
    if (!t) return;
    this.items.update((xs) => [...xs, t]);
    this.added.emit(t);
    this.text.set('');
  }

  bump() {
    this.n.update((c) => c + 1);
    this.n.update((c) => c + 1);
  }
}
`;

export const FIXTURES: Fixture[] = [
  CHANNELS_FIXTURE,
  {
    source: 'react',
    files: { 'src/Panel.tsx': REACT_PANEL },
    original: { file: 'src/Panel.tsx', export: 'Panel' },
    port: { file: 'src/Panel.tsrx', export: 'Panel' },
    scenarios: SCENARIOS,
    correct: panelPort(),
    wrong: WRONG_PORTS,
    needs: ['react', 'react-dom', 'octane'],
  },
  {
    source: 'vue',
    files: { 'src/Panel.vue': VUE_PANEL },
    original: { file: 'src/Panel.vue', export: 'default' },
    port: { file: 'src/Panel.tsrx', export: 'Panel' },
    scenarios: SCENARIOS,
    correct: panelPort(),
    wrong: WRONG_PORTS,
    needs: ['vue', '@vue/compiler-sfc', 'octane'],
  },
  {
    source: 'vanilla',
    files: { 'src/panel.js': VANILLA_PANEL },
    original: { file: 'src/panel.js', export: 'createPanel' },
    port: { file: 'src/Panel.tsrx', export: 'Panel' },
    unitExtra: { shape: 'container' },
    scenarios: SCENARIOS,
    correct: panelPort(),
    wrong: WRONG_PORTS,
    needs: ['octane'],
  },
  {
    source: 'custom',
    files: {
      'src/panel.js': VANILLA_PANEL,
      'src/adapter.js': `export function mount(container, props, create) {
  let widget = create(container, props);
  return { rerender(next) { widget.update(next); }, unmount() { widget.destroy(); } };
}
`,
    },
    original: { file: 'src/panel.js', export: 'createPanel' },
    port: { file: 'src/Panel.tsrx', export: 'Panel' },
    unitExtra: { adapter: 'src/adapter.js' },
    scenarios: SCENARIOS,
    correct: panelPort(),
    wrong: WRONG_PORTS,
    needs: ['octane'],
  },
  {
    source: 'svelte',
    files: { 'src/Panel.svelte': SVELTE_PANEL },
    original: { file: 'src/Panel.svelte', export: 'default' },
    port: { file: 'src/Panel.tsrx', export: 'Panel' },
    scenarios: SCENARIOS,
    correct: panelPort(),
    wrong: WRONG_PORTS,
    needs: ['svelte', 'octane'],
  },
  {
    source: 'solid',
    files: { 'src/Panel.tsx': SOLID_PANEL },
    original: { file: 'src/Panel.tsx', export: 'Panel' },
    port: { file: 'src/Panel.tsrx', export: 'Panel' },
    scenarios: SCENARIOS,
    correct: panelPort(),
    wrong: WRONG_PORTS,
    needs: ['solid-js', 'babel-preset-solid', '@babel/core', 'octane'],
  },
  {
    source: 'angular',
    files: { 'src/panel.component.ts': ANGULAR_PANEL },
    original: { file: 'src/panel.component.ts', export: 'Panel' },
    port: { file: 'src/Panel.tsrx', export: 'Panel' },
    scenarios: SCENARIOS,
    correct: panelPort(),
    wrong: WRONG_PORTS,
    needs: ['@angular/core', '@angular/compiler', '@angular/compiler-cli', '@angular/platform-browser', 'octane'],
  },
];

export { panelPort, SCENARIOS as PANEL_SCENARIOS, WRONG_PORTS as PANEL_WRONG_PORTS };
