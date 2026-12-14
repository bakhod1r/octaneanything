import type { SourceKind } from '../../types.js';
import { octaneServer } from './octane.js';
import { reactServer } from './react.js';
import { solidServer } from './solid.js';
import { svelteServer } from './svelte.js';
import { vueServer } from './vue.js';
import type { ServerSource } from './types.js';

export type { ServerSource } from './types.js';

const ORIGINALS: Partial<Record<SourceKind, ServerSource>> = {
  react: reactServer,
  vue: vueServer,
  svelte: svelteServer,
  solid: solidServer,
};

/** Sources whose originals can be rendered on the server here. angular, vanilla, custom, preact, svelte4, solid2: not supported. */
export const SSR_SOURCES = Object.keys(ORIGINALS) as SourceKind[];

export function originalServerSource(kind: SourceKind): ServerSource | null {
  return ORIGINALS[kind] ?? null;
}
export { octaneServer };
