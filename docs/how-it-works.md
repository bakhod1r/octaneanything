# How octane-anything works

## The loop

1. **bridge** creates a unit: `octane-port/<unit>/unit.json` names the original (`file#export`) and the port (`.tsrx` beside the original, so its relative imports keep working). It checks the export exists before writing anything, refuses a unit name that is not one plain directory name (`/`, `\`, `.`, `..` are rejected, in the CLI and the MCP tool) and an original or `--port` file whose real path is outside the project, reads the component's own props from its signature or type (Vue `defineProps`, Svelte `$props()`, Angular `input()`/`model()`/`@Input`), gives required props a sample value and callback props a spy, mounts the original once, says when that mount crashed or rendered nothing, and writes one starter scenario per interactive element. A React original is copied into the port file with its `react` imports pointed at `octane` (a `.tsx` component runs under Octane's compiler, which is why the stub's marker line, not compilation, is what keeps gate from passing it); any other source gets a typed stub whose export is named after the original export, or `Component` for a default export (change `port.export` in `unit.json` if you rename it). The stub's first line carries the marker `octane-anything:stub`; gate fails while it is there.
2. **record** runs every scenario against the original, twice, in a child process. It refuses a scenario whose two runs differ, and a step whose target the original does not have (listing what it could have matched). The recording's meta line stores sha256 hashes of `scenarios.jsonl`, of the original and of every local file the original's bundle contains, of the recorded results themselves, and the observer version.
3. **diff** runs the same scenarios against the port and compares each observation with the recording.
4. **gate** re-checks everything, adds held-out fuzz cases, compile diagnostics and the import checks, and appends the verdict (pass, fail or not-verified) and the hash of every file it depended on to `octane-port/audit.jsonl` and `status.json`. `map`, `next` and `report` treat a pass as current only while those hashes still match.

Besides the loop: `confidence` mutation-tests the port (below), `ssr` checks server rendering and hydration (below), `record --from-tests` generates scenarios from the project's own vitest/jest component tests (each generated scenario is checked against what the test saw, and rejected ones are written to a separate file), `enable`/`disable` switch a gated React unit on or off in a Vite app (`enable` parses `vite.config.*` with the TypeScript compiler and needs a real `octaneEnable()` call inside the `plugins` array of the default export; a comment or string does not count), `watch` re-runs `diff` (and with `--gate`, `gate`) on every change, and `bench` compares bundle size and jsdom timings (a faster/slower verdict needs at least 5 samples per side and a p10..p90 spread no wider than the median; otherwise `no verdict`). `report --html` also rewrites `REPORT.md`, so the two files carry the same verdict.

## Accepted divergences

`unit.json` may list `"acceptDivergences": [...]`; the valid names are in `DIVERGENCES` in `src/diff.ts` (today `textarea-initial-caret`, docs/decisions.md 12). Each name is a function over the whole scenario, not a path pattern: `diffScenarioDetailed` calls `divergenceFor` for each difference, and a match is recorded in `ScenarioDiff.divergences` (with the name) instead of being a failure. `textareaInitialCaret` needs the original's `[0,0]`, the port's `[n,n]` with `n` = the port value length, equal values, a `textarea` last path segment, and "untouched" evidence from the observations so far: no type/paste/clear/click/dblclick step (not aimed by `role=` at a non-textbox) that left the textarea focused, and no change of its value on either side except in a `rerender` step. `type ""` and `paste ""` do not count. The same list feeds `diff`, `fuzz`, `gate` (recorded scenarios and held-out), `confidence`, `report` and `report --html`. In `gate` the names are mixed into `combinedKnownSha` (only when the list is non-empty, so existing hashes do not change) and are applied only when `--accept-known-diffs` matches. When not opted in, a failing scenario is re-compared with every divergence on (`coveredBy`); if that matches, the output carries a hint naming the option.

## Unit files

| File | Contents |
| --- | --- |
| `unit.json` | `name`, `source`, `original`, `port`, optional `interface`, `ignore`, `acceptDivergences`, `host`, `shape`, `adapter`, `setup`, `timeoutMs`, `clock` (`"real"` default, or `"fake"`), `random` (`"real"` default, or `"seeded"`) |
| `scenarios.jsonl` | one scenario per line |
| `recording.jsonl` | a meta line (hashes, observer version, tool version), then one result per scenario |
| `known-diffs.jsonl` | reviewed differences: `{"scenario", "at", "path", "reason"}`; `path` is the exact location `diff` printed. A person adds entries; an agent may only propose them |
| `TASK.md` | what to do and which commands decide done |
| `status.json` | last diff and gate result (outcome, seed, checks, input hashes), for `map`, `next` and `report` |
| `report/REPORT.md` | written by `report` |
| `report/confidence.json`, `report/bench.json`, `report/ssr/` | written by `confidence`, `bench`, `ssr` |
| `scenarios.from-tests.jsonl`, `scenarios.from-tests.rejected.jsonl`, `from-tests.report.json` | written by `record --from-tests`; `--accept` appends the verified scenarios to `scenarios.jsonl` |
| `ssr-known-diffs.jsonl` | reviewed server-HTML differences for the SSR check, `{"scenario", "path", "reason"}` |
| `octane-port/enabled.json` (repo level) | written by `enable`/`disable`; read by the `octaneEnable()` Vite plugin |

## Scenarios

```json
{"name": "fill-and-submit", "props": {"onSubmit": {"$spy": "onSubmit"}}, "steps": [
  {"do": "type", "target": {"label": "Name"}, "text": "Ada"},
  {"do": "check", "target": {"label": "Send me the newsletter"}},
  {"do": "select", "target": {"label": "Plan"}, "option": "PRO"},
  {"do": "click", "target": {"role": "button", "name": "Create account"}}
]}
```

- **Props** are JSON. `{"$spy": "name"}` becomes a function that records its calls (name, serialized arguments, order); `"returns"` sets its return value. `{"$undefined": true}` is `undefined`. `children` may be a string or number: React and Octane receive it as `children`, Vue and Svelte as the default slot, Angular as projected content, Solid as a prop.
- **Targets** are resolved the same way on both sides, by exactly one of `role` (+ optional `name`), `label`, `text`, `testId` (`data-testid`), `placeholder`, `title`, `alt`, `value` (a field's displayed value; a select's selected option text) or `css`; `nth` picks among several matches. Roles and accessible names are a small ARIA subset (buttons, links, form controls, lists, headings, tables). A target that is not found is itself an observation.
- **Steps** are user-level, so the same script is fair to every framework:

| Step | What the runner does |
| --- | --- |
| `click` | pointerdown, mousedown, focus (if focusable; blurs the previous field first), pointerup, mouseup, click. Optional `shift`, `ctrl`, `alt`, `meta` (also on `dblclick`, `keydown`, `keyup`) |
| `dblclick` | two clicks, then `dblclick` |
| `type` | focus; per character: keydown, keypress, value set through the native prototype setter, `input`, keyup. `change` fires later, when the field loses focus with a changed value, as in a browser |
| `clear` | focus, value set to `""`, `input` |
| `focus` / `blur` | focus the element / blur it (firing `change` first if its value changed) |
| `keydown` / `keyup` | keyboard event on the target, or on the focused element, then the key's default activation when not prevented: Enter on keydown activates a button, link or summary; Space activates a button, checkbox, radio or summary on keyup (after an unprevented Space keydown on the same element); activation is a `click` with `detail` 0. Enter in a text input inside a form submits the form. Select arrow keys are not modelled |
| `tab` | Tab keydown on the focused element (or body); unless prevented, focus moves to the next element in sequential focus order (positive `tabindex` ascending, then `tabindex` 0 and natively focusable elements in document order; disabled, `hidden`, `inert`, `display:none`/`visibility:hidden` (inline or computed by jsdom), inside a closed `<details>` and `tabindex=-1` elements are skipped; a radio group is one stop). `"shift": true` goes backwards. Past either end focus leaves the page (blur). Tab keyup on the new element |
| `paste` | focus; a cancelable `paste` event whose `clipboardData.getData('text')` returns the text; unless prevented, `beforeinput`/`input` with `inputType: insertFromPaste`, line breaks dropped in single-line fields, `maxlength` respected |
| `upload` | `files: [{name, type?, text? or size?}]` on an `<input type=file>` (only the first without `multiple`): `files` and the `C:\\fakepath\\` value are set, then `input` and `change` |
| `unhover` | pointerout, pointerleave, mouseout, mouseleave |
| `waitFor` | polls (10 ms slices of the `wait` clock, `timeoutMs` default 1000, at most 10000) until `target` or `text` is present, or with `"gone": true` absent. Recorded only as met or timed out (`waitTimedOut`), never as a duration |
| `check` / `uncheck` | click when the checked state differs |
| `select` | pick an option by value or visible text, then `input` and `change` |
| `submit` | a cancelable `submit` event on the form; whether it was prevented is observed |
| `hover` | pointerover, pointerenter, mouseover, mouseenter, mousemove |
| `rerender` | new props, given to the mounted component (state is kept) |
| `wait` | written `{ "do": "wait", "ms": n }`; `ms` is required, 0 to 10000. Sleeps in real time, then settles. It never moves a fake clock: use `advance` for that |
| `advance` | written `{ "advance": ms }` (0 to 600000, no other key); needs `"clock": "fake"` in `unit.json`, otherwise a usage error (exit 2). See [Fake clock](#fake-clock) |
| `unmount` | unmount the component |

These are deliberately browser-like, not just event dispatch:

- `click` moves focus to a focusable element (blurring, and firing `change` on, the field that had it).
- `type` inserts only what a browser would: nothing into a read-only or disabled field, nothing past `maxlength`, only digits, sign, point and exponent into a number field; a checkbox or select gets key events but no text. (A number field's raw text is not modelled: jsdom exposes only the sanitized value.)
- `clear` on an already empty field fires no `input` event (nothing changed).
- `keydown Enter` in a field follows HTML implicit submission: never from a textarea, and not when the keydown was `preventDefault`ed; through the form's default (first) submit button, as a click on it, unless that button is disabled; with no submit button, only when the form has exactly one field that blocks implicit submission (text, search, url, tel, email, password, number, date and time types).
- Fields that sanitize their value (`number`, `date`, `time`, `month`, `week`, `datetime-local`, `color`, `range`) keep the text typed so far like a browser's edit buffer, so `-4` arrives as `""` then `-4` instead of losing the minus sign; each keystroke fires `beforeinput` and `input`.
- A disabled control gets nothing: no mouse events, no focus, no edits. An element the previous action removed cannot be clicked; a double click's second click is aimed again at whatever now matches the target, because a browser's second click lands on the replacement. Each user action is wrapped in the framework's `act` (React, Octane) and followed by its `settle` (flush), so every observation sees a settled DOM.

## Fake clock

`"clock": "fake"` in `unit.json` makes the runner control time on both sides, so a debounce, interval or timeout is tested by moving time, not by waiting. The clock is installed in the child process before the bundle loads (`src/runner/clock.ts`).

- Faked: `setTimeout`, `setInterval`, `requestAnimationFrame` and the matching `clear*`, called by the unit's own code **and by libraries in `node_modules`** (Radix roving focus does a `setTimeout(0)` and a `requestAnimationFrame` after a key press). The caller is the first stack frame outside the runner (`createTimerCallerChecker` in `src/runner/frames.ts`): a bundled unit file, or a file whose package (the last `node_modules/<pkg>` segment) is not the UI framework runtime. `Date.now()`, `new Date()` with no argument and `performance.now()` are faked for every caller. Time starts at 2026-01-01T00:00:00Z (`performance.now()` at 0) and moves only in `advance`.
- Not faked: timers called from `react`, `react-dom`, `react-is`, `scheduler`, `octane`, `vue`, `@vue/*`, `svelte`, `solid-js`, `@solidjs/*`, `@angular/*`, `zone.js`, `preact`, `rxjs`, `jsdom` (its `requestAnimationFrame` uses its own timers), the adapter and the runner, so each step's `settle` is unchanged; and `wait` / `waitFor`, which stay real time and never move the fake clock.
- **What settle drains.** After every step (mount included) and after the framework's own `settle`, the runner fires, with the clock not moving: (1) the timers due at the current fake time, in creation order, repeatedly, so a `setTimeout(0)` chain finishes; (2) the `requestAnimationFrame` callbacks queued at that moment, one generation (a frame requested from inside a frame callback waits for the next step or an `advance`), each given the current `performance.now()`; (3) the zero-delay timers those frame callbacks made. Each firing runs inside the framework's `act` and `settle`. Timers with a delay above 0 are never fired by settle, and neither is the `advance` step's own tail (only `advance` moves time). A zero-delay timer that re-arms itself without end stops the drain after 10000 firings and reports an error. This is why a library's `setTimeout(0)` after a `keydown` is seen in the same observation on both sides.
- `advance` runs each due timer in time order, each inside the framework's `act` followed by `settle` (as a browser task, with a flush between tasks), with the clock set to that timer's due time; intervals re-arm; a `requestAnimationFrame` fires at the next 16 ms boundary. Then the clock lands on the target time and a last flush runs. The observation is taken after the step. A timer that keeps re-arming with no delay stops the step after 10000 firings and reports an error.
- Timers (own or library) still pending after unmount are counted as `pendingTimers` and cleared; the framework's own are not counted.
- Fuzz on a fake-clock unit inserts `advance` steps (1, 50, 99 to 101, 250, 299 to 301, 500, 1000, 1001, 2500, 5000 ms) and re-draws recorded ones, so a delay that is off is crossed from both sides. A recorded `advance` also makes a scenario perturbable.
- Not yet supported in `ssr` and `bench`; see docs/STATUS.md.

## Random

`"random": "seeded"` in `unit.json` replaces `Math.random`, `crypto.randomUUID` and `crypto.getRandomValues` for the unit's own code and libraries (same caller rule as the fake clock; the UI framework's own calls stay real) with one mulberry32 stream per API, restarted at every scenario, on both sides. The original and the port then draw the same values **in the same order within one API**: a port that calls `Math.random()` more or fewer times, or in another order, than the original is a real difference and is reported. `record` and `diff` do not handle `random` for the `ssr` hydration child yet.

## Observations

After mount and after every step:

- **dom**: the children of the component's container as a tree, built by walking nodes (never from `innerHTML`). Rules, in order: comment nodes, `<style>` elements and stylesheet links are dropped (styling is not compared); whitespace runs in text collapse to one space (not inside `pre`/`textarea`); a whitespace-only text node is kept as `" "` only when both neighbours are inline content (text or an inline element such as `b`, `span`, `button`, `input`), because only then does it render, and dropped at the start or end of a parent or next to a block element; adjacent text is merged; attributes are sorted; `class` tokens are deduplicated and sorted; `style` declarations are parsed by the CSSOM of the same jsdom on both sides and listed as sorted longhand declarations (`margin: 0` equals the four `margin-*` longhands; `outline: none` differs from `outline: 1px solid`; a declaration the CSSOM drops, such as an unknown property, is kept as written). This is needed because jsdom reads a CSSOM-written `outline: none` (what React's `style.outline = 'none'` does) back as `outline: medium`, a shorthand whose longhands are all initial serializing as its first value, while a static `style="outline:none"` attribute keeps its text; `outline: medium` and `outline: none` both mean outline-style none, so they now compare equal; an empty `class`/`style` equals an absent one; `value`/`checked` attributes of inputs and `selected` of options are dropped (the live state is compared instead; button-like and hidden inputs keep `value`); a textarea's content is compared as its value.
- **outside**: what the component put into `document.body` outside its container (portals, dialogs, toasts), normalized the same way. Targets that are not inside the container are looked up there too.
- **head**: elements the component added to `<head>` (title, meta, link), except styling: `<style>` and `<link rel="stylesheet">` are not compared on either side, whichever framework injected them.
- **controls**: live `value`, `checked`, `indeterminate`, `selected`, `disabled`, `readOnly`, `required`, `multiple`, the text selection (`selectionStart`/`selectionEnd`) of every field with a selection API, and `open` of `details`/`dialog`, inside and outside the container.
- **focus**: the path of the focused element, `null` for none, `(outside) …` for an element outside the container. If the focused element is disabled at observation time it is blurred first: browsers drop focus from a control that becomes disabled, and jsdom does it on a timer, which made results non-deterministic.
- **spies**: calls to `$spy` props since the previous observation, in order. Arguments are serialized framework-neutrally: an event (React SyntheticEvent or native) becomes `{"$event": type, "target": <path>, "key"?, "value"?, "checked"?}`; a DOM node `{"$node": <path>}`; a function `{"$fn": true}`; `-0` stays distinct from `0`; `undefined` is `{"$undefined": true}`. Not compared: event timestamps and coordinates, object identity, a function's name or body.
- **console**: `console.error` / `console.warn` calls made by the component's own code. "Own code" means the calling frame is one of the unit's local source files (the bundle's inputs; frames are source-mapped back to them). Framework development warnings are counted, never compared, whatever path the framework's own source map points at.
- **errors**: thrown errors (`window` error events, rejected promises, errors thrown out of `act`), as `Name: message`. The same error object seen by two channels counts once; two throws count twice.
- **title**: `document.title`, when the component changed it.
- **submitPrevented**: after any submit (a submit step, Enter in a field, a click on a submit button), whether its default action was prevented.
- **pendingTimers** (per scenario): timeouts, intervals, animation frames and idle callbacks created by the component's own code that are still pending after unmount. They are counted, then cleared, so nothing fires into the next scenario.

### Framework residue

Residue rules belong to the source adapter and apply to the original side only. The port side gets Octane's own residue only: comment anchors, which are never compared anyway. So an author's class that happens to be called `svelte-x` or an attribute called `data-v-1` is compared on a React unit.

| Source | Removed on the original side |
| --- | --- |
| React, Solid, plain JS, custom | nothing beyond the common rules |
| Vue | attributes `data-v-xxxxxxxx` (8 hex) and `data-v-app` |
| Svelte | class tokens `svelte-xxxxxx`, and whitespace-only text between sibling elements (Svelte keeps template formatting as text nodes) |
| Angular | attributes `ng-version`, `_nghost-*`, `_ngcontent-*`, `ng-reflect-*`, `ng-server-context` |

Angular form state classes (`ng-touched`, `ng-dirty`, ...) are behavior, not residue: they are compared. A port that does not reproduce them needs a reviewed known difference.

### Generated ids

Each side lists the id patterns its framework generates: React `:r0:`, `«r0»`, `_r_0_`; Octane `:r0-in-0:`. A match inside `url(#id)` in any attribute (`clip-path`, `mask`, `filter`, `fill`, `stroke`, `marker-*`, and the same inside a `style` attribute; only the id inside the parentheses is tokenized), inside `id`, inside an id-reference attribute (`for`, `form`, `list`, `headers`, `aria-controls`/`describedby`/`labelledby`/`owns`/`activedescendant`/`details`/`errormessage`/`flowto`, `popovertarget`, `commandfor`, `anchor`, `usemap`, `href="#..."`) or in the `#id` of a control or focus path becomes a token `‹idN›`, numbered by first appearance in document order within one observation. A `for` and an `id` that point at each other get the same token, so the association is compared exactly, not the text. Text around a match (`_r_0_-hint`) stays. Author-written ids never match a generated pattern and stay literal. Vue, Svelte and Solid generated ids are not normalized (their formats were not verified). The current observer version, observer version 13 (`OBSERVER_VERSION` in `src/version.ts`), tokenizes `url(#id)` references. Version 12 made a `keydown`/`keyup` step aimed at a disabled control send nothing (a browser cannot focus it). Version 11 added the fake-clock settle drain and library timers, the CSSOM comparison of inline styles and `pendingTimers` for library timers; this id handling dates from version 10. Recordings made by an older observer; are refused by the gate until re-recorded.

### Comparison

Exact, in this order per observation: missing target, errors, DOM, outside, head, controls, focus, spies, console, title, submit prevention; then pending timers at the end of the scenario. The first difference is reported with the scenario, the step and a path: `div.box > ul > li:nth(2): text: expected "a", got "b"`.

A difference that matches a reviewed `known-diffs.jsonl` entry (same scenario, same step, exact path) is skipped and the comparison continues, so it cannot hide a later difference. An entry without a path is an error. A unit may list channels it does not compare (`"ignore": ["focus" | "console" | "title"]`); gate prints that as a `loosened` line.

## Running a side

For each side, esbuild bundles an entry that re-exports the component and a small runtime module (the adapter) into `node_modules/.cache/octane-anything/<hash>/` inside the target project, so bare imports resolve from that project. A child process installs jsdom globals (replacing Node's own `Event`, `EventTarget`, `CustomEvent`), then imports the bundle. One document per process; each scenario mounts into a fresh container attached to `document.body` and is fully unmounted afterwards; each scenario has a timeout (default 10 s, `timeoutMs` in `unit.json`). A synchronous infinite loop cannot be interrupted from inside the child, so the child reports each scenario it starts and the parent kills it when one does not finish within the timeout plus 2 s. That scenario is recorded as `scenario timed out ... (possible infinite loop ...)`; the scenarios after it run in a fresh child. In the fuzz phase the first case that hangs on either side ends the phase: `held-out` fails with `timed out (possible infinite loop) in case <name> with props <props>` (`fuzz` exits 1), so a gate always ends in bounded time. `confidence --timeout` is likewise milliseconds per scenario. The original and the port never share a process.

The original's bundle never resolves `.tsrx` files (an extensionless `import './Child'` finds `Child.tsx` even when `Child.tsrx` sits beside it); the port's bundle tries `.tsrx` first. So a parent and its child can be ported one at a time in either order. A ported parent that imports a not-yet-ported React child pulls that child's `react` import into the port: gate names the chain and says the child must be ported first (a React child can only run under Octane through ReactCompat).

Packages: each side keeps only its framework external (React side: `react`, `react-dom`, `scheduler`; port side: `octane`, plus the source frameworks so they can be detected and blocked) and bundles every other package. So CommonJS component libraries get the default-export interop app bundlers use (`__esModule` is honoured), and Octane bindings that ship `.tsrx` source (`@octanejs/*`) are compiled with the port while sharing the one `octane` runtime. Vue, Svelte and Solid bundle their framework too (browser builds); Angular, plain JS and custom adapters leave packages external.

`gate` lists which file each relative import of the port resolved to, and warns when the port resolved `./X` to `X.tsrx` while an original `X.tsx` sits beside it: a bundler that does not try `.tsrx` first (Vite by default) would load the original in the app, so the app's module graph would differ from the one gate tested.

While the port runs, the source frameworks' packages (`react`, `react-dom`, `preact`, `vue`, `svelte`, `solid-js`, `@solidjs/*`, `@angular/*`) are made unresolvable by a module resolve hook, so a computed `import(name)` fails and is reported, even though no static import names it. `--allow-compat` lets `octane/react` load `react`.

## Adapters

The runner, normalizer, diff, fuzz and gate do not know which framework produced the DOM. A side's runtime module exports:

```js
export function mount(container, props, component) // -> Handle or Promise<Handle>
// Handle: { rerender?(props), unmount?(), host?: Element, keepHost?: boolean }
export function settle()   // optional: flush the framework's pending work
export function act(fn)    // optional: wrap one user action
```

| Adapter | Build | Mount and rerender | Settle |
| --- | --- | --- | --- |
| Octane (port side) | `.tsrx`, `.tsx`, `.jsx` through `octane/compiler` from the project; `octane` external | `createRoot(c).render(C, props)`; rerender renders again | `act` from `octane` |
| React | esbuild automatic JSX; `react`, `react-dom` external | `createRoot`, `render(createElement(C, props))` | `React.act` |
| Vue 3 | `.vue` through the project's `@vue/compiler-sfc`; Vue bundled for the browser | `createApp` rendering `h(C, props, slots)` from a `shallowReactive` props object | `nextTick` (three times), a macrotask, `nextTick` |
| Svelte 5 | `.svelte` with `svelte/compiler` (`generate: 'client'`), `.svelte.js/.ts` with `compileModule`; Svelte bundled with the `browser` condition | `mount(C, {target, props})`; props live in `$state.raw` behind a Proxy (a Svelte-compiled helper), so rerender updates in place | `flushSync`, `tick`, `flushSync` |
| Solid 1.x | JSX through the project's `babel-preset-solid` (`generate: 'dom'`); solid-js bundled with the `browser` condition | `render(() => createComponent(C, store), c)`; rerender `reconcile`s new props into the store | microtasks, a macrotask, microtasks |
| Angular | AOT: the project's `@angular/compiler-cli` `NgtscProgram` compiles in memory; `@angular/*` external; `@angular/compiler` loaded at run time | `createApplication` + `createComponent` into a host tag the runtime creates; inputs via `setInput`, outputs subscribed | `whenStable`, `tick`, a macrotask |
| vanilla | plain esbuild | `shape` `container`: `fn(container, props)` returning `{update, destroy}`; `factory`: `fn(props)` returning a Node (rerender replaces it); `element`: a custom element class or tag (props set as properties, `on<Event>` props become listeners) | none |
| custom | plain esbuild; the unit's `adapter` module is re-exported as the runtime | whatever the module does | the module's `settle` |

A custom adapter module (Preact, Lit, a jQuery widget, ...) implements the contract above. It is bundled with the unit and its imports resolve from the project. It cannot change how the original's files are compiled: plain esbuild applies (TypeScript is stripped; JSX compiles to esbuild's default `React.createElement` calls).

### Host element

Angular components render inside their own host tag; a custom element is its host. When the runtime returns `host`, the comparison uses the host's children (an open shadow root's children for a custom element) unless `unit.json` sets `"host": "keep"`. The Angular adapter sets `keepHost` itself when the component declares host attributes or host bindings.

In children mode the host's own attributes and classes are still observed after every step (the `host` field, compared as the `(host element attributes)` difference), however they were set (declared, or imperatively through `ElementRef`): a port has no host element, so an original that puts attributes there needs `"host": "keep"` and a port with one root element standing for the host. In keep mode the host and the port's single root element are compared with the tag name mapped (both appear as `(root)` in paths, focus and controls).

## Interface mapping

React to Octane keeps the same props. Other sources do not, so `unit.json` carries an explicit map, proposed by `bridge` and confirmed by a person:

```json
"interface": {
  "props": { "initial": "initialTags" },
  "events": { "change": "onTagsChange", "full": "onFull" },
  "confirmed": true
}
```

Scenarios are written in the original's vocabulary. Events are given as listener props: Vue emit `change` is the prop `onChange`, `update:modelValue` is `onUpdate:modelValue`; Angular output `saved` is `onSaved` (or `saved`); Svelte 5 callback props are passed as they are; Svelte legacy `createEventDispatcher` events go in `{"$events": {"name": spy}}`. On the port side every prop is renamed through the map (`events` entries rename `on<Event>`), and `$events` entries become `on<Event>` props. Spy names are unchanged, so spy calls are compared after mapping. Two-way bindings (`v-model`, `model()`, `bind:`) become a value prop plus a callback; a binding only round-trips if the owner feeds the callback's value back, which a scenario does with a `rerender` step.

## Fuzz and held-out cases

`fuzz` and `gate` first mount the original with the recorded scenarios and collect every interactive element they see (buttons, links, form controls, forms, `role`/`tabindex` elements, inside or outside the container) as resolvable targets.

Generated steps keep the identity of their element: each probed element carries a structural CSS locator from the original's DOM as a fallback, used when its labelled locator stops matching (a button named "Count: 0" is still the same button after it says "Count: 1"). A case none of whose interaction steps found an element on the original is not counted.

A **fresh** case takes the props of a random recorded scenario (about half of the time perturbed first) and a step sequence: usually 1 to 8 steps, one case in five 15 to 30 steps, and about a third of the picks repeat the previous action 2 to 10 times, so counters and lists are pushed past small limits. Steps: typing and pasting (words seen in the recorded DOM, plain and odd strings), clearing, blurring, keys (Enter, Escape, Tab, Space with its keyup, arrows, Home, End, Backspace, Delete), Tab and Shift+Tab, checking, selecting, submitting, uploading a file, clicking (sometimes with a modifier), double-clicking, hovering and unhovering, a `rerender` with perturbed props, short waits, and sometimes a final `unmount`.

A **perturbed** case takes a recorded scenario, mutates its props without changing their types (numbers ±1, +2, 0, ×2, negated, +7 — never to the same value; strings emptied, extended, upper-cased, reversed; booleans flipped; arrays shortened, reversed or with one element perturbed; a top-level `id` too; a spy's `returns` value; half of the time a second prop as well; `id`/`key` of list items left alone), and appends fresh interaction steps after the recorded ones. A perturbation that changes nothing is not run and not counted; if none was effective the gate is not verified.

Each case runs twice on the original; cases that differ between those runs are skipped and counted. Reviewed known differences apply in fuzz only to the very difference they accepted in the recorded scenarios (same path, same expected and got values); the number of cases that matched only through one is reported. The seed is printed; `--seed` reproduces a run. `fuzz --keep` keeps one case per distinct first difference, cut after the step where it shows and then shortened by dropping single steps while it still fails the same way.

**Boundary cases.** Half of each budget starts from boundary entries: numeric props set equal to, one above and one below every value another numeric prop takes; every numeric literal in the original's source text and every number seen in props, rerender props and `advance` steps, +-1; plus a sweep of the small range they span and +-2. These cases end with a burst of clicks (one element k times, then the others 2k times) so counters cross the boundary. A unit with no numbers draws nothing extra. A special value that appears nowhere in the original is found only by the range sweep, not guaranteed.

**Typed values.** On top of the budgets (up to 160 deterministic cases, no seed involved, counted as fresh), every recorded scenario that types text into an input is replayed with that one text replaced by: empty, only spaces, a leading space, a trailing space, 200 characters; then by every numeric literal in the original's source and its neighbours (`120` for `a > 120`, with 119 and 121) as typed text. Inputs no recorded scenario types into get the same values followed by one click on every button. This catches `name.trim() === ''` ported as `name === ''` and boundary comparisons on typed numbers.

**Typed-text corpus.** After the edge strings, each recorded typed text is also retyped as its upper, lower and Title Case variants; typed twice in one sequence with a different case (the commit click, submit or Enter repeated), so a port that treats `Red` and `red` as duplicates shows; and with each of `+ - . , e E` space, `a`, `é` and an emoji appended and prepended, so a widened or narrowed input pattern shows. Deterministic, no seed.

**Strings in props and children.** Each recorded string prop is replayed with long (11, 41, 81 and 201 characters built from the value), Unicode (composed and decomposed é, ß, Turkish İ and ı, an emoji joined with ZWJ, Hebrew and Arabic text, the value plus a decomposed é) and mixed-case variants of the value; when the original reads `children`, `children` takes the same variants; typed text gets them too. Up to 80 prop/children cases, deterministic.

**Folded constants.** `const MAX = 60 * 2` has no literal 120 in its source. The original's source is parsed with the TypeScript compiler API and literal arithmetic (`+ - * / % **`, unary signs, template strings without substitutions, references to earlier `const`s, also written inline) is folded without evaluating anything; the folded numbers join the numeric literals (boundary props and typed values, each +-1), folded strings join the typed vocabulary. Single-file components: their `<script>` blocks are read.

**Duplicate text.** A recorded list prop (an array of objects with a text field) gets a copy of its first item under a new id, and the buttons and checkboxes of the two rows are acted on singly, in pairs and in both orders (`nth` 0 and 1); the recorded "add" gesture is also run with the same text typed twice, then each duplicate is acted on. A row keyed by its text instead of its id acts on both.

**A case that stalls.** A fake-clock case whose timers re-arm with no delay stops settling after 10000 firings (`settle stopped after 10000 zero-delay timer firings`); with fuzz, a scenario that stalls or exceeds the per-scenario timeout ends the held-out phase like a synchronous hang does, and `held-out` fails with `stalled (...) in case ...; the fuzz phase stopped there`.

**Hover then leave.** For every element a recorded scenario hovered, a case replays the scenario up to that hover and then leaves it (`unhover`), and one that moves to another probed element (up to two). The observation after the leave shows a port that never resets on mouseleave. On top of the budgets, counted as fresh.

**Failing cases in gate.** `held-out` prints up to 3 failing cases with distinct first-difference paths, then `N failing case(s), M distinct first-difference path(s)`, so a new failure can be told from a known one.

**List sequences.** If a recorded scenario adds an item (text typed, then one click, submit or Enter), cases add three new items and then act (click) on the elements of the first, the middle and the last added item, singly and in pairs, in both orders. A port that hands out an id twice acts on two rows at once. The elements are found by running the adding steps once on the original.

**Children.** When the original reads `children` (React, Preact, Solid), every other fresh and perturbed case passes text `children`; the `quality` check warns when no recorded scenario sets it.

**Rest props.** When the original accepts rest props (`...rest` in the props pattern, a props type naming host attributes or an open record, or a whole-props spread; React, Preact, Solid, Svelte), fresh and perturbed cases inject 1 to 3 of `onClick` (a spy), `disabled`, `aria-label`, `data-x`, `title`, `id`, `className`. The gate's `quality` check warns (status `warn`, not a failure) when no recorded scenario passes a prop the original does not declare.

**Nothing to perturb.** The 20-perturbed-case minimum applies only when a recorded scenario has data props, a spy `returns`, a `rerender` with props, or (fake clock) an `advance`. A component whose only props are callbacks has none: `held-out` says `nothing to perturb`, no perturbed case runs, and the fresh cases carry the check.

**Rerenders** in generated cases start from the props as they stand after the last recorded rerender, and carry boundary and pass-through keys into recorded rerenders that omit them.

## Writes stay inside the project

Every file the tool writes into a project (unit files, `recording.jsonl`, `status.json`, `audit.jsonl`, reports, `enabled.json`, the bridge starter files) goes through `src/fsafe.ts`. A write is refused when its directory resolves (realpath) outside the project root, which covers a symlinked `octane-port` or `octane-port/<name>`, and when the file already exists as a symlink; the message names the path. `bridge --port` equal to the original file, or a directory, is refused.

## Threat model

The tool is evidence for an honest author and for a reviewer who re-runs it. It is not a sandbox against a port written to cheat:

- The port side runs under Node's permission model when the project's `node_modules` is a real folder with no linked packages (not pnpm, `npm link` or workspaces): it may read the tool, its own bundle and source files and the project's `node_modules`, and write only its temporary folder; it cannot read `recording.jsonl`, the scenarios or the original's source, start processes or workers. A symlinked `node_modules` or linked packages (pnpm, this repository's test scratch repos) run without it, because Node's loader refuses to realpath through the link under the permission model. `OCTANE_ANYTHING_NO_PERMISSION=1` turns it off. Measured overhead: about 5% on one `diff` (0.758 s vs 0.722 s, filter-list, 5 runs each).
- The SSR check's port side (server render and hydration children) runs under the same permission model and import block.
- Source-framework imports are refused at resolution, including `require` and `createRequire` with an absolute path into `node_modules` (in-thread `registerHooks`).
- A port can still detect that it runs under jsdom (user agent, globals) and behave differently. Gate warns (`environment`) when local port code looks at its environment; it does not prevent it.
- `recording.jsonl` hashes, `status.json` and `audit.jsonl` are plain files: the hashes detect accidental staleness and edits, not a person who recomputes them. `map`, `next` and `report` show the last gate result recorded on disk and say so; `report --verify` and CI re-run the gate instead of trusting those files.

## Gate checks

| Check | Passes when |
| --- | --- |
| recording | `recording.jsonl` exists; its scenario hash, original hashes (the component and every local file it bundles), content hash and observer version all match |
| port | the port file does not carry the `octane-anything:stub` marker |
| interface | a unit with an `interface` map has `"confirmed": true` |
| compile | every local `.tsrx`/`.tsx`/`.jsx` the port bundles compiles with zero Octane diagnostics of severity error; warnings are printed with their text (all of them in `--json`) |
| imports | the port bundle imports none of `react`, `react-dom`, `preact`, `@preact/*`, `vue`, `@vue/*`, `svelte`, `solid-js`, `@solidjs/*`, `@angular/*` (each named with its import chain); `octane/react` fails unless `--allow-compat` |
| runtime-imports | while the port ran, it did not try to load one of those packages (for example through a computed `import()`) |
| known-diffs | every entry has scenario, at, path and reason, and `--accept-known-diffs` names the combined sha256 (at least 8 hex characters, printed by a failing gate). Also fails until reviewed when `unit.json` lists `acceptDivergences` (the names are part of the hash). |
| scenarios | every recorded scenario matches, apart from accepted known differences and opted-in named divergences |
| divergences | (printed only when one applied) `accepted divergence <name>: N difference(s) (docs/decisions.md #12)`, recorded scenarios plus held-out cases |
| held-out | all fresh and perturbed cases that ran match. Fewer than 20 fresh cases, or fewer than 20 perturbed ones when the original declares props, makes the gate "not verified"; so does `--no-fuzz` |
| environment | (warning only) local port code inspects its environment: `process`, `require`, `createRequire`, `getBuiltinModule`, `node:` specifiers, `navigator.userAgent`, runner globals, or names the unit's files |
| confidence | (only with `--min-confidence`) the mutation score reaches the minimum |
| ssr-html, ssr-hydration, ssr-behavior | (only with `--ssr` or `"ssr": true`) see ssr below; unreviewed differences fail |
| quality | at least one interacting step found its target when the original has interactive elements; every prop the original declares (other than callbacks and children) is set by some scenario; not every scenario that sets props is free of interaction steps. Props are read through the TypeScript checker for React/Preact/Solid (imported and aliased types, `React.FC<P>`, `memo`, `forwardRef`, `const { a } = props`); when they cannot be determined the perturbed minimum still applies |

A held-out pass also needs every declared prop to have taken at least two values across the scenarios and perturbations that ran.

The outcome is **fail** if any check fails, otherwise **not verified** if the held-out check was skipped or too small, otherwise **pass**. Only a pass exits 0. Skipped checks are listed on their own line.

## confidence

`confidence <unit>` is mutation testing of the port, to answer "would these scenarios catch a bug?".

1. The port file is tokenized (a small tokenizer for `.tsrx`/TSX, not a full parse). Operators look for sites: relational and boundary operators, numeric literals, arithmetic, boolean literals, `&&`/`||`, negation, string literals (emptied or extended), `if (true/false)`, ternary branches, event handlers (removed or no-op), attributes, state-update and callback calls, early `return`, list `key`, and an effect's dependency list (`deps-empty`).
2. First the unmodified port is run against the recording; if it already differs (or does not compile) the command stops and tells you to fix it with `diff`.
3. Every site becomes a candidate mutant (the port text with one change) and is compiled in a scratch folder. One that does not compile, or whose compiled output equals the port's, is discarded and not counted.
4. Up to `--max` valid mutants (default 60) are sampled with `--seed`, favouring operators with more weight and spreading the picks within an operator. The recorded scenarios run against each (`--jobs` mutants in parallel, `--timeout` ms per scenario). A first difference from the recording, a crash or a timeout kills it. With `--fuzz`, fresh fuzz cases are also tried on mutants the scenarios let through ("killed by fuzz").
5. Score = killed / valid mutants run. Survivors are printed with the changed line and a suggestion for the scenario that would kill them. `report/confidence.json` holds all of it.

`gate --min-confidence <pct>` runs this inside the gate and adds a `confidence` check. If no mutant could run, the gate is "not verified".

Limits: only the port file is mutated (not files it imports); equivalent mutants (no behavior change) cannot be killed and the tool cannot tell which survivors those are; the operators are a fixed list of small edits, so a high score shows sensitivity to that kind of bug, not correctness of the port; only `.tsrx` ports are mutated.

Measured (seed 1, default `--max`): `counter` 26/26 killed (100.0%), `signup-form` 58/60 (96.7%), `filter-list` 55/56 (98.2%).

## ssr

`ssr <unit>` (or `gate --ssr`, or `"ssr": true` in `unit.json`) renders the original on the server (React, Vue, Svelte or Solid) and the port on the server, compares the HTML as a DOM and as form state, then hydrates the port's own server HTML in jsdom and checks that hydration reused the server elements without logs or recoverable errors, and that the scenario's observations after hydration equal a client mount's. Known differences go in `ssr-known-diffs.jsonl`. The port side of the server render and of hydration runs under the same protections as the runner (see Threat model): Node's permission model when the project layout allows it, and the import block for source-framework packages.

## analyze

`analyze` is static: it parses scripts with the TypeScript compiler API and scans Vue/Svelte templates with regular expressions, builds the local import graph per file, orders units leaf-first and flags risks. React risks are grounded in Octane's `docs/differences-from-react.md` and the codemod README (each risk names its section). Risks for Vue, Svelte, Solid, Angular and plain JS rest on each framework's own semantics, not on an Octane document. The list of React libraries with an `@octanejs/*` binding is embedded as data with the date it was taken.
