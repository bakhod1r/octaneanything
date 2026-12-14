// Selftest fixtures for the wave-B sources: Preact (core and compat), Svelte 4,
// Solid 2 (experimental). Same shape as fixtures.ts: the Panel original in each
// framework, the shared correct Octane port, and the five planted wrong ports.
//
// Not included by selftest/index.ts yet: the core owner adds
//   import { FIXTURES_V2 } from './fixtures-v2.js';  ... [...FIXTURES, ...FIXTURES_V2]
import type { SourceKind } from '../types.js';
import { panelPort, PANEL_SCENARIOS, PANEL_WRONG_PORTS, type Fixture } from './fixtures.js';

const PREACT_PANEL = `import { useState } from 'preact/hooks';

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
    <div class="panel">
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
      <input aria-label="New task" value={text} onInput={(e) => setText(e.currentTarget.value)} />
      <button onClick={add}>Add</button>
      <button onClick={() => { setN((c) => c + 1); setN((c) => c + 1); }}>{'Bump ' + n}</button>
    </div>
  );
}
`;

// A React-idiom file run on preact/compat: per-keystroke onChange, className.
const PREACT_COMPAT_PANEL = PREACT_PANEL.replace("from 'preact/hooks'", "from 'react'")
  .replace('<div class="panel">', '<div className="panel">')
  .replace('onInput={(e) => setText(e.currentTarget.value)}', 'onChange={(e) => setText(e.target.value)}');

const SVELTE4_PANEL = `<script>
  import { createEventDispatcher } from 'svelte';
  export let title = 'Tasks';
  const dispatch = createEventDispatcher();
  let text = '';
  let items = [];
  let open = true;
  let n = 0;
  function add() {
    if (!text) return;
    items = [...items, text];
    dispatch('add', text);
    text = '';
  }
  function bump() {
    n++;
    n++;
  }
</script>

<div class="panel">
  <h2>{title}</h2>
  <button on:click={() => (open = !open)}>{open ? 'Hide' : 'Show'}</button>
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
  <button on:click={add}>Add</button>
  <button on:click={bump}>{'Bump ' + n}</button>
</div>

<style>
  .panel { padding: 1rem; }
</style>
`;

const SOLID2_PANEL = `import { createSignal, For, Show } from 'solid-js';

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
          <For each={items()}>{(item) => <li>{item()}</li>}</For>
        </ul>
      </Show>
      <input aria-label="New task" value={text()} onInput={(e) => setText(e.currentTarget.value)} />
      <button onClick={add}>Add</button>
      <button onClick={() => { setN(n() + 1); setN(n() + 1); }}>{'Bump ' + n()}</button>
    </div>
  );
}
`;

// Solid 2 batches signal writes until the next flush: in
// `setN(n() + 1); setN(n() + 1);` the second read still sees the old value, so
// one Bump click adds 1 (Solid 1 and the other sources add 2). The correct port
// therefore reads state twice (setN(n + 1) twice); the eager updater form is wrong.
const solid2Stale = (s: string): string => s.replace('setN((c) => c + 1); setN((c) => c + 1);', 'setN(n + 1); setN(n + 1);');
const SOLID2_WRONG_PORTS = [
  { name: 'wrong text', source: panelPort((s) => solid2Stale(s).replace("{'Bump ' + n}", "{'Bumps ' + n}")) },
  { name: 'dropped handler', source: panelPort((s) => solid2Stale(s).replace('    onAdd?.(text);\n', '')) },
  { name: 'eager double write', source: panelPort() },
  { name: 'missing conditional branch', source: panelPort((s) => solid2Stale(s).replace(' @else {\n      <p>Hidden</p>\n    }', '')) },
  { name: 'uncontrolled input', source: panelPort((s) => solid2Stale(s).replace('value={text} onInput', 'defaultValue={text} onInput')) },
];

/** Panel scenarios with the dispatcher event (Svelte 4 `dispatch('add')`) in place of the onAdd prop. */
function withEvents(scenarios: object[]): object[] {
  return JSON.parse(
    JSON.stringify(scenarios).replace(/"onAdd":\{"\$spy":"onAdd"\}/g, '"$events":{"add":{"$spy":"onAdd"}}'),
  ) as object[];
}

export const FIXTURES_V2: Fixture[] = [
  {
    source: 'preact',
    files: { 'src/Panel.tsx': PREACT_PANEL },
    original: { file: 'src/Panel.tsx', export: 'Panel' },
    port: { file: 'src/Panel.tsrx', export: 'Panel' },
    scenarios: PANEL_SCENARIOS,
    correct: panelPort(),
    wrong: PANEL_WRONG_PORTS,
    needs: ['preact', 'octane'],
  },
  {
    source: 'preact',
    label: 'preact/compat',
    files: { 'src/Panel.tsx': PREACT_COMPAT_PANEL },
    original: { file: 'src/Panel.tsx', export: 'Panel' },
    port: { file: 'src/Panel.tsrx', export: 'Panel' },
    scenarios: PANEL_SCENARIOS,
    correct: panelPort(),
    wrong: PANEL_WRONG_PORTS,
    needs: ['preact', 'octane'],
  },
  {
    source: 'svelte4',
    files: { 'src/Panel.svelte': SVELTE4_PANEL },
    original: { file: 'src/Panel.svelte', export: 'default' },
    port: { file: 'src/Panel.tsrx', export: 'Panel' },
    scenarios: withEvents(PANEL_SCENARIOS),
    unitExtra: { interface: { events: { add: 'onAdd' }, confirmed: true } },
    correct: panelPort(),
    wrong: PANEL_WRONG_PORTS,
    // A user's project holds Svelte 4 as `svelte`; this repository as the alias `svelte4`.
    needs: ['svelte4', 'octane'],
  },
  {
    // Experimental. Needs a project with solid-js 2 and @solidjs/web (cannot share
    // node_modules with solid-js 1): selftest --project demo/solid2-counter --only solid2
    source: 'solid2',
    files: { 'src/Panel.tsx': SOLID2_PANEL },
    original: { file: 'src/Panel.tsx', export: 'Panel' },
    port: { file: 'src/Panel.tsrx', export: 'Panel' },
    scenarios: PANEL_SCENARIOS,
    correct: panelPort(solid2Stale),
    wrong: SOLID2_WRONG_PORTS,
    needs: ['@solidjs/web', 'babel-preset-solid', '@babel/core', 'octane'],
  },
];
