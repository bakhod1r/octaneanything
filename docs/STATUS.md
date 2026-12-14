# Status

Only what was actually run and seen is listed. Environment: macOS (darwin), Node 26.11.1, octane 0.35.0, jsdom 31.3.0, esbuild 0.28.2, TypeScript 6.0.3. Observer version 13 (`OBSERVER_VERSION`), 19 units re-recorded with it.

## Verified in the real tree (run 2026-12-14, after the last source change)

| Command | Result |
| --- | --- |
| `npm run build` | exit 0, `strict` |
| `npm test` | exit 0; 77 files passed, 1 skipped; 654 tests passed, 2 skipped (one skip is the opt-in fuzz-strength test) |
| `node dist/cli.js selftest` | exit 0; 87/87 wrong ports refused, 19/19 correct ports accepted; mutation check channels 11/11, host 1/1; `solid2` skipped (needs `npm run setup:solid2`) and not counted |
| `npm run pack-check` | exit 0 |
| `gate <unit> --seed 2026` on all 19 units | pass (exit 0, 14): angular-cart-line, counter, custom-stepper, debounce-search, filter-list, preact-lock, preact-todo, signup-form, solid2-counter, ssr-svelte-widget, svelte-temperature, svelte4-rating, vanilla-rating, vue-tag-editor. Fail (exit 1, as expected, 5): counter-wrong (planted wrong port), solid-tabs (Solid loses focus after a keyed reorder; docs/decisions.md 7), ssr-react-widget (held-out caret divergence; docs/decisions.md 12), ssr-vue-widget and ssr-solid-widget (`ssr-html` known differences; pass only with the combined hash the gate prints, not re-run with it this round) |

Not run in this round: `selftest --source solid2 ...`, `confidence`, `enable` with a Vite config, `record --from-tests`, `watch`, `report --html` (the last four only through `npm test`). Windows and Linux were not tried.

## Features added in the last rounds (each has tests in `npm test`)

- Library timers under the fake clock: timers of libraries in `node_modules` (Radix roving focus) are faked, zero-delay timers and one frame drain after every step; `pendingTimers` for library timers.
- Canonical inline styles: inline `style` is compared through the CSSOM, so equivalent spellings match.
- Seeded random: `"random": "seeded"` in `unit.json` gives the component (and its libraries) the same seeded Math.random / `crypto.randomUUID` / `crypto.getRandomValues` streams on both sides, reset per scenario. Applied in the runner, the SSR server render (both sides), the SSR hydrate child and `bench` (`tests/ssr/seeded-random.test.ts`, `tests/e2e/bench-seeded.test.ts`).
- JSX in `.js` files is accepted for originals.
- Bridge errors: bridge validates before writing and reports bad exports, names and paths as usage errors.
- Alias grouping: import aliases are grouped in analyze output.
- Observer version 13: generated ids inside `url(#id)` are tokenized (`tests/core/url-ids.test.ts`, `tests/e2e/core8.test.ts`).
- Observer version 12: a `keydown`/`keyup` step aimed at a disabled control sends nothing (`tests/e2e/key-disabled.test.ts`).

## Radix Tabs trial (outside developer, copy in scratch)

Gate seeds 1, 2, 3, 7, 2026 with the observer-12 tool and the fixed port: pass on all five, run twice (10/10 exit 0). One failure was a runner artifact (key aimed at a disabled tab, fixed in the tool); the other was a port bug (tab list `onMouseDown` ignoring `defaultPrevented`, fixed in the port). docs/decisions.md "Round 7".

## Sources

