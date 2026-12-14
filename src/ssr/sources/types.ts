import type { Plugin } from 'esbuild';
import type { BundleContext } from '../../adapters/types.js';

/** How one source is built and rendered on the server. */
export interface ServerSource {
  kind: 'react' | 'vue' | 'svelte' | 'solid' | 'octane';
  /** Package versions are read from the project for the report. */
  packages: string[];
  /** Entry source: `imp` imports the component as `C`; must export `render(props) -> Promise<{ html: string }>`. */
  entry(imp: string): string;
  plugins(ctx: BundleContext): Plugin[];
  esbuild?: Record<string, unknown>;
}
