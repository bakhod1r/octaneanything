// Shared data shapes. Everything here is plain JSON so it can cross the
// parent/child process boundary and live in .jsonl files.

export type SourceKind = 'react' | 'vue' | 'svelte' | 'solid' | 'angular' | 'vanilla' | 'custom' | 'preact' | 'svelte4' | 'solid2';

/** How a step finds its element. Exactly one locator key is used. */
export interface Target {
  role?: string;
  name?: string;
  label?: string;
  text?: string;
  testId?: string;
  css?: string;
  /** Placeholder attribute, exact (after whitespace collapse). */
  placeholder?: string;
  /** title attribute, exact. */
  title?: string;
  /** alt text (img, input[type=image], area), exact. */
  alt?: string;
  /** Display value of a field: input/textarea value, select's selected option text. */
  value?: string;
  /** Pick the n-th match (0-based) when several elements match. */
  nth?: number;
  /**
   * Generated (fuzz) targets only: a structural locator resolved against the original's
   * DOM, used when the labelled locator stops matching (a button whose name changes as
   * it is clicked). Not accepted in scenarios.jsonl.
   */
  fallback?: Target;
}

/** Modifier keys held during a click or key step. */
export interface Modifiers {
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  meta?: boolean;
}

/** A file given to an <input type=file> by the `upload` step. */
export interface UploadFile {
  name: string;
  /** MIME type; default "". */
  type?: string;
  /** Text content; when absent, `size` bytes of "x" (default 0). */
  text?: string;
  size?: number;
}

export type Step =
  | ({ do: 'click' | 'dblclick'; target: Target } & Modifiers)
  | { do: 'focus' | 'blur' | 'hover' | 'unhover' | 'clear' | 'check' | 'uncheck' | 'submit'; target: Target }
  | { do: 'type'; target: Target; text: string }
  | ({ do: 'keydown' | 'keyup'; target?: Target; key: string } & Modifiers)
  | { do: 'tab'; shift?: boolean }
  | { do: 'paste'; target: Target; text: string }
  | { do: 'upload'; target: Target; files: UploadFile[] }
  /** Wait (bounded, polling) until a target or text appears, or with `gone`, disappears. Recorded only as pass/timeout. */
  | { do: 'waitFor'; target?: Target; text?: string; gone?: boolean; timeoutMs?: number }
  | { do: 'select'; target: Target; option: string }
  | { do: 'rerender'; props: Record<string, unknown> }
  | { do: 'wait'; ms: number }
  /** Fake clock only: move time forward, running due timers in order, then settle. Written `{ "advance": ms }` in scenarios.jsonl. */
  | { do: 'advance'; ms: number }
  | { do: 'unmount' };

export interface Scenario {
  name: string;
  props: Record<string, unknown>;
  steps: Step[];
}

/** A normalized DOM node: a string is a text node. */
export type DomNode = string | DomElement;
export interface DomElement {
  tag: string;
  attrs: Record<string, string>;
  children: DomNode[];
}

export interface ControlState {
  path: string;
  value?: string;
  checked?: boolean;
  selected?: boolean;
  disabled?: boolean;
  indeterminate?: boolean;
  readOnly?: boolean;
  required?: boolean;
  multiple?: boolean;
  /** [selectionStart, selectionEnd] for fields with a selection API. */
  selection?: [number, number];
  /** <details>/<dialog> open state. */
  open?: boolean;
}

export interface SpyCall {
  name: string;
  args: unknown[];
}

export interface ConsoleEntry {
  level: 'error' | 'warn';
  text: string;
}

export interface Observation {
  /** "mount" or the index of the step that just ran. */
  at: 'mount' | number;
  step?: string;
  dom: DomNode[];
  controls: ControlState[];
  focus: string | null;
  spies: SpyCall[];
  console: ConsoleEntry[];
  errors: string[];
  title?: string;
  /** Set when the step's target could not be resolved. */
  missingTarget?: string;
  /** Number of elements the target matched, when not exactly one. */
  matches?: number;
  /** Children host mode: attributes the original set on its host element (Angular, custom elements). */
  host?: Record<string, string>;
  /** Set when a waitFor step ran out of time (never a duration). */
  waitTimedOut?: string;
  /** When the target was missing: what the step could have matched. Not compared. */
  candidates?: string[];
  /** What the component rendered into document.body outside its container (portals). */
  outside?: DomNode[];
  /** Elements the component added to <head>, other than styling. */
  head?: DomNode[];
  /** Whether the default action of the last submit was prevented. */
  submitPrevented?: boolean;
}