| Source | State | Versions run | What ran |
| --- | --- | --- | --- |
| React | tested | react / react-dom 19.3.1 | demos `counter`, `signup-form`, `filter-list`; selftest rounds; a CommonJS library (`react-paginate` 8.3.0) on the original side |
| Vue | tested | vue / @vue/compiler-sfc 3.5.47 | demo `vue-tag-editor`; selftest round |
| plain JS | tested (container shape) | - | demo `vanilla-rating`; selftest round. The `factory` and custom-element shapes were not run. |
| custom adapter | tested | - | demo `custom-stepper`; selftest round |
| Preact | tested | preact (see `demo/preact-todo/package.json`) | demos `preact-todo`, `preact-lock`; selftest rounds `preact` and `preact/compat`. Divergence 8. |
| Svelte 4 | tested | see `demo/svelte4-rating` | demo `svelte4-rating`; selftest round. Divergence 9. |
| Solid 2 | demo only | see `demo/solid2-counter` | demo `solid2-counter` gates; selftest round skipped here (needs `npm run setup:solid2`). Divergence 10. |
| Svelte | tested (Svelte 5 only) | svelte 5.61.0 | demo `svelte-temperature`; selftest round. Legacy `$events` and `onbind:` paths were not run in this tool. |
| Solid | tested (Solid 1.x only) | solid-js 1.9.21, babel-preset-solid 1.9.19, @babel/core 7.29.19 | demo `solid-tabs`; selftest round. |
| Angular | tested, narrow | @angular/* 22.3.3 | demo `angular-cart-line`; selftest round. Only AOT, only zoneless. Not run in this tool: zone.js mode, the `setup` module, NgModule components, `templateUrl`, host `keep`, form-state classes. |

## Behavioral divergences found

Real differences between frameworks that the checker surfaced, and how each was settled:

1. **React `onChange` on a text input is Octane's native `change`.** A port that keeps `onChange` does not update while typing. The port uses `onInput`.
2. **Controlled `value` is mirrored into the attribute by React and Octane, not by Vue, Svelte or Solid.** Not user-visible; the normalizer compares live control state and drops those attributes.
3. **Svelte's one-way `value={x}` leaves a rejected edit in the field; an Octane controlled `value` snaps it back.** The port uses an uncontrolled input written by a layout effect.
4. **A plain-JS widget that rebuilds its DOM loses focus; the Octane port keeps it.** `vanilla-rating`: reviewed `"ignore": ["focus"]`, printed by gate.
5. **Octane's compiler evaluates the arguments of a simple inline handler at render.** `onClick={() => setLog(document.title)}` became a pre-bound call with `document.title` read when the element rendered; React reads it at click time. Reproduced from a codemod-generated port (`RenderCount`, `bump`, `bump`, `read`: React logs `n=2`, Octane `n=1`). It was first reported as effect timing; tracing showed the effect had run, so `settle` was not changed.
6. **React `{n && <X/>}` renders `0`**; an `@if` port drops it (reported by the first-user trial, documented in the README).

Runner faults found by the checker itself (or by comparing with real Chromium) and fixed in the runner: number fields losing the minus sign; Enter submitting forms a browser would not; non-deterministic focus on a control that becomes disabled; synthetic clicks reaching listeners on disabled buttons; a second click of a double click on a removed element; `clear` firing `input` on an empty field; `type` ignoring `maxlength`/read-only/number constraints; submit prevention missed when a submit button was clicked; console calls and timers of the component misattributed through relative source-map paths with a symlinked `node_modules`, and through Angular's own source maps.

## Fix rounds

### Red-team (false passes) — all fixed, each with a test

| # | Finding | Test |
| --- | --- | --- |
| 1 | portal/body content not observed; head | `tests/e2e/redteam.test.ts` 1; `tests/core/diff.test.ts`; selftest channels |
| 2 | `svelte-*`/residue rules global | `tests/core/normalize.test.ts` residue; redteam 2 |
| 3 | whitespace between inline elements dropped | normalize whitespace test; redteam 3 |
| 4 | indeterminate etc. not compared | normalize control test; redteam 4 |
| 5 | props never exercised | redteam 5 |
| 6 | shallow fuzz; tiny counts passed | redteam 6, 6b/7; selftest "stops counting at 7" |
| 7 | `--no-fuzz` printed "Gate passed" | `tests/e2e/demos.test.ts` known-diffs test; redteam 6b/7; `tests/mcp/server.test.ts` NOT VERIFIED |
| 8 | recording not integrity-checked | redteam 8 |
| 9 | helper files not hashed | redteam 9; workflow parent/child (port side, via `map`) |
| 10 | known-diffs: no path, masking, count pin, fuzz | redteam 10; diff tests; demos known-diffs test |
| 11 | missing targets matched silently | redteam 11; `quality` counts only found targets |
| 12 | computed dynamic imports | redteam 12 |
| - | leaked timers | redteam timers; selftest interval port |
| - | errors de-duplicated by text | pushError counts each error object; covered by selftest "throws" |
| - | spy argument detail, `-0` | redteam `-0`; `tests/core/fuzz.test.ts` serializer |
| - | weak selftest | channels fixture + mutation check |

### First-user trial — all fixed, each with a test

| # | Finding | Test |
| --- | --- | --- |
| 1 | staleness ignored imported files (both sides) | redteam 9; workflow "parent first" (`map` names `src/Child.tsrx`) |
| 2 | `.tsrx` child broke the original parent | workflow "child first" and "parent first" |
| 3 | unported stub passed | workflow "gate refuses unfinished units" |
| 4 | unconfirmed interface ignored | same test |
| 5 | missing targets recorded | redteam 11 |
| 6 | bridge accepted a missing export | workflow bridge "validates the export" |
| 7 | bridge spies/props/names/mount | workflow bridge tests |
| 8 | warnings and import chains hidden | redteam 12 (chain); compile warnings printed with text (no test fixture produces a warning) |
| 9 | `fuzz --keep` flooded scenarios | minimization implemented; **not covered by a test** |
| 10 | empty perturbations counted | counted separately in gate output (demos show it); no dedicated test |
| 11 | `map` confusing | `tests/commands/map-report.test.ts` summary |
| 12 | analyze same-file edges, v-model | `tests/analyze/same-file.test.ts`; analyze v-model test |
| 13 | password input as textbox | `tests/core/targets.test.ts` |
| 14 | CLI flags, JSON errors, `--project` | workflow "cli hygiene" |
| 15 | doc errors, links | `tests/docs/links.test.ts`; stub header, TASK.md and SKILL wording |
| 16 | documented divergences and what scenarios cannot observe | README |

### v2 spike additions

| # | Finding | Test |
| --- | --- | --- |
| 1 | `@octanejs/*` `.tsrx` in node_modules | `tests/e2e/packages.test.ts` (a fake binding) |
| 2 | CommonJS library interop | packages test with `react-paginate` |
| 3 | port module graph vs app bundler | workflow "child first" (resolution lines and warning) |
| 4 | audit `kind` | packages test "map counts only gate lines" |
| 5 | probe picked hidden helpers | implemented; **not covered by a test** (no hidden-helper fixture) |
| 6 | divergences | README; effect-timing claim traced to the compiler (above) |
| - | `type` constraints (maxlength, read-only, disabled, number, checkbox/select) | `tests/e2e/steps.test.ts` |
| - | number fields lost the minus sign (`-4` became `4`); found against real Chromium | `tests/e2e/implicit.test.ts` (`-4`, `1.5`, `1e3`, invalid `1e`) |
| - | Enter always submitted; now HTML implicit submission | `tests/e2e/implicit.test.ts` (six cases) |
| - | `<style>` inside the component compared as DOM | `tests/core/normalize.test.ts` |

## MCP

Verified against the spec text for protocol versions 2024-11-05, 2025-03-26, 2025-06-18 and 2025-11-25, and against the official TypeScript SDK client (`@modelcontextprotocol/sdk` 1.32.2): initialize, ping, listTools, a real `diff` call, bad arguments, unknown tool. Still unverified: MCP Inspector, any real agent host (Claude Code, Cursor), older protocol versions end to end with a real client. **Not supported: protocol 2026-07-28**, which drops the `initialize` handshake for `server/discover` and per-request `_meta`; clients that speak both fall back to `initialize`, clients that speak only 2026-07-28 will fail. Known deviation from a SHOULD: the text content block is a human summary, not the serialized JSON of `structuredContent`. A failed check is `isError: false` with text starting `CHECK FAILED`; a not-verified gate starts `NOT VERIFIED`; a thrown error is `isError: true`. A cancel notification does not stop a running call; a long `selftest` may exceed a client's timeout.

## Not built or not verified

- `analyze` is syntactic (TypeScript parser, no type checker); Vue and Svelte templates are scanned with regular expressions; run only on its fixtures and this repository's `demo/`. React risks cite Octane's `docs/differences-from-react.md`; non-React risks rest on each framework's own semantics.
- `bridge` reads props by pattern from the component's own signature; complex generic or imported prop types are not followed.
- ReactCompat (`octane/react`) acceptance with `--allow-compat` is implemented, but no test port uses it.
- Real-world projects: only the coordinator's first-user trial (two outside projects, before these fixes) and this repository's demos.
- Windows and Linux were not tried.
- No CSS, layout or animation comparison (by design; see README limits and "what scenarios cannot observe"). SSR and hydration are compared only by the opt-in `ssr` check, for React, Vue, Svelte and Solid originals; `confidence` mutates only the port file, not files it imports.

