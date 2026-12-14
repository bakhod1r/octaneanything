// Which props a component declares, read from its source where that is cheap
// and readable. Used by bridge (starter props, spy props) and by gate's quality
// check (props no scenario ever sets). Pattern-based, not a type checker:
// it reads the component's own signature or type, never the rest of the file.
import ts from 'typescript';
import type { SourceKind } from './types.js';

export interface DeclaredProp {
  name: string;
  /** The declared type as written, when readable. */
  type?: string;
  optional: boolean;
  /** A callback (on[A-Z]... or a function type). */
  callback: boolean;
}

/** Text between the bracket at `open` and its matching close, exclusive. */
function balanced(src: string, open: number): string | null {
  const pairs: Record<string, string> = { '(': ')', '{': '}', '<': '>', '[': ']' };
  const first = src[open]!;
  const close = pairs[first];
  if (!close) return null;
  let depth = 0;
  let quote = '';
  for (let i = open; i < src.length; i++) {
    const ch = src[i]!;
    if (quote) {
      if (ch === quote && src[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === first) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return src.slice(open + 1, i);
    } else if (first !== '<' && (ch === '(' || ch === '{' || ch === '[') && ch !== first) {
      const inner = balanced(src, i);
      if (inner === null) return null;
      i += inner.length + 1;
    }
  }
  return null;
}

/** Split on commas/semicolons/newlines at depth 0. */
function splitTop(s: string, seps = /[,;\n]/): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  let quote = '';
  for (const ch of s) {
    if (quote) {
      if (ch === quote) quote = '';
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    if ('({[<'.includes(ch)) depth++;
    if (')}]>'.includes(ch)) depth = Math.max(0, depth - 1);
    if (depth === 0 && seps.test(ch)) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

const isCallback = (name: string, type?: string) => /^on[A-Z]/.test(name) || (!!type && /=>/.test(type));

/** Members of a TS object type literal body: "a?: number; b: string". */
export function typeMembers(body: string): DeclaredProp[] {
  const out: DeclaredProp[] = [];
  for (const part of splitTop(body)) {
    const m = /^(?:readonly\s+)?['"]?([A-Za-z_$][\w$:-]*)['"]?(\?)?\s*:\s*([\s\S]+)$/.exec(part);
    if (!m) continue;
    const type = m[3]!.trim();
    out.push({ name: m[1]!, type, optional: !!m[2], callback: isCallback(m[1]!, type) });
  }
  return out;
}

/** Names of a destructuring pattern body: "a = 1, b, c: d". */
function patternNames(body: string): { name: string; hasDefault: boolean }[] {
  return splitTop(body, /[,]/)
    .filter((p) => !p.startsWith('...'))
    .map((p) => {
      const m = /^([A-Za-z_$][\w$]*)/.exec(p);
      return m ? { name: m[1]!, hasDefault: /=/.test(p.replace(/=>/g, '')) } : null;
    })
    .filter((x): x is { name: string; hasDefault: boolean } => !!x);
}

function namedType(src: string, name: string): string | null {
  const re = new RegExp(`(?:interface\\s+${name}\\b[^{]*|type\\s+${name}\\s*=\\s*)\\{`);
  const m = re.exec(src);
  if (!m) return null;
  return balanced(src, m.index + m[0].length - 1);
}

/** Props of a function component: from its parameter's type, else its destructuring, else props.x reads. */
function functionProps(src: string, exportName: string): DeclaredProp[] | null {
  const name = exportName === 'default' ? null : exportName;
  const re = name
    ? new RegExp(`(?:function\\s+${name}\\s*(?:<[^>]*>)?\\s*\\(|(?:const|let)\\s+${name}\\s*(?::[^=]+)?=\\s*(?:\\w+\\()?\\s*(?:async\\s*)?\\()`)
    : /export\s+default\s+function\s*\w*\s*\(/;
  const m = re.exec(src);
  if (!m) return null;
  const params = balanced(src, m.index + m[0].length - 1);
  if (params === null) return null;
  const first = splitTop(params, /[,]/)[0] ?? '';
  if (!first) return [];
  // Split "pattern: Type" at the top-level colon.
  let pattern = first;
  let type = '';
  if (first.startsWith('{')) {
    const body = balanced(first, 0);
    if (body !== null) {
      pattern = first.slice(0, body.length + 2);
      type = first.slice(body.length + 2).replace(/^\s*:\s*/, '');
    }
  } else {
    const i = first.indexOf(':');
    if (i > 0) {
      pattern = first.slice(0, i).trim();
      type = first.slice(i + 1).trim();
    }
  }
  let members: DeclaredProp[] = [];
  if (type.startsWith('{')) members = typeMembers(balanced(type, 0) ?? '');
  else if (/^[A-Z]\w*$/.test(type)) members = typeMembers(namedType(src, type) ?? '');
  if (pattern.startsWith('{')) {
    const names = patternNames(balanced(pattern, 0) ?? '');
    if (!members.length) return names.map((n) => ({ name: n.name, optional: n.hasDefault, callback: isCallback(n.name) }));
    // Defaults in the pattern make a member optional in practice.
    return members.map((p) => ({ ...p, optional: p.optional || names.some((n) => n.name === p.name && n.hasDefault) }));
  }
  if (members.length) return members;
  // props.x reads
  const id = /^[A-Za-z_$][\w$]*$/.test(pattern) ? pattern : 'props';
  const reads = new Set<string>();
  // const { a, b = 1 } = props
  for (const d of src.matchAll(new RegExp(`(?:const|let|var)\\s*\\{`, 'g'))) {
    const open = d.index! + d[0].length - 1;
    const body = balanced(src, open);
    if (body === null) continue;
    if (new RegExp(`^\\s*\\}\\s*=\\s*${id}\\b`).test(src.slice(open + body.length + 1))) for (const n of patternNames(body)) reads.add(n.name);
  }
  for (const r of src.matchAll(new RegExp(`\\b${id}\\.([A-Za-z_$][\\w$]*)`, 'g'))) reads.add(r[1]!);
  return [...reads].map((n) => ({ name: n, optional: true, callback: isCallback(n) }));
}

export function declaredProps(source: string, kind: SourceKind, exportName: string): DeclaredProp[] {
  let out: DeclaredProp[] | null = null;
  if (kind === 'vue') {
    const m = /defineProps\s*(<)/.exec(source) ?? /defineProps\s*\(\s*(\{|\[)/.exec(source);
    if (m) {
      const open = m.index + m[0].length - 1;
      const body = balanced(source, open) ?? '';
      if (m[1] === '<') {
        const t = body.trim();
        out = t.startsWith('{') ? typeMembers(balanced(t, 0) ?? '') : typeMembers(namedType(source, t) ?? '');
      } else if (m[1] === '[') out = [...body.matchAll(/['"]([\w-]+)['"]/g)].map((x) => ({ name: x[1]!, optional: true, callback: false }));
      else out = splitTop(body, /[,]/).map((p) => /^['"]?([\w$]+)/.exec(p)?.[1]).filter((x): x is string => !!x).map((n) => ({ name: n, optional: true, callback: false }));
      // withDefaults(...) makes those optional
      const wd = /withDefaults\s*\(\s*defineProps[\s\S]*?\)\s*,\s*\{/.exec(source);
      if (wd) {
        const defaults = splitTop(balanced(source, wd.index + wd[0].length - 1) ?? '', /[,]/).map((p) => /^['"]?([\w$]+)/.exec(p)?.[1]);
        out = out.map((p) => (defaults.includes(p.name) ? { ...p, optional: true } : p));
      }
    }
  } else if (kind === 'svelte') {
    const m = /let\s*\{/.exec(source);
    if (m && /\$props\(\)/.test(source.slice(m.index, m.index + 2000))) {
      const body = balanced(source, m.index + m[0].length - 1) ?? '';
      const after = source.slice(m.index + m[0].length + body.length, m.index + m[0].length + body.length + 1000);
      const t = /^\s*\}\s*:\s*(\{)/.exec(after);
      const members = t ? typeMembers(balanced(after, after.indexOf('{', 1)) ?? '') : [];
      const names = patternNames(body);
      out = members.length
        ? members.map((p) => ({ ...p, optional: p.optional || names.some((n) => n.name === p.name && n.hasDefault) }))
        : names.map((n) => ({ name: n.name, optional: n.hasDefault, callback: isCallback(n.name) }));
    } else {
      out = [...source.matchAll(/export\s+let\s+(\w+)(\s*=)?/g)].map((x) => ({ name: x[1]!, optional: !!x[2], callback: isCallback(x[1]!) }));
    }
  } else if (kind === 'angular') {
    out = [];
    for (const x of source.matchAll(/(\w+)\s*=\s*input(\.required)?\s*(?:<[^>]*>)?\(/g)) out.push({ name: x[1]!, optional: !x[2], callback: false });
    for (const x of source.matchAll(/(\w+)\s*=\s*model(\.required)?\s*(?:<[^>]*>)?\(/g)) out.push({ name: x[1]!, optional: !x[2], callback: false });
    for (const x of source.matchAll(/@Input\(\s*(?:['"](\w+)['"])?[^)]*\)\s*(\w+)/g)) out.push({ name: x[1] ?? x[2]!, optional: true, callback: false });
  } else if (kind === 'react' || kind === 'solid') {
    out = functionProps(source, exportName);
  }
  return (out ?? []).filter((p) => p.name !== 'children' && p.name !== 'key' && p.name !== 'ref');
}

/** A sample JSON value for a declared type (for starter scenarios). */
export function sampleValue(p: DeclaredProp): unknown {
  if (p.callback) return { $spy: p.name };
  const t = (p.type ?? '').trim();
  const lit = /^['"]([^'"]*)['"]/.exec(t);
  if (lit) return lit[1];
  if (/^string\b/.test(t)) return p.name;
  if (/^number\b/.test(t)) return 1;
  if (/^boolean\b/.test(t)) return false;
  if (/\[\]$/.test(t) || /^Array</.test(t)) return /string/.test(t) ? ['a', 'b'] : /number/.test(t) ? [1, 2] : [];
  if (t.startsWith('{')) return {};
  return null;
}

// ------------------------------------------------------------ type-checker resolution

const resolvedCache = new Map<string, { props: DeclaredProp[]; known: boolean }>();

/**
 * Props of the exported component, resolved through the TypeScript checker for
 * React/Solid (imported and aliased prop types, `React.FC<P>`, `memo`, `forwardRef`,
 * `const { a } = props`), falling back to the pattern reader. `known` is false when
 * the props could not be determined (an untyped `props` with no readable use).
 */
export function declaredPropsResolved(source: string, kind: SourceKind, exportName: string, file: string): { props: DeclaredProp[]; known: boolean } {
  const pattern = declaredProps(source, kind, exportName);
  if (kind !== 'react' && kind !== 'solid') return { props: pattern, known: true };
  const key = `${file}\0${exportName}\0${source.length}\0${source.slice(0, 200)}`;
  const hit = resolvedCache.get(key);
  if (hit) return hit;
  let out: { props: DeclaredProp[]; known: boolean };
  try {
    out = viaChecker(file, exportName) ?? { props: pattern, known: pattern.length > 0 || noParam(source, exportName) };
  } catch {
    out = { props: pattern, known: pattern.length > 0 };
  }
  // Names the checker could not type (untyped props) but the body destructures or reads.
  if (out.known) {
    const names = new Set(out.props.map((p) => p.name));
    for (const p of pattern) if (!names.has(p.name)) out.props.push(p);
  }
  out.props = out.props.filter((p) => p.name !== 'children' && p.name !== 'key' && p.name !== 'ref');
  resolvedCache.set(key, out);
  return out;
}

/** True when the component visibly takes no parameter: `function X()`. */
function noParam(src: string, exportName: string): boolean {
  return new RegExp(`function\\s+${exportName}\\s*(?:<[^>]*>)?\\s*\\(\\s*\\)|${exportName}\\s*=\\s*(?:\\w+\\()?\\s*\\(\\s*\\)\\s*=>`).test(src);
}

function viaChecker(file: string, exportName: string): { props: DeclaredProp[]; known: boolean } | null {
  const program = ts.createProgram([file], {
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    skipLibCheck: true,
    noEmit: true,
    types: [],
  });
  const sf = program.getSourceFile(file);
  if (!sf) return null;
  const checker = program.getTypeChecker();
  const mod = checker.getSymbolAtLocation(sf);
  if (!mod) return null;
  let sym = checker.getExportsOfModule(mod).find((s) => s.getName() === exportName);
  if (!sym) return null;
  if (sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
  const t = checker.getTypeOfSymbolAtLocation(sym, sf);
  const sig = t.getCallSignatures()[0] ?? t.getConstructSignatures()[0];
  if (!sig) return null;
  const param = sig.getParameters()[0];
  if (!param) return { props: [], known: true };
  const pt = checker.getTypeOfSymbolAtLocation(param, sf);
  if (pt.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return null;
  const props: DeclaredProp[] = [];
  for (const p of checker.getPropertiesOfType(pt)) {
    const name = p.getName();
    const decl = p.valueDeclaration ?? p.declarations?.[0];
    // Members contributed by React's own types (key, ref, children via PropsWithChildren) are not the component's.
    if (decl && /node_modules[\\/]/.test(decl.getSourceFile().fileName)) continue;
    const pType = checker.getTypeOfSymbolAtLocation(p, sf);
    const type = checker.typeToString(pType);
    const fn = pType.getNonNullableType().getCallSignatures().length > 0;
    props.push({ name, type, optional: (p.flags & ts.SymbolFlags.Optional) !== 0, callback: isCallback(name, type) || fn });
  }
  return { props, known: true };
}

// ------------------------------------------------------------ pass-through (rest) props

const HOST_ATTR_TYPE = /\b(?:[A-Za-z]*HTMLAttributes|HTMLProps|DOMAttributes|AriaAttributes|ComponentProps(?:WithoutRef|WithRef)?|IntrinsicElements|JSX\.[A-Za-z]+|SVGAttributes|SVGProps)\b|Record\s*<\s*string\s*,\s*(?:unknown|any)\s*>|\[\s*\w+\s*:\s*string\s*\]\s*:\s*(?:unknown|any)/;

/**
 * Whether the component passes unknown props on to an element: it destructures `...rest`,
 * spreads its whole props object, or its props type extends host attributes / an open record.
 * React, Preact and Solid (props parameter) and Svelte (`...rest` in `$props()`, `$$restProps`).
 */
export function acceptsRestProps(source: string, kind: SourceKind, exportName: string): { rest: boolean; why?: string } {
  if (kind === 'svelte') {
    if (/\$\$restProps/.test(source)) return { rest: true, why: 'uses $$restProps' };
    return /\{[^}]*\.\.\.\w+\s*\}\s*(?::[^=]+)?=\s*\$props\(\)/.test(source) ? { rest: true, why: 'collects ...rest from $props()' } : { rest: false };
  }
  if (kind !== 'react' && kind !== 'preact' && kind !== 'solid') return { rest: false };
  const name = exportName === 'default' ? null : exportName;
  const re = name
    ? new RegExp(`(?:function\\s+${name}\\s*(?:<[^>]*>)?\\s*\\(|(?:const|let)\\s+${name}\\s*(?::[^=]+)?=\\s*(?:\\w+\\()?\\s*(?:async\\s*)?\\()`)
    : /export\s+default\s+function\s*\w*\s*\(/;
  const m = re.exec(source);
  if (!m) return { rest: false };
  const params = balanced(source, m.index + m[0].length - 1);
  if (params === null) return { rest: false };
  const first = splitTop(params, /[,]/)[0] ?? '';
  if (!first) return { rest: false };
  let pattern = first;
  let type = '';
  if (first.startsWith('{')) {
    const body = balanced(first, 0);
    if (body !== null) {
      pattern = first.slice(0, body.length + 2);
      type = first.slice(body.length + 2).replace(/^\s*:\s*/, '');
    }
  } else {
    const i = first.indexOf(':');
    if (i > 0) {
      pattern = first.slice(0, i).trim();
      type = first.slice(i + 1).trim();
    }
  }
  if (pattern.startsWith('{') && /(?:^|[,{\s])\.\.\.\s*[A-Za-z_$]/.test(pattern)) return { rest: true, why: 'collects ...rest from its props' };
  if (HOST_ATTR_TYPE.test(type)) return { rest: true, why: 'its props type extends host attributes or an open record' };
  if (/^[A-Z]\w*$/.test(type)) {
    const decl = new RegExp(`(?:interface\\s+${type}\\b|type\\s+${type}\\s*=)`).exec(source);
    if (decl) {
      const rest = source.slice(decl.index);
      const end = /;\s*\n|\n\s*\n|\n(?=(?:export|function|const|interface|type)\b)/.exec(rest);
      if (HOST_ATTR_TYPE.test(end ? rest.slice(0, end.index) : rest.slice(0, 600))) return { rest: true, why: `props type ${type} extends host attributes or an open record` };
    }
  }
  if (/^[A-Za-z_$][\w$]*$/.test(pattern)) {
    // `const { a, ...rootProps } = props;` in the body, then `<div {...rootProps}>`.
    const p = pattern.replace(/\$/g, '\\$');
    const m = new RegExp(`(?:const|let|var)\\s*\\{[^;]{0,400}?\\.\\.\\.\\s*([A-Za-z_$][\\w$]*)\\s*\\}\\s*=\\s*${p}\\s*[;\\n,)]`).exec(source);
    if (m) return { rest: true, why: `collects ...${m[1]} from ${pattern} in its body` };
  }
  if (/^[A-Za-z_$][\w$]*$/.test(pattern) && new RegExp(`\\{\\s*\\.\\.\\.\\s*${pattern.replace(/\$/g, '\\$')}\\s*\\}`).test(source)) return { rest: true, why: `spreads the whole ${pattern} object onto an element` };
  return { rest: false };
}
