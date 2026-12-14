// Hydration residue: markup a framework puts in server HTML for its own bookkeeping.
// Rules are per source and per side, never global. The ORIGINAL side gets its source
// adapter's residue (as the client normalizer does) plus the hydration markup that source adds;
// the PORT side gets only Octane's own. Comments (<!--[-->, <!-- -->, <!--$-->, ...) are
// dropped by the project normalizer already; what is here is what it does not drop.
// Each rule quotes the real output it was found in (spike FINDINGS, re-checked in tests/ssr/residue.test.ts).
import type { Residue } from '../normalize.js';
import { sourceAdapter } from '../adapters/index.js';
import type { SourceKind } from '../types.js';

export interface ServerResidue extends Residue {
  /** CSS selectors of whole elements that carry hydration data or swap scripts; removed before comparing. */
  dropElements?: string[];
  /** Regex sources: inline <script> elements whose text matches are removed (swap and bootstrap scripts). Other scripts stay. */
  dropScriptText?: string[];
}

/** Octane (port side only). */
export const OCTANE_RESIDUE: ServerResidue = {
  // class="tsrx-1a2b3c" on every element of a component with a scoped <style>; an empty class becomes class=" tsrx-..."
  classes: ['^tsrx-[a-z0-9]+$'],
  dropElements: [
    // settled output: <script type="application/json" data-octane-suspense-seeds>...</script>
    'script[data-octane-suspense-seeds]',
    // streaming: <template data-oct-b> boundaries ...
    'template[data-oct-b]',
  ],
  // streaming reveal scripts: <script>$OCTRC(...)</script>
  dropScriptText: ['\\$OCTRC'],
};

/** Hydration-only additions per ORIGINAL source (on top of the adapter's own client residue). */
const HYDRATION: Partial<Record<SourceKind, ServerResidue>> = {
  // React: <!-- -->, <!--$-->, <!--/$-->, <!--$!--> are comments; the error-boundary payload is <template data-msg>,
  // streaming swaps are <script>$RC(...)</script> (prerender output has none, kept for streamed HTML).
  react: { dropElements: ['template[data-msg]', 'template[data-dgst]', 'template[data-stck]'], dropScriptText: ['\\$R[CSXB]\\b'] },
  // Vue: data-v-<id> (adapter residue) and <!--[--> fragments (comments).
  vue: {},
  // Svelte: <!--[-->, <!--[-1--> (comments), class svelte-<hash> and the " " text between elements (adapter residue).
  svelte: {},
  // Solid: data-hk="0-1-0" on every element, <!--$--> / <!--/--> comments, and
  // <script>...window._$HY...$R...</script> bootstrap and data scripts.
  solid: { attrs: ['^data-hk$'], dropScriptText: ['_\\$HY', '\\$R\\b'] },
};

function merge(a: ServerResidue | undefined, b: ServerResidue | undefined): ServerResidue {
  const out: ServerResidue = {};
  const attrs = [...(a?.attrs ?? []), ...(b?.attrs ?? [])];
  const classes = [...(a?.classes ?? []), ...(b?.classes ?? [])];
  const drop = [...(a?.dropElements ?? []), ...(b?.dropElements ?? [])];
  const scripts = [...(a?.dropScriptText ?? []), ...(b?.dropScriptText ?? [])];
  if (attrs.length) out.attrs = attrs;
  if (classes.length) out.classes = classes;
  if (drop.length) out.dropElements = drop;
  if (scripts.length) out.dropScriptText = scripts;
  if (a?.interElementWhitespace || b?.interElementWhitespace) out.interElementWhitespace = true;
  return out;
}

/** Residue for the original side of a unit whose source is `source`. */
export function originalServerResidue(source: SourceKind): ServerResidue {
  return merge(sourceAdapter(source).residue, HYDRATION[source]);
}

/** Residue for the port side (Octane only; never the source framework's). */
export function portServerResidue(): ServerResidue {
  return merge(undefined, OCTANE_RESIDUE);
}
