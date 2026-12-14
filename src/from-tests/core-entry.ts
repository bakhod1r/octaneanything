// Entry point bundled (by esbuild, at run time) into the CommonJS file the recorder
// requires inside the user's test runner. It re-exports the tool's OWN target
// resolver and normalizer: nothing is copied, so capture and replay resolve targets
// with the same code.
export { findAll, bestTarget, roleOf, accessibleName } from '../runner/targets.js';
export { pathOf, controlStates, render, normalizeChildren } from '../normalize.js';
export { deriveTarget, queryToTarget } from './target-derive.js';