export interface ScenarioResult {
  name: string;
  observations: Observation[];
  /** Fatal problem running the scenario at all (timeout, crash). */
  fatal?: string;
  /** The run never returned control (a synchronous infinite loop): the process was killed. */
  hung?: boolean;
  /** The run stopped making progress without a synchronous loop: a zero-delay timer re-arming itself past the firing cap, or the per-scenario timeout. Why. */
  stalled?: string;
  /** Timers/intervals/frames the component's code left pending after unmount. */
  pendingTimers?: number;
  /** Console messages classified as framework-internal, for information only. */
  frameworkNoise?: number;
}

export interface Probe {
  /** Interactive elements found in the mounted original, as resolvable targets. */
  elements: { target: Target; kind: 'button' | 'text' | 'checkbox' | 'radio' | 'select' | 'form' | 'file' | 'other'; options?: string[]; css?: string }[];
}

/** Explicit, reviewable map from the original's interface to the port's props. */
export interface InterfaceMap {
  /** original prop name -> port prop name */
  props?: Record<string, string>;
  /** original event/output name -> port callback prop name, e.g. "save" -> "onSave" */
  events?: Record<string, string>;
  /** Confirmed by a person. bridge writes false. */
  confirmed?: boolean;
}

export interface UnitConfig {
  name: string;
  source: SourceKind;
  original: { file: string; export: string };
  port: { file: string; export: string };
  /** Path (relative to repo) of a custom adapter runtime module, for source "custom". */
  adapter?: string;
  /** Angular only: compare children of the host element, or keep it. */
  host?: 'children' | 'keep';
  /** Angular only: a setup module exporting providers/imports. */
  setup?: string;
  /** Vanilla only: "container" | "factory" | "element"; guessed when absent. */
  shape?: 'container' | 'factory' | 'element';
  interface?: InterfaceMap;
  timeoutMs?: number;
  /** Observation channels not compared for this unit (a reviewed loosening; gate prints it). */
  ignore?: IgnoreChannel[];
  /** Opt in to the SSR/hydration checks in gate. */
  ssr?: true | { original?: boolean };
  /** "fake": timers, Date.now and performance.now of the component are controlled by the runner (needed for the `advance` step). Default real. */
  clock?: 'real' | 'fake';
  /** "seeded": Math.random, crypto.randomUUID and crypto.getRandomValues called by the component (or a library it uses) come from one seeded PRNG, reset per scenario, the same on both sides. Default real. */
  random?: 'real' | 'seeded';
  /** Named accepted divergences (reviewed, opt-in; see DIVERGENCES in diff.ts and docs/decisions.md #12). */
  acceptDivergences?: string[];
}

export type IgnoreChannel = 'focus' | 'console' | 'title';

export interface RecordingMeta {
  kind: 'meta';
  tool: string;
  observer?: number;
  scenariosSha256: string;
  originalSha256: string;
  /** sha256 of every local file in the original's bundle (repo-relative). */
  originalInputs?: Record<string, string>;
  /** sha256 of the result lines, so an edited recording is detected. */
  resultsSha256?: string;
  source: SourceKind;
  recordedAt: string;
  scenarioCount: number;
  /** Timers (setTimeout, setInterval, requestAnimationFrame) the original's own code created while recorded; set only on the real clock. Not part of the observations. */
  ownTimers?: number;
}

export interface KnownDiff {
  scenario: string;
  at: 'mount' | number;
  /** Exact location as diff printed it (required). */
  path: string;
  reason: string;
  /** When set, the difference must also show exactly these values (fuzz always requires them). */
  expected?: string;
  got?: string;
}

export interface Difference {
  /** Set by gate/diff when the difference was covered by a known-diffs entry. */
  accepted?: boolean;
  /** Set when an opted-in named divergence covered the difference. */
  divergence?: string;
  scenario: string;
  at: 'mount' | number;
  step?: string;
  where: string;
  expected: string;
  got: string;
}

export interface CheckResult {
  name: string;
  /** warn: printed, never fails the gate (e.g. the port inspects its environment). */
  status: 'pass' | 'fail' | 'skip' | 'warn';
  reason: string;
  /** Structured counts behind the reason text (held-out, scenarios, imports, compile). */
  data?: Record<string, number>;
  /** Structured detail (compiler diagnostics, import chains, blocked imports). */
  details?: Record<string, unknown>;
}
