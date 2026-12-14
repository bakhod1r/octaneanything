<p align="center"><img src="assets/logo.svg" alt="octane-anything" width="420"></p>
<p align="center">
  <sub>Built for</sub><br>
  <a href="https://github.com/octanejs/octane"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/octane-icon.svg">
    <img src="assets/octane-icon-black.svg" alt="Octane" height="36">
  </picture></a>
</p>
<p align="center"><sub>Unofficial tool. Not affiliated with or endorsed by the Octane project. The Octane logo belongs to its authors.</sub></p>

# octane-anything

**Check an Octane port against the component it replaces: React, Preact, Vue, Svelte, Solid, Angular or plain JS.**

You (or your coding agent) rewrite a component in [Octane](https://github.com/octanejs/octane). octane-anything records how the original behaves under scripted user interactions, replays the same interactions against the port, shows the first place they differ, and decides when the port is done. It runs locally under Node and jsdom. It needs no account, sends no telemetry and makes no network calls.

> Unofficial. This project is not affiliated with or endorsed by the Octane project. The approach (record the original, replay against the port, diff, gate) comes from [Rust Anything](https://github.com/erkamyaman/rust-anything), which does this for ports to Rust.

Octane already ships a codemod (`@octanejs/codemod`) that rewrites React code and a CLI that reports compiler diagnostics. Neither checks that the port *behaves* like the original. That is what this tool does.

## What a pass means

`diff` compares the port with the recording, after mount and after every step: the normalized DOM inside the component, anything it put into `document.body` outside its container (portals, dialogs), elements it added to `<head>` (except styling), live form-control state (value, checked, indeterminate, selected, disabled, readOnly, required, multiple, text selection, `open` of details/dialog), focus, calls to callback props, `console.error`/`console.warn` from the component's own code, thrown errors (each one counts), `document.title`, whether a submit's default action was prevented, and the timers the component's code leaves running after unmount. Ids that React or Octane generate (`useId`) are compared by which elements they connect, not by their text (see [generated ids](#generated-ids)).

`gate` has three outcomes. **Gate passed** only when all of these hold:

- the recording matches the current scenarios, the original and every file the original imports (sha256), and its own content hash (an edited recording is refused);
- the port is not the unported stub `bridge` wrote, and a non-React unit's interface map is confirmed;
- every recorded scenario matches, apart from reviewed entries in `known-diffs.jsonl`, which need an exact path and are pinned by the file's hash (`--accept-known-diffs <sha256>`). An entry looks like `{"scenario": "arrow-keys", "at": 4, "path": "focus", "reason": "..."}`, where `at` is `"mount"` or the step number `diff` prints (`after step 4`) and `path` is the location it prints; comparison continues after an accepted difference;
- at least 20 fresh held-out cases (and 20 perturbed ones when the original declares props) generated from a printed seed match on both sides;
- the port compiles with zero Octane compiler errors (warnings are printed);
- the port imports nothing from `react`, `react-dom`, `preact`, `@preact/*`, `vue`, `@vue/*`, `svelte`, `solid-js`, `@solidjs/*` or `@angular/*`, statically (named with the import chain) or at run time (those packages are made unresolvable while the port runs); `octane/react` ReactCompat counts as a fallback and fails unless `--allow-compat`;
- every interacting step found its target, at least one scenario reaches an interactive element, and every prop the original declares is set by some scenario.

**Gate failed** when any check fails. **Not verified** when nothing failed but the held-out check did not run (`--no-fuzz`) or ran too few cases: that is not a pass, the exit code is non-zero, and `map`, `next` and `report` show it as not verified.

**What a pass does not mean.** Only the inputs that ran were compared. jsdom is not a browser: there is no layout, no real focus or paint, no CSS. Styling is not compared. Timing beyond each step's settle and animations are not compared. Server rendering and hydration are compared only by the opt-in [`ssr`](#ssr-and-hydration) check. Some behavior is invisible to any scenario (see [what scenarios cannot observe](#what-scenarios-cannot-observe)). A unit can loosen its comparison (`"ignore"` in `unit.json`, accepted known differences, [named accepted divergences](#accepted-divergences)); `gate` prints every loosening.

## Install

Node >= 22.22.2. Not on npm yet; install the release tarball into the project you are porting:

```sh
npm i -D https://github.com/bakhod1r/octaneanything/releases/download/v0.1.0/octane-anything-0.1.0.tgz
npx octane-anything doctor
```

Or work from a clone (needed for the demos below):

```sh
git clone https://github.com/bakhod1r/octaneanything.git octane-anything
cd octane-anything
npm install
npm run build
node dist/cli.js doctor
```

In your own project, the frameworks come from that project's `node_modules`: `octane` always, plus the toolchain of each source you port (`react` + `react-dom`; `vue` + `@vue/compiler-sfc`; `svelte` 5; `solid-js` 1.x + `babel-preset-solid` + `@babel/core` 7 + `@babel/preset-typescript`; `@angular/core`, `compiler`, `compiler-cli`, `platform-browser` + TypeScript 6.0). `doctor <repo>` checks only what that project's units need and prints the install command for anything missing.

## Try it in this repository

The `demo/` folder and `octane-port/` units used below live in this repository only: `demo/` is not in the npm tarball (the package ships `dist`, `docs` and `skills`), so these commands need a clone.

After `npm run build`, from the repository root. A port that looks right but resets to 0 instead of `start`:

```sh
node dist/cli.js diff counter-wrong
```

```text
2/3 scenarios match
- click-four-times, after step 3 (click role=button name="Reset")
  div.counter > button:nth(0): text: expected "Count: 1", got "Count: 0"
```

The correct port of the same component, then the gate:

```sh
node dist/cli.js diff counter
node dist/cli.js gate counter --seed 1
```

```text
3/3 scenarios match
pass  recording    hashes match 3 scenario(s), the original and the 1 file(s) it bundles
pass  compile      1 file(s) compiled, 0 errors
pass  imports      no source-framework imports
pass  resolution   the port has no local imports
pass  scenarios    3/3 match
pass  held-out     50/50 fresh and 50/50 perturbed inputs match (seed 1)
pass  quality      3 scenario(s), 6 interacting step(s) that found their target; 10 interactive element(s) in the original
Gate passed.
```

From scratch: bridge a React form into a new unit. The stub `bridge` writes is the React source with its imports pointed at `octane`, which compiles but keeps React's `onChange` on a text field. In Octane that is the native change event, so typing does nothing:

```sh
node dist/cli.js bridge . demo/signup-form/SignupForm.tsx#SignupForm --name my-signup --port demo/signup-form/MySignup.tsrx
cp octane-port/signup-form/scenarios.jsonl octane-port/my-signup/scenarios.jsonl
node dist/cli.js record my-signup
node dist/cli.js diff my-signup
```

```text
Recorded 5 scenario(s) from the react original (16 observations).
2/5 scenarios match
- fill-and-submit, after step 0 (type "  Ada  " into label="Name")
  form > span.hint: text: expected "7/12", got "0/12"
- length-limit-rejects-edits, after step 0 (type " Hopper-Lovelace" into label="Name")
  form > span.hint: text: expected "12/12", got "5/12"
- error-clears-after-fix, after step 1 (type "Lin" into label="Name")
  form > span.hint: text: expected "3/12", got "0/12"
```

Even where the stub's diff passed, gate would refuse it: it still carries the `octane-anything:stub` marker. Put the hand-written port in place (it uses `onInput`, and has no marker) and replay the same recording:

```sh
cp demo/signup-form/SignupForm.tsrx demo/signup-form/MySignup.tsrx
node dist/cli.js diff my-signup
node dist/cli.js gate my-signup --seed 1
```

```text
5/5 scenarios match
pass  recording    hashes match 5 scenario(s), the original and the 1 file(s) it bundles
pass  compile      1 file(s) compiled, 0 errors
pass  imports      no source-framework imports
pass  resolution   the port has no local imports
pass  scenarios    5/5 match
pass  held-out     46/46 fresh and 50/50 perturbed inputs match (seed 1); 4 case(s) reached no element and were not counted
pass  quality      5 scenario(s), 11 interacting step(s) that found their target; 5 interactive element(s) in the original
Gate passed.
```

To undo the example: delete `octane-port/my-signup/` and `demo/signup-form/MySignup.tsrx`.

## Commands

All commands accept `--json` (every result and error is JSON then) and exit non-zero when the check fails; unknown flags are refused with a suggestion. `<unit>` is a unit directory, or a unit name (one plain directory name: no `/`, `\`, `.` or `..`) looked up in `<repo>/octane-port`, where `<repo>` is `--project <repo>` or the nearest folder above the current one that has an `octane-port/`.

| Command | What it does |
| --- | --- |
| `doctor [repo]` | Node version, the packages each detected source needs, duplicate `octane` copies, unit health; prints the fix for each problem. |
| `analyze <repo>` | Static and read-only: finds components, builds the local import graph, orders them leaf-first, flags porting risks with a severity. `--source`, `--include`, `--exclude` (adds to the default exclusions). |
| `bridge <repo> <file>#<export>` | Refuses an original or `--port` file outside the project (and a `--name` that is not a plain name). Creates `octane-port/<name>/` with `unit.json`, starter `scenarios.jsonl` (found by mounting the original once), `TASK.md`, and a port stub beside the original if none exists. `--name`, `--source`, `--port`, `--force` (rewrites the starter files; an existing `scenarios.jsonl` is kept and the fresh starters go to `scenarios.suggested.jsonl`, unless you also pass `--reset-scenarios`). If the original cannot be bundled (missing package, syntax esbuild rejects) the unit is written, the real esbuild error is printed and the exit code is 1. Plain `.js` files bundle with the JSX loader for React, Preact and Solid originals; `analyze` marks a unit blocked when its file cannot be bundled that way. `--codemod` (React only): use a first pass from the project's own `@octanejs/codemod` instead of the plain stub; the port then carries an `octane-anything:codemod ... unreviewed` marker line that gate refuses until a person reviews the port and deletes the line. |
| `record <unit>` | Runs the original twice, refuses scenarios that behave differently between runs (`--allow-nondeterministic` to keep them), writes `recording.jsonl`. |
| `record --from-tests [<unit>]` | Instead of hand-written scenarios, runs the project's own component tests (vitest or jest) under capture, converts each rendered test into a scenario, and checks every one against what the test saw. Writes `scenarios.from-tests.jsonl` (plus a `.rejected.jsonl` and `from-tests.report.json`) in the unit folder and changes nothing else. `--runner vitest\|jest`, `--only <glob>`, `--all`, `--approx allow\|refuse`, `--no-compositions`/`--compositions`, `--dry-run` (write nothing), `--accept` (append the verified scenarios to `scenarios.jsonl`; then run `record <unit>` again). |
| `diff <unit>` | Replays the recording against the port: `N/M scenarios match` and the first difference of each failing scenario. |
| `fuzz <unit>` | Seeded random step sequences (1 to 30 steps, with repeated bursts, keys, rerenders with perturbed props, waits, unmount; `advance` steps on a [fake-clock](#fake-clock) unit) over the original's interactive elements, plus type-preserving prop perturbations and [boundary cases](#what-fuzz-tries), through both sides. `--seed`, `--fresh`, `--perturbed`, `--keep` (append one shortened case per distinct difference). |
| `confidence <unit>` | Mutation test of the port: how many deliberately planted small bugs do your scenarios catch? See [confidence](#confidence-would-the-scenarios-catch-a-bug). `--max N` (default 60 mutants), `--seed N`, `--jobs N`, `--timeout <ms>` (per scenario), `--fuzz` (also use fuzz cases to kill mutants), `--only a,b` / `--skip a,b` (operator names). Writes `report/confidence.json` in the unit folder. |
| `gate <unit>` | The checks listed above, each printed as pass/fail/skip with its reason; prints `Gate passed.`, `Gate failed.` or `Not verified: ...`; appends to `octane-port/audit.jsonl`. `--seed`, `--fresh`, `--perturbed`, `--accept-known-diffs <sha256>`, `--allow-compat`, `--no-fuzz`. `--min-confidence <pct>` also requires a mutation score of at least that percentage (it runs `confidence`; if no mutant could run the result is "not verified"). `--ssr` (and `--no-original`) adds the [SSR checks](#ssr-and-hydration); a unit with `"ssr": true` in `unit.json` always runs them. |
| `selftest` | Builds small originals in a scratch directory, plants wrong ports (five per source, plus one per observation channel on a React original) and correct ports, and checks that `diff` and `gate` refuse every wrong one and accept the correct ones. Then switches each observation channel off in turn and checks that a planted port slips through, which proves every channel is covered. `--source`, `--keep`, `--thorough` (full held-out budget). Takes about 1.5 minutes. A source whose toolchain is not installed (Solid 2 needs `npm run setup:solid2`) is skipped and not counted. |
| `report <unit>` | Writes `report/REPORT.md` with measured numbers only. `--html` writes a self-contained `report/report.html` (and refreshes `REPORT.md` with the same verdict) with the verdict and, per step, the original's and the port's DOM side by side (re-runs the port). `--verify` re-runs the gate instead of trusting `status.json` and `audit.jsonl`; `--seed` fixes that re-run's seed. |
| `map <repo>` | Every unit, its port, scenario count, last diff and gate. |
| `next <unit>` | The one next command to run, and why. |
| `mcp` | A stdio MCP server exposing the operations as tools: `doctor`, `analyze`, `bridge`, `record`, `record_from_tests`, `diff`, `fuzz`, `confidence`, `gate`, `report`, `map`, `next`, `selftest`, `enable`, `disable`, `bench`, `ssr`. (`watch` is interactive and has no tool.) |
| `enable <unit>` | React units only, after the unit's gate passed: switch your React + Vite app to the Octane port without editing any source file: writes only `octane-port/enabled.json`, which the `octaneEnable()` plugin (`octane-anything/vite`) reads. Refuses, listing why, when there is no `vite.config.*`, the gate is not current, the port is a stub, and so on. `--runtime-flag` ships both versions and lets `globalThis.__OCTANE_DISABLED__` or `localStorage "octane-disabled"` pick the original at run time. The plugin check parses `vite.config.*` and needs a real `octaneEnable()` call inside the `plugins` array of the default export; a mention in a comment or a string does not count. |
| `disable <unit>` | Switch back. Refused while an enabled unit imports it; `--cascade` disables those too. |
| `watch <unit>` | Re-runs `diff` whenever the port, a file it imports, the scenarios, the recording, `known-diffs.jsonl` or `unit.json` change. `--gate` runs `gate` after a passing diff. `--debounce <ms>`. |
| `bench <unit>` | Bundle sizes (minified and gzipped, with and without framework packages) and jsdom mount/update timings, original vs port; writes `report/bench.json`. `--iterations`, `--warmup`. A faster/slower verdict needs at least 5 samples per side and a spread (p10..p90) no wider than the median, otherwise it prints `no verdict`. jsdom timings are not browser performance. |
| `ssr <unit>` | Opt-in server rendering and hydration check, see [SSR and hydration](#ssr-and-hydration). `--no-original`, `--accept-known-diffs <sha256>`. React, Vue, Svelte and Solid originals only. |

## Fake clock

Components with a debounce, a countdown or a timeout cannot be tested with real waiting: `wait` sleeps in real time and a 300 ms timer races the settle. Add `"clock": "fake"` to `unit.json` and put `{ "advance": <ms> }` steps in the scenarios. The runner then controls time on both sides:

- The component's own `setTimeout`, `setInterval`, `requestAnimationFrame` (and the `clear*` calls), `Date.now()`, `new Date()` and `performance.now()` are fake. Time starts at 2026-01-01T00:00:00Z and moves only in `advance`. `advance` runs every timer that falls due, in time order, each followed by the framework's flush, then takes one observation.
- Timers of libraries in `node_modules` are faked too (Radix roving focus does a `setTimeout(0)` and a `requestAnimationFrame` after a key press). Not faked: the UI framework's own runtime (react, react-dom, scheduler, octane, vue, svelte, solid-js, @angular/*, zone.js, preact) and the tool's adapter, and `wait` / `waitFor`, which sleep and poll in real time and do not move the fake clock.
- After every step the runner drains, without moving time, the timers due now (zero delay, chains included) and one generation of animation-frame callbacks, so a library's `setTimeout(0)` after a keydown is seen on both sides. Timers with a delay wait for an `advance` step. Exact rules: [docs/how-it-works.md](docs/how-it-works.md#fake-clock).
- `advance` is 0 to 600000 ms. A scenario with `advance` and no `"clock": "fake"` is a usage error (exit 2) from `record`, `diff`, `gate` and `fuzz`, naming the `unit.json` fix.
- `fuzz` and `gate` insert `advance` steps (1, 50, 99 to 101, 250, 299 to 301, 500, 1000, 1001, 2500, 5000 ms) and shift recorded ones, so a wrong delay is crossed from both sides.
- `ssr` handles the fake clock (`advance` steps run in the hydrated and the mounted port). Only `bench` refuses a scenario with an `advance` step: it measures real time.

Worked example, from `demo/debounce-search` (a search box that commits its text 300 ms after the last keystroke, plus a 3-second countdown). The scenario:

```json
{"name":"debounce-settles","props":{},"steps":[{"do":"type","target":{"label":"Search"},"text":"cat"},{"advance":299},{"advance":1},{"advance":5000}]}
```

The port, with the delay changed from 300 to 250 (a copy of the demo port as a unit named `debounce-wrong`), is caught at the 299 ms step, with no real waiting:

```sh
node dist/cli.js diff debounce-wrong
```

```text
7/8 scenarios match
- debounce-settles, after step 1 (advance 299ms)
  section.search-box > p.status:nth(0): text: expected "Showing: nothing (0 searches)", got "Showing: cat (1 searches)"
```

The original has not committed at 299 ms; the port already has. The correct port (`node dist/cli.js gate debounce-search --seed 1`) prints `8/8 scenarios match` and `Gate passed.`; the fuzzer finds the wrong one on its own (`gate debounce-wrong --seed 1` fails `held-out`, for example on a case ending in `advance 299ms`).

## Non-deterministic originals

`record` runs the original twice and refuses a scenario whose two runs differ. Typical causes, and the unit option for each:

- **Time and timers**: `setTimeout`, `setInterval`, `requestAnimationFrame`, `Date.now()`, `performance.now()`. Add `"clock": "fake"` and drive time with `{ "advance": <ms> }` steps ([Fake clock](#fake-clock)).
- **Library timers**: Radix and similar libraries schedule `setTimeout(0)` and animation frames of their own (roving focus, presence, focus scopes). The fake clock covers libraries in `node_modules`, not only the unit's files, and drains zero-delay timers and one frame after every step. The real-clock warning (printed by `record`, `diff` and `gate`) fires when the original or a library it uses created timers.
- **Randomness**: `Math.random()`, `crypto.randomUUID()`, `crypto.getRandomValues()` (random ids or class names). Add `"random": "seeded"`: both sides then draw the same seeded values, restarted for every scenario. The port must make the same calls in the same order for each API. The "Refusing to record" message names the likely cause when the differing text looks generated or the source uses these APIs.

Anything else (network, `Intl` with the host locale, module state shared across scenarios) is not handled: make the scenario deterministic, or leave it out.

## What fuzz tries

Beyond random steps, about half of each budget (fresh and perturbed) starts from boundary cases:

- numeric props set equal to, one above and one below every value another numeric prop takes (a `min`/`max` pair at equal values);
- every numeric literal found in the original's source text, and every number seen in props, rerender props and `advance` steps, each +-1, plus a sweep of the small range they span;
- these cases end with a burst of clicks so counters cross the boundary.

Typed text is also tried in other cases (upper, lower and Title Case variants; the same text typed twice with a different case; `+ - . , e E`, space, a letter, a non-ASCII letter and an emoji appended and prepended), and every element a scenario hovered is left again (`unhover`) or followed by a hover elsewhere, so a missing mouseleave reset shows. `gate` prints up to 3 failing held-out cases with distinct first-difference paths and the total. Also tried: long (11, 41, 81, 201 characters), Unicode (composed and decomposed é, ß, İ, ı, a ZWJ emoji, Hebrew, Arabic) and mixed-case variants of string props, `children` and typed text; constants folded from literal arithmetic in the original (`const MAX = 60 * 2` gives 120, 119, 121); list rows with duplicate text acted on one by one; and a fake-clock case that never settles stops the phase with a clear message.

If the original spreads rest props (`...rest`, a props type naming host attributes such as `InputHTMLAttributes`, or a whole-props spread; React, Preact, Solid and Svelte sources), fresh and perturbed cases also pass 1 to 3 of `onClick`, `disabled`, `aria-label`, `data-x`, `title`, `id`, `className`, so a port that drops the forwarding is caught. When no recorded scenario passes any prop the original does not declare, the gate's `quality` check prints `warn` with that warning (the gate can still pass; the `warn` is a prompt to add a scenario with such a prop). A component whose only props are callbacks has nothing to perturb: the gate prints `nothing to perturb` on the `held-out` line, no perturbed case runs, and the fresh cases carry the check.

### What fuzz cannot find

Held-out cases are drawn from the recorded scenarios, the original's source text and fixed corpora; they are not a proof. A port can still differ where nothing tried the input: a threshold on a value no scenario or literal approaches (a computed limit the tool cannot fold, or a constant read from outside the file), a behavior that needs a long exact sequence, text that only a real keyboard or IME produces, timing the jsdom run does not model, and anything the original does that is not observable (see [what scenarios cannot observe](#what-scenarios-cannot-observe)). Run `confidence` to see which planted bugs your scenarios would miss, and add scenarios at the boundaries you know (the limit, one under, one over; the longest and the Unicode text your users enter). A passing gate says the tried inputs matched.

## Generated ids

React and Octane `useId` ids (`:r0:`, `«r0»`, `_r_0_`, Octane `:r0-in-0:`) differ in text between the two sides, so they are compared by reference structure. In `id` and in attributes that point at an id (`for`, `aria-describedby`, `aria-labelledby`, `aria-controls`, `href="#..."` and so on) they become tokens `‹id1›`, `‹id2›`, numbered by first appearance in one observation. Text around the id (`‹id1›-hint`) stays. Two tokens agree exactly when the association agrees: a port that points `aria-describedby` at the wrong element shows up, for example `attribute aria-describedby: expected "‹id1›-h", got "‹id1›"`. Ids you write yourself are compared literally. Vue, Svelte and Solid generated ids are not normalized: if their text differs between original and port, `diff` reports it.

## Confidence: would the scenarios catch a bug?

A passing gate says the port matches on the inputs that ran. `confidence` asks the reverse question: if the port had a small bug, would your scenarios notice?

```sh
node dist/cli.js confidence counter --seed 1
```

It first checks that the unmodified port matches the recording. Then it reads the port file (`.tsrx` only), finds places where a small change is possible (`<` to `<=`, a number off by one, a string emptied, a handler removed or replaced by a no-op, an attribute removed, an `if` forced true or false, a list `key` changed, and so on) and samples up to `--max` (default 60) such mutants. Each mutant is compiled with the real Octane compiler and run against the recorded scenarios. One that does not compile, or compiles to the same code as the port, is thrown away and not counted. One that makes some scenario differ, crash or time out is **killed**; one that every scenario still matches **survived**. The score is killed / valid mutants run. For each survivor it prints the changed line and a hint about the scenario that would kill it. The port file itself is never written; the report goes to `octane-port/<unit>/report/confidence.json`. A low score is data, not an error: the command exits 0 when at least one mutant ran.

Measured on this repository's demos (seed 1, default `--max`, one run each; about 10 to 20 seconds):

| Unit | Valid mutants run | Killed | Score | Survivors |
| --- | --- | --- | --- | --- |
| `counter` | 26 | 26 | 100.0% | none |
| `signup-form` | 60 (sampled from 64) | 58 | 96.7% | `checked` attribute of the newsletter checkbox removed; list `key` changed to a constant |
| `filter-list` | 56 | 55 | 98.2% | `checked` attribute of the "hide done" checkbox removed |

`gate <unit> --min-confidence 90` runs the same thing and adds a `confidence` check that fails below 90%. On `counter` it prints `pass  confidence   mutation score 100.0% (26/26) reaches the minimum 90%`.

What the score does not tell you:

- Only the port file is mutated, not files it imports (child components, helpers).
- Some mutants are equivalent: they change no behavior, so no scenario can kill them. A survivor is a question to look at, not always a missing scenario. The two `checked` survivors above are such a case: the live `checked` state is compared, the attribute is not.
- A high score means your scenarios are sensitive to this kind of bug. It does not mean the port is correct; the mutants are a fixed menu of small edits, and a port can be wrong in ways that menu does not contain.

## SSR and hydration

Opt-in, and only for React, Vue, Svelte and Solid originals (Angular, plain JS, custom, Preact, Svelte 4 and Solid 2 are not supported). `ssr <unit>`, or `gate <unit> --ssr`, or `"ssr": true` in `unit.json` for every gate run, checks per scenario:

1. server HTML: the original's server-rendered HTML against the Octane port's, compared as a DOM including form state;
2. hydration: the port hydrates its own server HTML cleanly (server elements reused, no logs, no recoverable errors);
3. behavior: after hydration, every observation of the scenario equals the client mount's.

Reviewed differences go in `ssr-known-diffs.jsonl` (each line `{"scenario", "path", "reason"}`, the `path` printed as `ssr-known-diffs key`); gate and `ssr` apply them only with `--accept-known-diffs <sha256>`, the hash a failing run prints (`ssr` alone prints the hash of `ssr-known-diffs.jsonl`; `gate` prints one combined hash of `known-diffs.jsonl` and `ssr-known-diffs.jsonl`, so the two numbers differ). The port side of both server render and hydration runs under the same Node permission model and source-framework import block as `diff` (see the [threat model](docs/how-it-works.md#threat-model)). A component that fetches during render is reported as not verified.

Demos: `ssr-react-widget`, `ssr-vue-widget`, `ssr-svelte-widget`, `ssr-solid-widget`. See [docs/STATUS.md](docs/STATUS.md) for which pass and why the others do not.

## Sources

Same honesty rule for every source: listed as tested only when a demo was recorded, a planted wrong port was caught and the correct port passed in `selftest`, on this repository. See [docs/STATUS.md](docs/STATUS.md) for exactly what ran.

| Source | State | What ran |
| --- | --- | --- |
| React 19 | tested | 3 demos (counter, form, filtered list) + selftest round |
| Vue 3.5 | tested | 1 demo (SFC, emits, interface map) + selftest round |
| plain JS | tested | 1 demo (container function) + selftest round; custom elements untested |
| custom adapter | tested | 1 demo (class-based widget) + selftest round |
| Preact | tested | 2 demos (todo list, lock) + selftest rounds (native and `preact/compat`) |
| Svelte 5.61 | tested | 1 demo (runes) + selftest round |
| Svelte 4 | tested | 1 demo (`svelte4-rating`) + selftest round |
| Solid 1.9 | tested | 1 demo + selftest round |
| Solid 2 | demo only | 1 demo (`solid2-counter`); its selftest round needs `npm run setup:solid2` and was skipped in the last run |
| Angular 22.3 | tested, narrow | 1 demo (standalone, signals, `model()`, content projection) + selftest round; AOT only, zoneless only was run |

Vue, Svelte, Solid and Angular components rarely keep their interface in a React-shaped port: emits become callback props, slots become `children`, `v-model`/`model()` become a value plus a callback. `unit.json` holds an explicit, reviewable `interface` map so one scenario drives both sides. See [docs/how-it-works.md](docs/how-it-works.md).

`analyze` understands every source in the table (including `preact`, `svelte4` and `solid2`, taken from the project's package versions or `--source`).

## Compound components

A compound component (Radix `Tabs.Root` / `Tabs.List` / `Tabs.Trigger`, or any parts that only work together) has no single-export demo. Test it by writing the same small wrapper on both sides: one `Demo.tsx` that renders the parts the way an app would, and a `Demo.tsrx` that renders the port's parts the same way, with the same props and the same text. Point `unit.json` at the two wrappers (`original.export` and `port.export` are the wrappers) and write scenarios against what the wrapper renders. The wrapper is part of the test, so keep it identical in structure on both sides.

## Limits

- jsdom is not a browser: no layout (`offsetWidth` is 0), no real focus model or paint, no CSS. `hover` fires mouse events only.
- Styling is not compared. Scoped-style markers (Vue `data-v-*`, Angular `_ngcontent-*`, Svelte `svelte-*` classes) are removed on the original side only, for that source only; Octane's own `tsrx-<8 hex>` scoped-style class is removed on the port side only.
- White space: runs of ASCII white space collapse (never U+00A0); text under an inline `white-space: pre|pre-wrap|pre-line|break-spaces` style, on the element or an ancestor, is compared exactly. A `white-space` rule set in a stylesheet is not seen (jsdom computes no reliable style for it); the later browser mode covers that.
- Not a sandbox: see the threat model in [docs/how-it-works.md](docs/how-it-works.md#threat-model). The recorded hashes and gate results detect accidental staleness, not deliberate forgery; `report --verify` re-runs the gate.
- Timing-sensitive behavior is compared only as far as each step settles; `wait` is real time and bounded at 10 s. For timers use the [fake clock](#fake-clock).
- SSR and hydration are compared only by `ssr` (and `gate --ssr`), and only for React, Vue, Svelte and Solid originals; client-side `diff` and `gate` never look at server output.
- Comment nodes, empty `class`/`style` attributes and whitespace that cannot render are not compared (a space between inline elements is).
- Module-level state is shared across the scenarios of one run.

### What scenarios cannot observe

A port can differ in these ways and still pass, because no user-level step makes the difference visible in the DOM, a callback, the console or a timer:

- an effect without a dependency list that does work with no visible result (for example re-subscribing on every render);
- a ref the component exposes to its owner (`forwardRef`, `useImperativeHandle`, an Angular `@ViewChild` consumer): the scenario has no owner that reads it;
- memoization, render counts and performance;
- context a component provides to children it does not render itself;
- anything depending on layout, real focus order, IME composition or browser timing.

Ports of components whose job is one of these are unverified by this tool; test them another way.

## Accepted divergences

Some React/Octane differences are real, understood and not the port author's fault. The tool never loosens its comparison for them by default. A unit can opt in to a **named** divergence in `unit.json`:

```json
{ "acceptDivergences": ["textarea-initial-caret"] }
```

An unknown name is a usage error that lists the valid names. Valid names today:

- `textarea-initial-caret` ([docs/decisions.md](docs/decisions.md) 12). A controlled `<textarea value={...}>` with initial text: React creates the textarea with the text as content, so the caret is at 0; Octane assigns `.value`, so the caret is at the end. Verified in real Chromium.

Why this is strict: each name is a built-in matcher, not a path wildcard, and it accepts only the exact pattern. For `textarea-initial-caret` that is a `selection` difference on a `<textarea>` whose original caret is `[0,0]`, whose port caret is `[n,n]` with `n` the length of the port's value, whose two values are equal, and which was not typed into, pasted into, cleared or clicked (and whose value did not change except by a rerender) in any step so far. A caret anywhere else, a different value, a caret after typing, an `<input>`, or a port that renders other text all still fail. Nothing else in the same observation is hidden.

Opting in is reviewed like `known-diffs.jsonl`: the names are part of the combined hash that `gate` prints, so `gate` fails until you pass `--accept-known-diffs <hash>` (the hash changes when the list changes). `diff`, `fuzz`, `report`, `map` and the HTML report apply and show it; `gate` prints `accepted divergence textarea-initial-caret: N difference(s) (docs/decisions.md #12)`. When a unit has not opted in and `diff`, `gate` or `fuzz` fails only on differences a named divergence would accept, the output ends with a hint naming the option. Held-out cases that type into or click the textarea are still compared strictly, so a gate can fail on those even with the option on; that is the point.

## Known React/Octane divergences the tool surfaces

- A controlled `<textarea value>` with initial text has its caret at the end in Octane and at 0 in React; see [accepted divergences](#accepted-divergences).

- `{n && <X/>}` with a numeric `n` renders `0` in React. Converting it to `@if (n) { <X/> }` drops the `0`; to match, keep the hole (`{n && <X/>}`) or render the `0` explicitly.
- A controlled text input with React's `onChange` snaps back in Octane on every edit (Octane's `onChange` is the native change event); use `onInput`.
- Octane's compiler turns an inline handler such as `onClick={() => setLog(document.title)}` into a pre-bound call whose argument is evaluated when the element renders, not when it is clicked. React evaluates it at click time. A port that reads mutable non-state values (the document title, a ref, a global) inside such an arrow sees the value from the last render; read it in a block body (`() => { const t = document.title; setLog(t); }`) to match. (Found on a codemod-generated port; first suspected to be effect timing in the runner, it is not: the effect had run.)
- Clearing an already empty text input: React's `onChange` does not fire (its value tracker sees no change), and a browser fires no `input` event either, so the runner sends none; a port whose `onInput` handler did work on a synthetic empty `input` event would differ.
- Vue's one-way `:value` (and Svelte's `value={x}`) keep the typed text when the state does not change; an Octane controlled `value` resets it. Port such a field as uncontrolled and write it from an effect when the state changes.

## Agents

`skills/octane-anything/SKILL.md` tells a coding agent how to drive the loop (bridge, record, port, diff, gate). `.claude-plugin/marketplace.json` and `plugin/` package the skill and the MCP server for Claude Code. The same skill is a Codex plugin from the repository root (`.codex-plugin/plugin.json`); see [docs/codex.md](docs/codex.md).

## License

MIT, octane-anything contributors.
