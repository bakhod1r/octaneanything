---
name: octane-anything
description: Port a React, Vue, Svelte, Solid, Angular or plain-JS component to Octane and prove the port behaves like the original, with the octane-anything CLI or its MCP tools - bridge a unit, record the original, write the .tsrx port, diff, gate. Use when asked to migrate, port or rewrite components to Octane, or to check that an Octane port matches the component it replaces.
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

## Rules

- Never edit `recording.jsonl` by hand and never re-record to make a port pass: the recording is
  the original's behavior. Re-record only when the scenarios or the original changed.
- When you believe the port is right and the original is wrong, stop and tell the user, and
  propose a `known-diffs.jsonl` entry (scenario, at, the exact path diff printed, reason). The user
  decides and adds it, or `"ignore"` in `unit.json`; gate then needs `--accept-known-diffs <sha256>`
  with the hash a failing gate prints.
- Do not import `react`, `react-dom`, `vue`, `svelte`, `solid-js` or `@angular/*` in the port.

## Scenarios

One JSON object per line: `{"name", "props", "steps"}`.

- Callback props: `{"onSave": {"$spy": "onSave"}}` records each call.
- Targets: exactly one of `{"role": "button", "name": "Save"}`, `{"label": "Email"}`,
  `{"text": "Hello"}`, `{"testId": "x"}`, `{"css": "ul > li"}`; add `"nth"` for the n-th match.
- Steps: `click`, `dblclick`, `type` (`text`), `clear`, `focus`, `blur`, `keydown`/`keyup`
  (`key`), `check`, `uncheck`, `select` (`option`), `submit`, `hover`, `rerender` (`props`),
  `wait` (`ms` <= 10000), `unmount`.
- Cover each behavior: typing then blurring, invalid input, empty lists, prop changes through
  `rerender`, the callback arguments.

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
