// The adapter interface. The runner, normalizer, diff, fuzz and gate never
// know which framework produced the DOM: they talk to a runtime module that
// the adapter generates and esbuild bundles inside the target project.
//
// Runtime module contract (what a bundled side exports, and what a custom
// adapter module must export):
//
//   export function mount(container, props, component) -> Handle | Promise<Handle>
//       Handle = { rerender?(props): void | Promise<void>, unmount?(): void | Promise<void> }
//   export function settle?(): void | Promise<void>   // flush the framework's pending work
//   export function act?(fn): Promise<void>           // wrap one user action, if the framework needs it
//
// The runner calls act(fn) (or fn() when act is absent) around every user
// action and then settle(), so a step's observation sees a settled DOM.
import type { Plugin } from 'esbuild';
import type { SourceKind } from '../types.js';
import type { Residue } from '../normalize.js';

export interface BundleContext {
  /** Root of the target project (has node_modules). */
  projectRoot: string;
  /** Absolute path of the module holding the component. */
  file: string;
  exportName: string;
  /** Absolute path of a custom adapter module, for source "custom". */
  adapterModule?: string;
  /** Absolute path of a per-unit setup module (Angular providers/imports). */
  setupModule?: string;
  /** Vanilla only: "container" | "factory" | "element". */
  shape?: string;
}

export interface SourceAdapter {
  kind: SourceKind | 'octane';
  /** Does this file (and export) belong to this adapter? Cheap, static. */
  detect(file: string, source: string): boolean;
  /** Source of the runtime module (ESM) written next to the entry. */
  runtimeSource(ctx: BundleContext): string;
  /** Extra files written beside the runtime module (name -> source), e.g. a framework-compiled helper. */
  extraFiles?(ctx: BundleContext): Record<string, string>;
  /** esbuild plugins for this side. */
  plugins(ctx: BundleContext): Promise<Plugin[]>;
  /**
   * Bare imports left external (resolved by Node from the project at run time).
   * Every other package is bundled, so CommonJS interop and .tsrx sources in
   * packages are handled by esbuild. Absent: every package stays external.
   */
  externals?: RegExp[];
  /** Extra esbuild options. */
  esbuild?(ctx: BundleContext): Record<string, unknown>;
  /** Packages this side needs in the target project (for doctor). */
  requires: string[];
  /** Markup this framework adds for itself; stripped on the original side only. */
  residue?: Residue;
  /** Import specifiers that a finished Octane port must not contain. */
  leftoverImports: RegExp[];
}
