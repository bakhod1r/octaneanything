import type { Confidence, Risk, Severity, SourceKind } from './types.js';
import { BINDING_PREFIXES, REACT_BINDINGS } from './bindings-data.js';

/** Maps a character offset to a 1-based line. Built once per file: O(n), lookups O(log n). */
export class LineMap {
  private readonly starts: number[] = [0];
  constructor(text: string) {
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) this.starts.push(i + 1);
  }
  line(offset: number): number {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }
}

export interface ImportRec {
  module: string;
  /** Imported names: export names, 'default', or '*'. */
  names: string[];
  /** Local binding name -> imported name. */
  locals: Map<string, string>;
  line: number;
}

/** A unit as found in one file, before graph and readiness. */
export interface RawUnit {
  export: string;
  /** Local binding (for import matching inside the file); '' for anonymous defaults. */
  local: string;
  source: SourceKind;
  line: number;
  confidence: Confidence;
  kind: string;
  selector?: string;
  /** Character range of the declaration in the file, for attributing risks. */
  start: number;
  end: number;
  risks: Risk[];
}

export interface FileScan {
  file: string;
  units: RawUnit[];
  /** Risks not inside any unit's range; attached to every unit of the file (or reported as file risks). */
  looseRisks: Risk[];
  imports: ImportRec[];
  /** Class names an Angular NgModule in this file declares. */
  ngDeclared: string[];
}

/** Re-label (or drop, by returning null) a risk as it is added: lets one detector serve several source kinds. */
export type RiskRemap = (code: string, severity: Severity, message: string) => { code: string; severity?: Severity; message?: string } | null;

export class RiskSink {
  readonly items: { risk: Risk; offset: number }[] = [];
  /** When set, every added risk passes through it first (see RiskRemap). */
  remap: RiskRemap | null = null;
  constructor(
    readonly file: string,
    private readonly lines: LineMap,
    readonly offsetBase = 0,
  ) {}
  add(code: string, severity: Severity, message: string, offset: number, docs?: string): void {
    if (this.remap) {
      const m = this.remap(code, severity, message);
      if (!m) return;
      code = m.code;
      severity = m.severity ?? severity;
      message = m.message ?? message;
    }
    const abs = offset + this.offsetBase;
    const risk: Risk = { code, severity, message, file: this.file, line: this.lines.line(abs) };
    if (docs) risk.docs = docs;
    this.items.push({ risk, offset: abs });
  }
}

/**
 * Distributes risks to the units whose range contains them; the rest are loose. Dedupes by code+line.
 * `scopeLoose` (optional) narrows a risk outside every unit (inside a helper) to the units that use that helper;
 * returning null keeps it loose (it then applies to every unit of the file).
 */
export function attribute(units: RawUnit[], items: { risk: Risk; offset: number }[], scopeLoose?: (offset: number) => RawUnit[] | null): Risk[] {
  const loose: Risk[] = [];
  const seen = new Set<string>();
  for (const { risk, offset } of items) {
    const key = `${risk.code}:${risk.line}:${offset}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let owners = units.filter((u) => offset >= u.start && offset < u.end);
    if (owners.length === 0 && scopeLoose) owners = scopeLoose(offset) ?? [];
    if (owners.length === 0) loose.push(risk);
    else for (const u of owners) u.risks.push(risk);
  }
  return loose;
}

export function packageName(module: string): string {
  const parts = module.split('/');
  return module.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
}

export function bindingFor(module: string): string | null {
  const exact = REACT_BINDINGS[module];
  if (exact) return exact;
  const pkg = REACT_BINDINGS[packageName(module)];
  if (pkg) return pkg;
  for (const [prefix, binding] of BINDING_PREFIXES) if (module.startsWith(prefix)) return binding;
  return null;
}

const FRAMEWORK_CORE = /^(react|react-dom|react\/.*|react-dom\/.*|scheduler|vue|vue\/.*|@vue\/.*|svelte|svelte\/.*|solid-js|solid-js\/.*|@solidjs\/.*|preact|preact\/.*|@preact\/signals.*|@angular\/.*|rxjs|rxjs\/.*|tslib|octane|octane\/.*)$/;

export function isBareThirdParty(module: string): boolean {
  if (module.startsWith('.') || module.startsWith('/') || module.startsWith('node:')) return false;
  if (/^[~#$]/.test(module) || module.startsWith('@/')) return false; // path aliases
  if (/\.(css|scss|sass|less|svg|png|jpe?g|gif|webp|json)(\?.*)?$/.test(module)) return false;
  return !FRAMEWORK_CORE.test(module);
}

/** Replace every non-newline character in [start, end) with a space, keeping offsets. */
export function mask(text: string, start: number, end: number): string {
  return text.slice(0, start) + text.slice(start, end).replace(/[^\n]/g, ' ') + text.slice(end);
}
