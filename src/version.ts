import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')) as { version: string };
export const VERSION = pkg.version;
export const TOOL_VERSION = `octane-anything@${pkg.version}`;

/**
 * Bumped whenever the runner or normalizer changes what an observation contains.
 * A recording made under another observer version is stale: gate refuses it.
 */
export const OBSERVER_VERSION = 13;
