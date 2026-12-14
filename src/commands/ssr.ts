// ssr <unit> [--no-original] [--accept-known-diffs <sha>] [--json]
// SSR and hydration check: server HTML of the original vs the port, and the port hydrating cleanly.
import { UsageError, locateUnit } from '../unit.js';
import { ssrCheck } from '../ssr/index.js';
import type { SsrOptions } from '../ssr/types.js';
import type { Command } from './index.js';

export const ssr: Command = async (input) => {
  const arg = input.positional[0];
  if (!arg) throw new UsageError('missing <unit>');
  const u = locateUnit(arg);
  const opts: SsrOptions = {};
  if (input.flags['no-original'] === true) opts.original = false;
  const akd = input.flags['accept-known-diffs'];
  if (akd !== undefined) {
    if (typeof akd !== 'string' || !/^[0-9a-f]{8,64}$/.test(akd)) throw new UsageError('--accept-known-diffs takes the sha256 (at least 8 hex characters) of known-diffs.jsonl and ssr-known-diffs.jsonl combined, as printed by the check');
    opts.acceptKnownDiffs = akd;
  }
  const r = await ssrCheck(u, opts);
  return { ok: r.ok, text: r.text, data: { verdict: r.verdict, source: r.source, originalSupported: r.originalSupported, scenarios: r.scenarios, notes: r.notes, reportDir: r.reportDir } };
};
