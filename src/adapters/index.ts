// Adapter registry and source detection.
import type { SourceKind } from '../types.js';
import type { SourceAdapter } from './types.js';
import { reactAdapter } from './react.js';
import { octaneAdapter } from './octane.js';
import { customAdapter } from './custom.js';
import { vueAdapter } from './vue.js';
import { vanillaAdapter } from './vanilla.js';
import { svelteAdapter } from './svelte.js';
import { solidAdapter } from './solid.js';
import { angularAdapter } from './angular.js';
import { preactAdapter } from './preact.js';
import { svelte4Adapter } from './svelte4.js';
import { solid2Adapter } from './solid2.js';

const SOURCES: Partial<Record<SourceKind, SourceAdapter>> = {
  react: reactAdapter,
  vue: vueAdapter,
  vanilla: vanillaAdapter,
  svelte: svelteAdapter,
  solid: solidAdapter,
  angular: angularAdapter,
  custom: customAdapter,
  preact: preactAdapter,
  svelte4: svelte4Adapter,
  solid2: solid2Adapter,
};

export { octaneAdapter };

export function registerSource(a: SourceAdapter): void {
  SOURCES[a.kind as SourceKind] = a;
}

export function sourceAdapter(kind: SourceKind): SourceAdapter {
  const a = SOURCES[kind];
  if (!a) throw new Error(`source "${kind}" has no adapter in this build`);
  return a;
}

export function supportedSources(): SourceKind[] {
  return Object.keys(SOURCES) as SourceKind[];
}

/** Detection order: most specific file types first; vanilla last. */
export function detectSource(file: string, source: string): SourceKind | null {
  for (const k of ['vue', 'svelte4', 'svelte', 'angular', 'solid2', 'solid', 'preact', 'react', 'vanilla'] as SourceKind[]) {
    const a = SOURCES[k];
    if (a && a.detect(file, source)) return k;
  }
  return null;
}

/** Every import that a finished Octane port must not keep, across all sources. */
export const LEFTOVER_IMPORTS: { source: string; re: RegExp }[] = [
  { source: 'react', re: /^(react|react-dom)(\/.*)?$/ },
  { source: 'vue', re: /^(vue|@vue\/.*)$/ },
  { source: 'angular', re: /^@angular\// },
  { source: 'svelte', re: /^svelte(\/.*)?$/ },
  { source: 'solid', re: /^solid-js(\/.*)?$/ },
  { source: 'preact', re: /^(preact|@preact\/.*)(\/.*)?$/ },
  { source: 'solid2', re: /^@solidjs\// },
];
