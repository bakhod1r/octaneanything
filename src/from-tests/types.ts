// Shapes shared by the from-tests modules. The capture shapes mirror what
// runtime/recorder.cjs writes; everything is plain JSON.
import type { ControlState, Scenario, Target } from '../types.js';

export type Runner = 'vitest' | 'jest';

export interface ElFacts {
  tag: string;
  type: string | null;
  /** A text-entry field (input of a text-like type, or textarea). */
  text: boolean;
  multiple: boolean;
  focused: boolean;
  files: boolean;
}

export interface DerivedTarget {
  target: Target;
  /** query | query+nth | derived | css-fragile */
  how: string;
  /** Human description of where the target came from (the test's own query). */
  from: string;
}

export interface FireInit {
  key?: string;
  code?: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  button?: number;
  detail?: number;
  target?: { value?: unknown; checked?: unknown; files?: { name: string; type: string; size: number }[] };
}

export interface TestState {
  controls: ControlState[];
  focus: string | null;
}

/** One thing a test did, as recorded. `dom`/`state`/`spy` describe the world right after it. */
export interface Action {
  kind: 'fire' | 'user' | 'vtu-setValue' | 'rerender' | 'unmount' | 'wait';
  api: string;
  /** fireEvent event name (click, keyDown, ...; null when unknown) or user-event method. */
  name?: string | null;
  init?: FireInit | null;
  args?: unknown[];
  value?: unknown;
  props?: Record<string, unknown>;
  refused?: string;
  ms?: number;
  capped?: boolean;
  fake?: boolean;
  gap?: number;
  el?: ElFacts | null;
  target?: DerivedTarget | null;
  dom?: string;
  state?: TestState;
  spy?: Record<string, number>;
}

export interface CapturedTree {
  type?: { kind: string; name: string };
  unit?: UnitRef | null;
  props?: Record<string, unknown>;
  spies?: string[];
  issues?: string[];
  children?: CapturedTree;
  list?: CapturedTree[];
  text?: string;
  other?: boolean;
}

export interface UnitRef {
  file: string;
  export: string;
}

export interface CapturedRender {
  index: number;
  root: { kind: string; name: string };
  unit: UnitRef | null;
  props?: Record<string, unknown>;
  issues: string[];
  env: string[];
  vue?: boolean;
  wrapper?: { name: string; unit: UnitRef | null };
  wrapperTree?: CapturedTree & { error?: string };
  tree?: CapturedTree;
  spies: string[];
  mount: { dom?: string; state?: TestState; spy?: Record<string, number> };
  actions: Action[];
}

export interface CapturedTest {
  file: string;
  test: string;
  renders: CapturedRender[];
  unrouted: string[];
  queries: number;
}

export type Fidelity = 'exact' | 'approx';

/** What one recorded action turns into. */
export type Mapped = { ok: true; steps: import('../types.js').Step[]; approx: string[] } | { ok: false; reason: string };

/** What a scenario's step N must look like (from the test's own DOM at that moment). */
export interface Check {
  at: 'mount' | number;
  dom: string | undefined;
  state: TestState | undefined;
  spy: Record<string, number> | undefined;
  /** The test used an API that never moves focus (fireEvent / trigger / setValue) up to here. */
  rawEvents: boolean;
}

export interface Candidate {
  scenario: Scenario & { note: string };
  checks: Check[];
  /** Other test labels that produced the same props+steps. */
  also: string[];
  source: 'react' | 'vue';
  testLabel: string;
}

export interface RenderOutcome {
  test: string;
  render: number;
  root: string;
  status: 'emitted' | 'duplicate' | 'refused';
  reasons: string[];
  approx: string[];
  unit?: string;
  scenario?: string;
  duplicateOf?: string;
  composition?: string;
}
