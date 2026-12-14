// The escape hatch: the unit names its own runtime module (see adapters/types.ts
// for the contract). The bundle re-exports it, so it is bundled like user code
// and its bare imports resolve from the target project.
import type { SourceAdapter } from './types.js';

export const customAdapter: SourceAdapter = {
  kind: 'custom',
  requires: [],
  leftoverImports: [],
  detect: () => false,
  runtimeSource: (ctx) => {
    if (!ctx.adapterModule) throw new Error('source "custom" needs "adapter" in unit.json (path to a module exporting mount/settle)');
    return `export * from ${JSON.stringify(ctx.adapterModule)};\n`;
  },
  async plugins() {
    return [];
  },
};
