---
name: octane-anything
description: Port a React, Preact, Vue, Svelte, Solid, Angular or plain-JS component to Octane and prove the port behaves like the original, with the octane-anything CLI or its MCP tools - bridge a unit, record the original, write the .tsrx port, diff, gate. Use when asked to migrate, port or rewrite components to Octane, or to check that an Octane port matches the component it replaces.
---

# Porting a component to Octane with octane-anything

octane-anything gives you ground truth; you write the Octane. Port one component (a unit) at a
time. A unit is done only when `octane-anything gate <unit>` prints `Gate passed.`

Tools: the `octane-anything` CLI (`node dist/cli.js` in a clone), or the same operations as MCP
tools (`octane-anything mcp`). Every command takes `--json` and `--project <repo>`.

## Loop

1. `octane-anything doctor <repo>`: fix anything it reports before going on.
2. `octane-anything analyze <repo>`: pick a leaf unit from "Start here"; read its risks.
3. `octane-anything bridge <repo> <file>#<export>`: creates `octane-port/<unit>/` and a port stub
   beside the original. Read `octane-port/<unit>/TASK.md`.
4. Write real scenarios in `scenarios.jsonl` (see below). The starter ones only click once.
5. `octane-anything record <unit>`. If it refuses a scenario as non-deterministic, change the
   scenario; do not pass `--allow-nondeterministic` to get past it.
6. Write the port (`.tsrx`). Delete the stub's comment header (its first line carries
   `octane-anything:stub`); gate fails while that marker is there. For a non-React source the
   stub's export is named after the original export (`Component` for a default export); keep it
   or change `port.export` in `unit.json`. Confirm the `interface` map in `unit.json` with the user.
7. `octane-anything diff <unit>`. Fix the first difference, re-run. Repeat until all match.
8. `octane-anything gate <unit>`. It ends with `Gate passed.`, `Gate failed.` or `Not verified: ...`.
   Only `Gate passed.` means done; never use `--no-fuzz` to finish (it can only give "not
   verified"). If `held-out` fails, run the printed `fuzz ... --keep` command: it keeps one short
   case per distinct difference in the scenarios. Re-record, fix the port, gate again. If
   `quality` names props no scenario sets, add scenarios that set them.
9. `octane-anything next <unit>` when unsure what comes next.

Optional, after the loop:

- `octane-anything confidence <unit>` mutation-tests the port: it plants small bugs in the port file
  and reports how many your scenarios catch, with the survivors and a hint for the scenario that
  would kill each. A survivor may be an equivalent mutant; a high score is not proof of correctness.
  `gate <unit> --min-confidence 90` requires a score.
- `octane-anything record --from-tests [<unit>]` turns the project's own vitest/jest component tests
  into scenarios (written to `scenarios.from-tests.jsonl`; review, then `--accept` and re-record).
- `octane-anything ssr <unit>` (React, Vue, Svelte, Solid originals) compares server HTML and checks
  hydration; `gate --ssr` includes it. Reviewed differences go in `ssr-known-diffs.jsonl`.
- `octane-anything bench <unit>` bundle size and jsdom timings; `watch <unit> [--gate]` re-runs on change.
- `octane-anything enable <unit>` (React units, Vite app, gate passed) switches the app to the port;
  `disable` undoes it.

## Rules

- Never edit `recording.jsonl` by hand and never re-record to make a port pass: the recording is
  the original's behavior. Re-record only when the scenarios or the original changed.
- When you believe the port is right and the original is wrong, stop and tell the user, and
  propose a `known-diffs.jsonl` entry (scenario, at, the exact path diff printed, reason). The user
  decides and adds it, or `"ignore"` in `unit.json`; gate then needs `--accept-known-diffs <sha256>`
  with the hash a failing gate prints.
- Do not import `react`, `react-dom`, `preact`, `vue`, `svelte`, `solid-js`, `@solidjs/*` or `@angular/*` in the port.

## Scenarios

One JSON object per line: `{"name", "props", "steps"}`.

- Callback props: `{"onSave": {"$spy": "onSave"}}` records each call.
- Targets: exactly one of `{"role": "button", "name": "Save"}`, `{"label": "Email"}`,
  `{"text": "Hello"}`, `{"testId": "x"}`, `placeholder`, `title`, `alt`, `value`, `{"css": "ul > li"}`; add `"nth"` for the n-th match.
- Steps: `click`, `dblclick`, `type` (`text`), `clear`, `focus`, `blur`, `keydown`/`keyup`
  (`key`), `check`, `uncheck`, `select` (`option`), `submit`, `hover`, `rerender` (`props`),
  `wait` (`ms` <= 10000), `unmount`, plus `tab`, `paste`, `upload`, `unhover`, `waitFor`
  and modifiers (`shift`, `ctrl`, `alt`, `meta`); see docs/how-it-works.md for each.
- Timers (debounce, interval, timeout, `Date.now`): add `"clock": "fake"` to `unit.json` and use
  `{"advance": 299}` steps (ms, 0 to 600000). Time starts at 2026-01-01T00:00:00Z and moves only on
  `advance`; the component's own timers, `Date.now`, `performance.now` and rAF are fake, framework
  timers and `wait`/`waitFor` stay real. `advance` without the fake clock exits 2. Step just under
  and at the delay (299, then 1). Example: `demo/debounce-search`. `ssr` and `bench` do not support
  the fake clock yet (see docs/STATUS.md).
- Cover each behavior: typing then blurring, invalid input, empty lists, prop changes through
  `rerender`, the callback arguments.

## What gate's held-out check does for you

- Fuzz tries boundary values: numeric props equal to / +-1 from each other, and numeric literals
  from the original's source. Callback-only components print `nothing to perturb`; fresh cases
  carry the check.
- If the original spreads rest props, fuzz passes `onClick`, `disabled`, `aria-label`, `data-x`,
  `title`, `id`, `className`. The `quality` check shows `warn` when rest props are accepted but no
  scenario passes one: add a scenario that does.
- `useId` ids (React, Octane) appear as `‹id1›` tokens and are compared by which elements they
  connect (`for`/`id`/`aria-describedby`). Vue, Svelte, Solid generated ids are not normalized.
- Unit names are plain directory names (no `/`, `..`); `bridge` refuses files outside the project.

## Octane traps that diff will show

- Text inputs: React `onChange` is Octane `onInput`. Octane `onChange` fires on blur.
- Controlled `value` snaps back rejected edits; Svelte's one-way `value={x}` and Vue's `:value`
  do not. Match the original, not the framework habit.
- Native events: use `event.currentTarget`; no `nativeEvent`, no `persist()`.
- React `{n && <X/>}` with a number renders `0`; `@if (n)` drops it. Keep the hole to match.
- Lists: `@for (const x of xs; key x.id) { ... }`. Branches: `@if (...) { } @else { }`.
- Text holes need strings: `{String(count)}` or `{label + ': ' + n}`.
- Effects: an omitted dependency list is inferred by the compiler; `[]` means mount only; `null`
  means every commit.
- Vue/Svelte/Angular/Solid: read the unit's `interface` map in `unit.json`: emits and outputs
  become callback props with the mapped names; slots and `<ng-content>` become `children`.
