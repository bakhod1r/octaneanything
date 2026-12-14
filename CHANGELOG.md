# Changelog

## 0.1.0 (2026-12-14)

First release. Not published to npm; install from a clone or a packed tarball.

### Port loop

- `bridge`, `record`, `diff`, `gate`: record an original component under scripted scenarios, replay
  them on its Octane `.tsrx` port, and compare DOM, form state, focus and selection, callbacks,
  console output, errors and leftover timers after every step.
- `gate` adds held-out fuzz cases (fresh and perturbed inputs, numeric boundaries, typed edge
  values, case and Unicode variants, list sequences, pass-through props and children), compiler
  diagnostics, import checks and a scenario-quality check, and ends in pass, fail or not verified.
- Sources: React, Preact, Vue 3, Svelte 5 and 4, Solid 1 and 2, Angular (standalone, AOT), plain
  JS and custom adapters.

### More commands

- `confidence`: mutation testing of the port file; `gate --min-confidence`.
- `ssr`: server HTML, hydration and post-hydration behavior; `gate --ssr`.
- `record --from-tests`: build scenarios from existing Testing Library / Vue Test Utils tests.
- `analyze`, `map`, `next`, `report` (Markdown and HTML), `watch`, `bench`, `enable`/`disable`
  (Vite plugin), `doctor`, `selftest`, `fuzz`, and an MCP server (`mcp`).

### Determinism

- Fake clock (`"clock": "fake"`, `{ "advance": ms }` steps), covering library timers too.
- Seeded randomness (`"random": "seeded"`).
- Canonical inline styles and tokenized generated ids, so equal behavior compares equal.

### Safety

- The port runs under the Node permission model with an import block; unit names, bridge targets
  and every write into a unit are confined to the project (no writes through symlinks).
- Infinite loops and runaway timers end a run in bounded time with a clear message.

### Known divergences

Documented in `docs/decisions.md`; `textarea-initial-caret` can be accepted per unit with
`"acceptDivergences"`.

### Integrations

Claude Code plugin and skill, Codex plugin (`.codex-plugin/`), GitHub Action (`action.yml`), and a
documentation site built by `npm run site`.
