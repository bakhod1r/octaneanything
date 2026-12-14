export type SourceKind = 'react' | 'vue' | 'svelte' | 'solid' | 'angular' | 'vanilla' | 'preact' | 'svelte4' | 'solid2';
export type Severity = 'blocker' | 'high' | 'medium' | 'info';
export type Readiness = 'ready' | 'needs-review' | 'hard' | 'blocked';
export type Confidence = 'high' | 'medium' | 'low';

export const SOURCE_KINDS: readonly SourceKind[] = ['react', 'vue', 'svelte', 'solid', 'angular', 'vanilla', 'preact', 'svelte4', 'solid2'];
export const READINESS_LEVELS: readonly Readiness[] = ['ready', 'needs-review', 'hard', 'blocked'];

export interface Risk {
  code: string;
  severity: Severity;
  message: string;
  /** Repo-relative, forward slashes. */
  file: string;
  /** 1-based. */
  line: number;
  /** Where the divergence is documented (octane doc section, codemod rule, or framework concept). */
  docs?: string;
}

export interface LibraryUse {
  module: string;
  /** Package name the module belongs to. */
  package: string;
  /** `@octanejs/*` (or vendor Octane adapter) that replaces it, or null when none is catalogued. */
  binding: string | null;
  line: number;
}

export interface Unit {
  /** `<relative file>#<export>` */
  id: string;
  file: string;
  export: string;
  source: SourceKind;
  line: number;
  confidence: Confidence;
  /** What kind of declaration made this a unit (function, class, memo, sfc, custom-element, mount, ...). */
  kind: string;
  /** Other export names of the same declaration (`export { Foo as Bar }`); they are not separate units. */
  aliases?: string[];
  /** Angular selector or custom-element tag, when known. */
  selector?: string;
  risks: Risk[];
  libraries: LibraryUse[];
  /** Ids of local units this unit imports. */
  dependsOn: string[];
  readiness: Readiness;
}

export interface Skipped {
  file: string;
  reason: string;
}

export interface Recommendation {
  id: string;
  readiness: Readiness;
  command: string;
}

export interface AnalyzeSummary {
  bySource: Record<SourceKind, number>;
  byReadiness: Record<Readiness, number>;
  recommended: Recommendation[];
}

export interface AnalyzeResult {
  repo: string;
  filesScanned: number;
  units: Unit[];
  /** Unit ids, leaf-first (dependencies before dependents). */
  order: string[];
  /** Each cycle is a list of unit ids that import one another. */
  cycles: string[][];
  /** Risks found in files that define no unit (entry points, helpers). */
  fileRisks: Risk[];
  skipped: Skipped[];
  summary: AnalyzeSummary;
  bindings: { taken: string; octaneVersion: string };
}

export interface AnalyzeOptions {
  /** Keep only units of this source kind. */
  source?: SourceKind;
  /** Globs (repo-relative); when given, only matching files are scanned. */
  include?: string[];
  /** Globs (repo-relative) to skip. Replaces the default test/story exclusions. */
  exclude?: string[];
}
