// Result shapes of the SSR and hydration check. Plain JSON so they cross the child boundary and --json.

export type SsrStatus = 'pass' | 'fail' | 'skip';

/** Why a check did not run. "requested" and "no-ssr" are documented limits; "unverified" means the check could not decide. */
export type SkipKind = 'requested' | 'no-ssr' | 'unverified';

export interface SsrItem {
  status: SsrStatus;
  reason: string;
  skip?: SkipKind;
  /** Path-style differences, same style as the client diff ("form > input#email: state value: expected "a", got """). */
  differences?: string[];
  data?: Record<string, number>;
}

export interface SsrScenarioResult {
  scenario: string;
  /** (a) server HTML, original vs port. */
  serverHtml: SsrItem;
  /** (b) the port hydrates cleanly. */
  hydration: SsrItem;
  /** (c) after hydration the port behaves as on a client mount. */
  behavior: SsrItem;
}

export type SsrVerdict = 'pass' | 'fail' | 'not-verified';

export interface SsrResult {
  ok: boolean;
  verdict: SsrVerdict;
  source: string;
  /** False when the original's source has no SSR support here: (a) is skipped, (b) and (c) still run. */
  originalSupported: boolean;
  scenarios: SsrScenarioResult[];
  notes: string[];
  /** Directory holding the raw server HTML of both sides. */
  reportDir: string | null;
  text: string;
}

export interface SsrOptions {
  /** false: do not render the original on the server ((a) is skipped). */
  original?: boolean;
  /** false: skip (b) and (c), the hydration runs (faster; used by tests that only compare server HTML). */
  hydration?: boolean;
  /** sha256 prefix of ssr-known-diffs.jsonl, as gate takes it for known-diffs.jsonl; without it known SSR differences are not applied. */
  acceptKnownDiffs?: string;
}

/** Hydration observations of one scenario (child output). */
export interface HydrationRun {
  logs: string[];
  recoverable: string[];
  reuse: { serverElements: number; kept: number; created: number };
  error?: string;
}
