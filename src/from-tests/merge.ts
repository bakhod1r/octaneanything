// --accept: merge verified generated scenarios into scenarios.jsonl.
//   - lines whose scenario name starts with "t: " are generated: they are replaced
//   - every other line (hand-written scenarios, comments, blank lines) is kept byte for byte
//   - a generated scenario whose props+steps equal a kept one is dropped
import { NAME_PREFIX } from './convert.js';

export interface GeneratedLine {
  name: string;
  props: Record<string, unknown>;
  steps: unknown[];
  note?: string;
}

export interface MergeResult {
  text: string;
  added: string[];
  /** Generated lines that were already there and are now rewritten. */
  replaced: number;
  /** Generated scenarios dropped because an existing line has identical props+steps. */
  droppedDuplicates: { name: string; of: string }[];
  /** Generated lines removed because the test no longer produces them. */
  removed: number;
}

const sig = (o: { props?: unknown; steps?: unknown }) => JSON.stringify({ props: o.props ?? {}, steps: o.steps ?? [] });

export function isGeneratedName(name: unknown): boolean {
  return typeof name === 'string' && name.startsWith(NAME_PREFIX);
}

export function mergeAccepted(existing: string, generated: GeneratedLine[]): MergeResult {
  const kept: string[] = [];
  const keptSigs = new Map<string, string>();
  let previouslyGenerated = 0;
  const genNames = new Set(generated.map((g) => g.name));
  let replaced = 0;
  const lines = existing === '' ? [] : existing.replace(/\n$/, '').split('\n');
  for (const line of lines) {
    const t = line.trim();
    let obj: { name?: unknown; props?: unknown; steps?: unknown } | null = null;
    if (t && !t.startsWith('//')) {
      try {
        obj = JSON.parse(t);
      } catch {
        obj = null;
      }
    }
    if (obj && typeof obj === 'object' && isGeneratedName(obj.name)) {
      previouslyGenerated++;
      if (genNames.has(obj.name as string)) replaced++;
      continue;
    }
    kept.push(line);
    if (obj && typeof obj === 'object' && typeof obj.name === 'string') keptSigs.set(sig(obj), obj.name);
  }
  const added: string[] = [];
  const droppedDuplicates: MergeResult['droppedDuplicates'] = [];
  const out = [...kept];
  for (const g of generated) {
    const hit = keptSigs.get(sig(g));
    if (hit) {
      droppedDuplicates.push({ name: g.name, of: hit });
      continue;
    }
    out.push(JSON.stringify(g));
    added.push(g.name);
  }
  return { text: out.length ? out.join('\n') + '\n' : '', added, replaced, droppedDuplicates, removed: previouslyGenerated - replaced };
}
