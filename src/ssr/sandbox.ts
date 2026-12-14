// Protections for the PORT side of the SSR check, the same two the runner applies:
//  (1) Node's permission model (--permission, limited fs read, write only in the job folder);
//  (2) an in-thread import block (installBlockHooks) for the source framework's packages.
// The flag builder is the runner's (permissionFlags / permissionActive in src/runner/run.ts).
import { LEFTOVER_IMPORTS } from '../adapters/index.js';
import { BLOCK_PREFIX } from '../runner/block-loader.js';

import { permissionActive, permissionFlags as runnerPermissionFlags } from '../runner/run.js';

export { BLOCK_PREFIX, permissionActive };

export interface PortSandbox {
  projectRoot: string;
  /** the bundle the child imports */
  bundle: string;
  /** the port's own source files (never node_modules) */
  inputs: string[];
}

/** Regex sources of every import a port must not keep (all source frameworks). */
export const portBlockPatterns = (): string[] => LEFTOVER_IMPORTS.map((l) => l.re.source);

/** Node flags for the port's child: [] when the model is off. tmp = the job folder (job.json in, out.json out). */
export function permissionFlags(s: PortSandbox, tmp: string): string[] {
  return runnerPermissionFlags({ projectRoot: s.projectRoot, bundleFile: s.bundle, inputs: s.inputs, tmp });
}

/** Blocked-import messages found in an error text. */
export function blockedIn(text: string): string | null {
  const i = text.indexOf(BLOCK_PREFIX);
  return i < 0 ? null : text.slice(i).split('\n')[0]!;
}
