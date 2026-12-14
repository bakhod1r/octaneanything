// Real-clock hazard: a component whose own code, or a library it uses, creates timers (setTimeout, setInterval,
// requestAnimationFrame, Date.now) behaves differently on a busy machine under the real clock,
// so a correct port can fail or flake. `"clock": "fake"` in unit.json makes them deterministic
// (scenarios then move time with `{ "advance": ms }` steps).
import fs from 'node:fs';
import { originalPath, type Unit } from './unit.js';
import type { RecordingMeta } from './types.js';

/** Source-text check used by bridge (which has not run anything yet) and as the fallback for old recordings. */
export function sourceUsesTimers(source: string): boolean {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  return /\b(setTimeout|setInterval|requestAnimationFrame)\s*\(|\bDate\s*\.\s*now\s*\(/.test(code);
}

/**
 * The warning to print for a unit that is not on the fake clock but whose original creates timers.
 * Known from the recording (`ownTimers`, counted by the runner during `record`); recordings made
 * before the runner counted them fall back to a scan of the original's entry file.
 */
export function realClockWarning(u: Unit, meta?: Pick<RecordingMeta, 'ownTimers'>): string | undefined {
  if (u.config.clock === 'fake') return undefined;
  let uses: boolean;
  let how: string;
  if (meta?.ownTimers !== undefined) {
    uses = meta.ownTimers > 0;
    how = `the original or a library it uses (Radix, floating-ui, ...) created ${meta.ownTimers} timer(s) while it was recorded`;
  } else {
    try {
      uses = sourceUsesTimers(fs.readFileSync(originalPath(u), 'utf8'));
    } catch {
      uses = false;
    }
    how = 'the original source uses setTimeout, setInterval, requestAnimationFrame or Date.now';
  }
  if (!uses) return undefined;
  return `warning: ${how}, and this unit runs on the real clock: results can flake on a busy machine and a correct port can fail. Add "clock": "fake" to ${u.dir}/unit.json (it covers library timers in node_modules too, not the UI framework's own) and drive time with { "advance": <ms> } steps (docs/how-it-works.md, fake clock), then re-run record.`;
}

const RANDOM_SOURCE = /\bMath\s*\.\s*random\s*\(|\brandomUUID\s*\(|\bgetRandomValues\s*\(/;
/** A value that looks generated: a UUID, a long Math.random() fraction, or a base-36 token of 6+ characters mixing digits and letters. */
const RANDOM_VALUE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-|\b0\.\d{8,}|\b(?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]{6,}\b/;

/**
 * Extra lines for "Refusing to record ... behave differently on two runs": name the likely cause.
 * Random: the original calls Math.random / crypto.randomUUID / crypto.getRandomValues, or the
 * differing values look generated -> `"random": "seeded"`. Timers: the original or a library made timers.
 */
export function nondeterminismHints(u: Unit, differing: { expected: string; got: string }[], ownTimers: number | undefined): string[] {
  const out: string[] = [];
  let src = '';
  try {
    src = fs.readFileSync(originalPath(u), 'utf8');
  } catch { /* unreadable: hints from the values only */ }
  if (u.config.random !== 'seeded' && (RANDOM_SOURCE.test(src) || differing.some((d) => RANDOM_VALUE.test(d.expected) && RANDOM_VALUE.test(d.got)))) {
    out.push(`Likely cause: randomness (${RANDOM_SOURCE.test(src) ? 'the original calls Math.random, crypto.randomUUID or crypto.getRandomValues' : 'the differing values look generated, like a random id or token'}). Add "random": "seeded" to ${u.dir}/unit.json: both sides then draw the same seeded sequence, reset for every scenario.`);
  }
  if (u.config.clock !== 'fake' && ((ownTimers ?? 0) > 0 || sourceUsesTimers(src))) {
    out.push(`Likely cause: timers (the original or a library it uses created timers on the real clock). Add "clock": "fake" to ${u.dir}/unit.json and drive time with { "advance": <ms> } steps.`);
  }
  return out;
}
