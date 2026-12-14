import ts from 'typescript';
import type { Confidence, SourceKind } from './types.js';
import { type ImportRec, LineMap, type RawUnit, type RiskRemap, RiskSink } from './common.js';

const DIFF = 'octane docs/differences-from-react.md';
const CODEMOD = 'octane packages/codemod/README.md';
export const DOCS = {
  notImplemented: `${DIFF} § Not implemented (by design)`,
  refsAreProps: `${DIFF} § Refs are props`,
  nativeEvents: `${DIFF} § Native event objects, no synthetic event layer`,
  controlled: `${DIFF} § Controlled components, native events`,
  scheduler: `${DIFF} § Scheduler: two priorities, interruptible transitions; ${CODEMOD} (flushSync is reported, not rewritten)`,
  children: `${DIFF} § Template children and inspection; ${CODEMOD} rule descriptor-children`,
  andGuard: `${CODEMOD} § What it rewrites ({count && <X />} stays a hole: React renders 0)`,
  hookLoop: `${DIFF} § No rules of hooks (except plain JS loops)`,
  deps: `${DIFF} § Compiler-inferred hook dependencies; ${CODEMOD} rule hook-dependencies`,
  roots: `${DIFF} § Root component entry points and container ownership; ${CODEMOD} rule legacy-root`,
  r3f: `${CODEMOD} (React Three Fiber scenes move into .three.tsrx by hand)`,
  needsAttention: `${CODEMOD} § What it reports (class components, defaultProps)`,
  forwardRef: `${DIFF} § Refs are props; ${CODEMOD} rule forward-ref`,
  context: `${DIFF} § Context: direct provider component, no Provider or Consumer`,
  portal: `${DIFF} § Portal keys and component props`,
  reactCompat: `${CODEMOD} rule react-compat`,
} as const;

export type ScriptKindName = 'ts' | 'tsx' | 'js' | 'jsx';

export interface ParsedScript {
  sf: ts.SourceFile;
}

/** Parses with the TypeScript compiler (never executes). Returns an error string on syntax errors. */
export function parseScript(fileName: string, text: string, kind: ScriptKindName): ParsedScript | { error: string } {
  const scriptKind =
    kind === 'ts' ? ts.ScriptKind.TS : kind === 'tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.JSX;
  let sf: ts.SourceFile;
  try {
    sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKind);
  } catch (err) {
    return { error: `parser threw: ${(err as Error).message}` };
  }
  const diags = (sf as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? [];
  if (diags.length > 0) {
    const d = diags[0]!;
    const line = d.start !== undefined ? sf.getLineAndCharacterOfPosition(d.start).line + 1 : 0;
    return { error: `syntax error at line ${line}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}` };
  }
  return { sf };
}

export function collectImports(sf: ts.SourceFile, lineOffset = 0): ImportRec[] {
  const out: ImportRec[] = [];
  const line = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 + lineOffset;
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const rec: ImportRec = { module: st.moduleSpecifier.text, names: [], locals: new Map(), line: line(st) };
      const clause = st.importClause;
      if (clause?.name) {
        rec.names.push('default');
        rec.locals.set(clause.name.text, 'default');
      }
      const nb = clause?.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) {
        rec.names.push('*');
        rec.locals.set(nb.name.text, '*');
      } else if (nb) {
        for (const el of nb.elements) {
          const imported = (el.propertyName ?? el.name).text;
          rec.names.push(imported);
          rec.locals.set(el.name.text, imported);
        }
      }
      out.push(rec);
    } else if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
      const names: string[] = [];
      const ec = st.exportClause;
      if (!ec || ts.isNamespaceExport(ec)) names.push('*');
      else for (const el of ec.elements) names.push((el.propertyName ?? el.name).text);
      out.push({ module: st.moduleSpecifier.text, names, locals: new Map(), line: line(st) });
    }
  }
  // dynamic import('./X') (lazy loading) and require('./X')
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && n.arguments.length >= 1 && ts.isStringLiteral(n.arguments[0]!)) {
      const isImport = n.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(n.expression) && n.expression.text === 'require';
      if (isImport || isRequire)
        out.push({ module: (n.arguments[0] as ts.StringLiteral).text, names: ['*'], locals: new Map(), line: line(n) });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

function hasJsx(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

function hasCreateElement(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(n)) {
      const c = n.expression;
      const name = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : '';
      if (name === 'createElement' || name === 'h') {
        found = true;
        return;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

export function fileHasJsx(sf: ts.SourceFile): boolean {
  return hasJsx(sf);
}

function calleeName(e: ts.Expression): { base?: string; name: string } {
  if (ts.isIdentifier(e)) return { name: e.text };
  if (ts.isPropertyAccessExpression(e)) {
    const base = ts.isIdentifier(e.expression) ? e.expression.text : undefined;
    return base === undefined ? { name: e.name.text } : { base, name: e.name.text };
  }
  return { name: '' };
}

function decoratorsOf(node: ts.Node): ts.Decorator[] {
  return ts.canHaveDecorators(node) ? [...(ts.getDecorators(node) ?? [])] : [];
}

function decoratorCall(dec: ts.Decorator): { name: string; arg?: ts.ObjectLiteralExpression } {
  const e = dec.expression;
  if (ts.isCallExpression(e)) {
    const { name } = calleeName(e.expression);
    const a = e.arguments[0];
    return a && ts.isObjectLiteralExpression(a) ? { name, arg: a } : { name };
  }
  return { name: calleeName(e).name };
}

function prop(obj: ts.ObjectLiteralExpression, key: string): ts.Expression | undefined {
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === key)
      return p.initializer;
  }
  return undefined;
}

function stringValue(e: ts.Expression | undefined): string | undefined {
  if (!e) return undefined;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isTemplateExpression(e)) return e.getText().slice(1, -1);
  return undefined;
}

export interface AngularMeta {
  className: string;
  selector?: string;
  standalone?: boolean;
  template?: { text: string; offset: number };
  templateUrl?: string;
  styleUrls: string[];
  onPush: boolean;
  start: number;
  end: number;
  line: number;
}

interface ExportInfo {
  /** local name -> exported names */
  byLocal: Map<string, string[]>;
  /** anonymous `export default <expr>` */
  anonymousDefault?: ts.Expression | ts.FunctionDeclaration | ts.ClassDeclaration;
}

function hasModifier(n: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === kind);
}

function collectExports(sf: ts.SourceFile): ExportInfo {
  const byLocal = new Map<string, string[]>();
  const add = (local: string, exported: string) => {
    const arr = byLocal.get(local) ?? [];
    if (!arr.includes(exported)) arr.push(exported);
    byLocal.set(local, arr);
  };
  const info: ExportInfo = { byLocal };
  for (const st of sf.statements) {
    const exported = hasModifier(st, ts.SyntaxKind.ExportKeyword);
    const isDefault = hasModifier(st, ts.SyntaxKind.DefaultKeyword);
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && exported) {
      if (st.name) add(st.name.text, isDefault ? 'default' : st.name.text);
      else if (isDefault) info.anonymousDefault = st;
    } else if (ts.isVariableStatement(st) && exported) {
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) add(d.name.text, d.name.text);
    } else if (ts.isExportAssignment(st) && !st.isExportEquals) {
      if (ts.isIdentifier(st.expression)) add(st.expression.text, 'default');
      else info.anonymousDefault = st.expression;
    } else if (ts.isExportDeclaration(st) && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause)) {
      for (const el of st.exportClause.elements) add((el.propertyName ?? el.name).text, el.name.text);
    }
  }
  return info;
}

type Decl = ts.FunctionDeclaration | ts.ClassDeclaration | ts.VariableDeclaration;

function localDecls(sf: ts.SourceFile): Map<string, Decl> {
  const m = new Map<string, Decl>();
  for (const st of sf.statements) {
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) m.set(st.name.text, st);
    else if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) m.set(d.name.text, d);
  }
  return m;
}

function unwrapParens(e: ts.Expression): ts.Expression {
  let x = e;
  while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isSatisfiesExpression(x)) x = x.expression;
  return x;
}

const WRAPPERS = new Set(['memo', 'forwardRef', 'observer', 'lazy']);

function reactBase(cls: ts.ClassLikeDeclaration): boolean {
  for (const h of cls.heritageClauses ?? []) {
    if (h.token !== ts.SyntaxKind.ExtendsKeyword) continue;
    for (const t of h.types) {
      const txt = t.expression.getText();
      if (/^(React\.)?(Pure)?Component$/.test(txt)) return true;
    }
  }
  return false;
}

function extendsName(cls: ts.ClassLikeDeclaration): string | undefined {
  for (const h of cls.heritageClauses ?? []) {
    if (h.token === ts.SyntaxKind.ExtendsKeyword && h.types[0]) return h.types[0].expression.getText();
  }
  return undefined;
}

/** Is this expression/declaration a JSX component (React or Solid)? Returns kind or null. */
function jsxComponentKind(node: ts.Node, name: string, isDefault: boolean, react: boolean): string | null {
  const nameOk = isDefault || /^[A-Z]/.test(name);
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
    if (!nameOk || !node.body) return null;
    return hasJsx(node) || (react && hasCreateElement(node)) ? 'function' : null;
  }
  if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
    return react && reactBase(node) ? 'class' : null;
  }
  if (ts.isVariableDeclaration(node)) {
    return node.initializer ? jsxComponentKind(unwrapParens(node.initializer), name, isDefault, react) : null;
  }
  if (ts.isCallExpression(node)) {
    const { name: callee } = calleeName(node.expression);
    if (react && WRAPPERS.has(callee) && callee !== 'lazy') {
      const inner = node.arguments[0];
      if (!inner) return null;
      const u = unwrapParens(inner);
      if (ts.isIdentifier(u)) return nameOk ? callee : null;
      const k = jsxComponentKind(u, name || 'Default', true, react);
      return k ? callee : null;
    }
    return null;
  }
  return null;
}

function lineOf(sf: ts.SourceFile, n: ts.Node, lineOffset: number): number {
  return sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 + lineOffset;
}

export interface ScriptUnitsInput {
  sf: ts.SourceFile;
  source: SourceKind;
  lineOffset: number;
  /** Absolute offset of the script inside the file (SFC scripts). */
  offsetBase: number;
}

/** Finds units in a TS/JS file for react, solid, vue (defineComponent), angular, vanilla. */
export function findScriptUnits(input: ScriptUnitsInput): { units: RawUnit[]; angular: AngularMeta[]; ngDeclared: string[] } {
  const { sf, source, lineOffset, offsetBase } = input;
  const exps = collectExports(sf);
  const decls = localDecls(sf);
  const units: RawUnit[] = [];
  const angular: AngularMeta[] = [];
  const ngDeclared: string[] = [];
  const mk = (exp: string, local: string, node: ts.Node, kind: string, confidence: Confidence, selector?: string): RawUnit => {
    const u: RawUnit = {
      export: exp,
      local,
      source,
      line: lineOf(sf, node, lineOffset),
      confidence,
      kind,
      start: node.getStart(sf) + offsetBase,
      end: node.getEnd() + offsetBase,
      risks: [],
    };
    if (selector) u.selector = selector;
    return u;
  };

  if (source === 'react' || source === 'preact' || source === 'solid' || source === 'solid2') {
    const react = source === 'react' || source === 'preact';
    for (const [local, exported] of exps.byLocal) {
      const d = decls.get(local);
      if (!d) continue;
      for (const exp of exported) {
        const kind = jsxComponentKind(d, local, exp === 'default', react);
        if (kind) units.push(mk(exp, local, ts.isVariableDeclaration(d) ? d.parent.parent : d, kind, 'high'));
      }
    }
    const anon = exps.anonymousDefault;
    if (anon) {
      const kind = jsxComponentKind(ts.isExpression(anon) ? unwrapParens(anon) : anon, '', true, react);
      if (kind) units.push(mk('default', '', anon, kind, 'high'));
    }
  }

  if (source === 'vue') {
    const isDefine = (e: ts.Expression | undefined) => {
      if (!e) return false;
      const u = unwrapParens(e);
      return ts.isCallExpression(u) && calleeName(u.expression).name === 'defineComponent';
    };
    for (const [local, exported] of exps.byLocal) {
      const d = decls.get(local);
      if (d && ts.isVariableDeclaration(d) && isDefine(d.initializer))
        for (const exp of exported) units.push(mk(exp, local, d.parent.parent, 'defineComponent', 'high'));
    }
    const anon = exps.anonymousDefault;
    if (anon && ts.isExpression(anon) && isDefine(anon)) units.push(mk('default', '', anon, 'defineComponent', 'high'));
  }

  if (source === 'angular') {
    const visitClass = (cls: ts.ClassDeclaration) => {
      for (const dec of decoratorsOf(cls)) {
        const { name, arg } = decoratorCall(dec);
        if (name === 'NgModule' && arg) {
          const decl = prop(arg, 'declarations');
          if (decl && ts.isArrayLiteralExpression(decl))
            for (const el of decl.elements) if (ts.isIdentifier(el)) ngDeclared.push(el.text);
        }
        if (name !== 'Component' || !cls.name) continue;
        const cname = cls.name.text;
        const exported = exps.byLocal.get(cname)?.[0];
        const selector = arg ? stringValue(prop(arg, 'selector')) : undefined;
        const meta: AngularMeta = {
          className: cname,
          styleUrls: [],
          onPush: false,
          start: cls.getStart(sf) + offsetBase,
          end: cls.getEnd() + offsetBase,
          line: lineOf(sf, cls, lineOffset),
        };
        if (selector) meta.selector = selector;
        if (arg) {
          const st = prop(arg, 'standalone');
          if (st && st.kind === ts.SyntaxKind.FalseKeyword) meta.standalone = false;
          if (st && st.kind === ts.SyntaxKind.TrueKeyword) meta.standalone = true;
          const tpl = prop(arg, 'template');
          const tplText = stringValue(tpl);
          if (tpl && tplText !== undefined) meta.template = { text: tplText, offset: tpl.getStart(sf) + 1 + offsetBase };
          const tu = stringValue(prop(arg, 'templateUrl'));
          if (tu) meta.templateUrl = tu;
          const su = stringValue(prop(arg, 'styleUrl'));
          if (su) meta.styleUrls.push(su);
          const sus = prop(arg, 'styleUrls');
          if (sus && ts.isArrayLiteralExpression(sus))
            for (const el of sus.elements) {
              const s = stringValue(el);
              if (s) meta.styleUrls.push(s);
            }
          const cd = prop(arg, 'changeDetection');
          if (cd && /OnPush/.test(cd.getText())) meta.onPush = true;
        }
        angular.push(meta);
        units.push(mk(exported ?? cname, cname, cls, exported ? 'component' : 'component (not exported)', exported ? 'high' : 'medium', selector));
      }
    };
    for (const st of sf.statements) if (ts.isClassDeclaration(st)) visitClass(st);
  }

  if (source === 'vanilla') {
    const seen = new Set<string>();
    // customElements.define('tag', X)
    const defined = new Map<string, string>(); // local -> tag
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) {
        const c = n.expression;
        if (ts.isPropertyAccessExpression(c) && c.name.text === 'define' && /(^|\.)customElements$/.test(c.expression.getText())) {
          const tag = stringValue(n.arguments[0]);
          const target = n.arguments[1] ? unwrapParens(n.arguments[1]) : undefined;
          if (tag && target && ts.isIdentifier(target)) defined.set(target.text, tag);
          else if (tag && target && ts.isClassExpression(target) && !seen.has(tag)) {
            seen.add(tag);
            units.push(mk(tag, '', target, 'custom-element', 'high', tag));
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    for (const [local, d] of decls) {
      if (seen.has(local)) continue;
      const cls = ts.isClassDeclaration(d)
        ? d
        : ts.isVariableDeclaration(d) && d.initializer && ts.isClassExpression(unwrapParens(d.initializer))
          ? (unwrapParens(d.initializer) as ts.ClassExpression)
          : undefined;
      const tag = defined.get(local);
      if (cls && (tag || /(^|\.)HTMLElement$/.test(extendsName(cls) ?? ''))) {
        seen.add(local);
        const exp = exps.byLocal.get(local)?.[0] ?? local;
        units.push(mk(exp, local, ts.isVariableDeclaration(d) ? d.parent.parent : d, 'custom-element', tag ? 'high' : 'medium', tag));
        continue;
      }
      // exported mount-shaped function: (container, props?) touching the DOM
      const exported = exps.byLocal.get(local);
      if (!exported) continue;
      const fn = ts.isFunctionDeclaration(d)
        ? d
        : ts.isVariableDeclaration(d) && d.initializer && (ts.isArrowFunction(unwrapParens(d.initializer)) || ts.isFunctionExpression(unwrapParens(d.initializer)))
          ? (unwrapParens(d.initializer) as ts.ArrowFunction | ts.FunctionExpression)
          : undefined;
      if (!fn || fn.parameters.length === 0 || fn.parameters.length > 3 || !fn.body) continue;
      const p0 = fn.parameters[0]!;
      const p0name = ts.isIdentifier(p0.name) ? p0.name.text : '';
      const p0type = p0.type?.getText() ?? '';
      const containerish =
        /^(container|el|elem|element|root|rootEl|target|host|node|mount|mountPoint|parent|wrapper)$/i.test(p0name) ||
        /\b(HTML\w*Element|Element)\b/.test(p0type);
      // a mount WRITES the DOM; a function that only reads it (querySelector, textContent) is a helper
      const domish = /\b(appendChild|append\(|prepend\(|replaceChildren|insertBefore|insertAdjacent\w*|addEventListener|createElement|createTextNode|setAttribute)\b|\.(innerHTML|innerText|textContent)\s*=[^=]|\.classList\.(add|remove|toggle)\b/.test(fn.body.getText());
      if (containerish && domish) {
        seen.add(local);
        for (const exp of exported)
          units.push(mk(exp, local, ts.isVariableDeclaration(d) ? d.parent.parent : d, 'mount', fn.parameters.length >= 2 ? 'medium' : 'low'));
      }
    }
  }
  return { units, angular, ngDeclared };
}

/* ------------------------------------------------------------------ risks */

const EFFECT_DEPS_INDEX: Record<string, number> = {
  useEffect: 1,
  useLayoutEffect: 1,
  useInsertionEffect: 1,
  useMemo: 1,
  useCallback: 1,
  useImperativeHandle: 2,
};
const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);
const BOOLEAN_NAME = /^(is|has|have|should|can|could|did|does|was|were|will|show|hide|allow|enable|use)[A-Z_]|^(open|opened|visible|hidden|enabled|disabled|loading|loaded|active|checked|selected|expanded|collapsed|ready|valid|invalid|done|busy|editing|focused|mounted|error|isOpen)$/;
const NUMBERISH_NAME = /(count|length|size|total|num|index|idx|amount|qty|quantity|number|len)$/i;

function isBooleanish(e: ts.Expression): boolean | 'name' {
  const x = unwrapParens(e);
  if (x.kind === ts.SyntaxKind.TrueKeyword || x.kind === ts.SyntaxKind.FalseKeyword) return true;
  if (ts.isPrefixUnaryExpression(x) && x.operator === ts.SyntaxKind.ExclamationToken) return true;
  if (ts.isBinaryExpression(x)) {
    const op = x.operatorToken.kind;
    if (
      op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
      op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken ||
      op === ts.SyntaxKind.LessThanToken || op === ts.SyntaxKind.GreaterThanToken ||
      op === ts.SyntaxKind.LessThanEqualsToken || op === ts.SyntaxKind.GreaterThanEqualsToken ||
      op === ts.SyntaxKind.InstanceOfKeyword || op === ts.SyntaxKind.InKeyword
    )
      return true;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
      const l = isBooleanish(x.left);
      const r = isBooleanish(x.right);
      return l === true && r === true ? true : l !== false && r !== false ? 'name' : false;
    }
  }
  if (ts.isCallExpression(x)) {
    const n = calleeName(x.expression).name;
    if (n === 'Boolean' || n === 'isArray' || n === 'some' || n === 'every' || n === 'includes' || n === 'has' || BOOLEAN_NAME.test(n)) return true;
  }
  const leaf = ts.isIdentifier(x) ? x.text : ts.isPropertyAccessExpression(x) ? x.name.text : '';
  if (leaf && BOOLEAN_NAME.test(leaf)) return 'name';
  return false;
}

function isJsxValue(e: ts.Expression): boolean {
  const x = unwrapParens(e);
  return ts.isJsxElement(x) || ts.isJsxSelfClosingElement(x) || ts.isJsxFragment(x);
}

function jsxAttr(attrs: ts.JsxAttributes, name: string): ts.JsxAttribute | undefined {
  for (const a of attrs.properties) if (ts.isJsxAttribute(a) && a.name.getText() === name) return a;
  return undefined;
}

function isLoop(n: ts.Node): boolean {
  return ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n);
}

function isFunctionLike(n: ts.Node): boolean {
  return ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n);
}

function directives(sf: ts.SourceFile): { text: string; node: ts.Node }[] {
  const out: { text: string; node: ts.Node }[] = [];
  for (const st of sf.statements) {
    if (ts.isExpressionStatement(st) && ts.isStringLiteral(st.expression)) out.push({ text: st.expression.text, node: st });
    else break;
  }
  return out;
}

/** `onChange` on a text-entry <input>/<textarea> (null for checkboxes, selects, other tags). */
function textInputOnChange(n: ts.JsxOpeningElement | ts.JsxSelfClosingElement): { tag: string; attr: ts.JsxAttribute } | null {
  const tag = n.tagName.getText();
  const onChange = jsxAttr(n.attributes, 'onChange');
  if (!onChange || (tag !== 'textarea' && tag !== 'input')) return null;
  let textEntry = tag === 'textarea';
  if (tag === 'input') {
    const t = jsxAttr(n.attributes, 'type');
    const tv = t?.initializer && ts.isStringLiteral(t.initializer) ? t.initializer.text : t ? null : 'text';
    textEntry = tv !== null && TEXT_INPUT_TYPES.has(tv);
  }
  return textEntry ? { tag, attr: onChange } : null;
}

export function reactRisks(sf: ts.SourceFile, imports: ImportRec[], units: RawUnit[], sink: RiskSink): void {
  const fromModule = new Map<string, string>(); // local -> module
  for (const im of imports) for (const local of im.locals.keys()) fromModule.set(local, im.module);
  const pos = (n: ts.Node) => n.getStart(sf);

  for (const d of directives(sf)) {
    if (d.text === 'use server')
      sink.add('react-server-component', 'blocker', '"use server" module: Server Functions/RSC are not implemented in Octane; keep this on the server side or rewrite as a client call.', pos(d.node), DOCS.notImplemented);
    if (d.text === 'use client')
      sink.add('react-use-client', 'info', '"use client" directive: Octane has no Server Components, so the boundary marker is inert; drop it in the port.', pos(d.node), DOCS.notImplemented);
  }
  for (const im of imports) {
    if (im.module === '@react-three/fiber' || im.module.startsWith('@react-three/fiber/'))
      sink.add('react-three-fiber', 'high', 'React Three Fiber scene: the codemod does not move it; port it by hand into a .three.tsrx module with @octanejs/three.', offsetOfLine(sf, im.line), DOCS.r3f);
  }
  for (const u of units) {
    if (u.kind === 'class')
      sink.add('react-class-component', 'blocker', 'Class component: Octane does not implement class components; rewrite as a function component (state -> useState, lifecycles -> effects, error boundaries -> @try/@catch).', u.start - sink.offsetBase, DOCS.notImplemented);
  }

  const visit = (n: ts.Node, loopDepth: number): void => {
    if (isFunctionLike(n)) {
      if (hasModifier(n, ts.SyntaxKind.AsyncKeyword) && hasJsx(n)) {
        const name = (n as ts.FunctionDeclaration).name?.text ?? '';
        const isUnit = units.some((u) => u.start - sink.offsetBase === n.getStart(sf) || (name && u.local === name));
        if (isUnit || /^[A-Z]/.test(name))
          sink.add('react-server-component', 'blocker', 'async component returning JSX is a Server Component pattern; Octane has no RSC. Move data loading into use()/a resource and render a client component.', pos(n), DOCS.notImplemented);
      }
      ts.forEachChild(n, (c) => visit(c, 0));
      return;
    }
    if ((ts.isClassDeclaration(n) || ts.isClassExpression(n)) && reactBase(n) && !units.some((u) => u.start - sink.offsetBase === n.getStart(sf)))
      sink.add('react-class-component', 'blocker', 'Class component (internal): Octane does not implement class components.', pos(n), DOCS.notImplemented);

    if (ts.isCallExpression(n)) {
      const { base, name } = calleeName(n.expression);
      const mod = fromModule.get(base ?? name);
      if (name === 'flushSync')
        sink.add('react-flush-sync', 'high', 'flushSync: Octane commits synchronously but leaves the commit\'s useEffect callbacks queued, where React runs them before returning; code reading effect results right after flushSync diverges.', pos(n), DOCS.scheduler);
      if ((base === 'Children' || (base === 'React' && name === 'Children')) || (name === 'cloneElement' && (!base || base === 'React')) || (name === 'isValidElement' && (!base || base === 'React')))
        sink.add('react-children-inspection', 'medium', `${base ? base + '.' : ''}${name}: template children arrive as compiled render bodies that cannot be inspected; the port needs descriptorChildren(...) (the codemod adds it when it can prove the use).`, pos(n), DOCS.children);
      if (ts.isPropertyAccessExpression(n.expression) && ts.isPropertyAccessExpression(n.expression.expression) && n.expression.expression.name.text === 'Children')
        sink.add('react-children-inspection', 'medium', `React.Children.${name}: template children cannot be inspected without descriptorChildren(...).`, pos(n), DOCS.children);
      if ((name === 'render' || name === 'hydrate' || name === 'unmountComponentAtNode') && ((base && /^ReactDOM$/i.test(base)) || (!base && mod === 'react-dom') || (base && fromModule.get(base) === 'react-dom')))
        sink.add('react-legacy-root', 'high', `Legacy ReactDOM.${name}: Octane has no legacy roots; use createRoot(container).render(Component, props).`, pos(n), DOCS.roots);
      if (name === 'persist' && n.arguments.length === 0 && ts.isPropertyAccessExpression(n.expression) && /^(e|ev|evt|event|\w*Event)$/i.test(n.expression.expression.getText()))
        sink.add('react-synthetic-event', 'medium', 'event.persist(): Octane passes native events; there is no synthetic event pool or persist().', pos(n), DOCS.nativeEvents);
      if (/^use[A-Z0-9]/.test(name) && name !== 'useContext' && loopDepth > 0)
        sink.add('react-hook-in-loop', 'high', `${name}() inside a plain JS loop: a compile error in Octane (every iteration would share one slot); move the body into a child component or a keyed @for.`, pos(n), DOCS.hookLoop);
      const depIdx = EFFECT_DEPS_INDEX[name];
      if (depIdx !== undefined && (!base || base === 'React') && n.arguments.length > 0 && n.arguments.length <= depIdx)
        sink.add('react-hook-no-deps', 'medium', `${name} with no dependency array: React reruns it every render; Octane infers dependencies from what the callback reads, so it reruns only when those change. Port as ${name}(fn, null) to keep "every render", or confirm the inferred set.`, pos(n), DOCS.deps);
      if (name === 'forwardRef' && (!base || base === 'React'))
        sink.add('react-forward-ref', 'medium', 'forwardRef: not implemented in Octane; refs are ordinary props ({ ref, ...props }). The codemod rewrites the simple shape.', pos(n), DOCS.forwardRef);
    }
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'nativeEvent')
      sink.add('react-synthetic-event', 'medium', 'event.nativeEvent: Octane handlers already receive the native event; there is no nativeEvent wrapper.', pos(n), DOCS.nativeEvents);
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(n.left) && n.left.name.text === 'defaultProps')
      sink.add('react-default-props', 'medium', 'defaultProps: no automatic rewrite; listed by the codemod under Needs attention. Move defaults into parameter defaults.', pos(n), DOCS.needsAttention);
    if (ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) {
      const hit = textInputOnChange(n);
      if (hit)
        sink.add('react-text-onchange', 'high', `onChange on a text <${hit.tag}>: Octane uses native events, so change fires on blur/commit, not per keystroke; use onInput.`, pos(hit.attr), DOCS.controlled);
    }
    if (ts.isJsxExpression(n) && n.expression && ts.isBinaryExpression(n.expression) && n.expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && isJsxValue(n.expression.right)) {
      const guard = n.expression.left;
      let b = isBooleanish(guard);
      // `items && items.length > 0 && <X/>`: a chain that ends in a provable boolean test yields false or a nullish/object
      // operand, which renders nothing; only a numeric-looking operand can leave a 0 behind.
      if (b === false && ts.isBinaryExpression(unwrapParens(guard)) && (unwrapParens(guard) as ts.BinaryExpression).operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        const ops: ts.Expression[] = [];
        const flat = (e: ts.Expression): void => {
          const x = unwrapParens(e);
          if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
            flat(x.left);
            flat(x.right);
          } else ops.push(x);
        };
        flat(guard);
        if (isBooleanish(ops[ops.length - 1]!) === true && !ops.some((o) => NUMBERISH_NAME.test(o.getText().replace(/[()?]/g, '')))) b = true;
      }
      if (b === false) {
        const g = guard.getText();
        const numberish = NUMBERISH_NAME.test(g.replace(/[()?]/g, ''));
        sink.add('react-and-guard', numberish ? 'medium' : 'info', `{${g.length > 40 ? g.slice(0, 40) + '…' : g} && <…/>}: guard is not provably boolean; React renders a falsy value such as 0 or "" here, so the codemod keeps it as a hole instead of @if. ${numberish ? 'Looks numeric: likely renders 0.' : 'Check its type.'}`, pos(n), DOCS.andGuard);
      }
    }
    ts.forEachChild(n, (c) => visit(c, loopDepth + (isLoop(n) ? 1 : 0)));
  };
  visit(sf, 0);
}

function offsetOfLine(sf: ts.SourceFile, line: number): number {
  try {
    return sf.getPositionOfLineAndCharacter(Math.max(0, line - 1), 0);
  } catch {
    return 0;
  }
}

export function solidRisks(sf: ts.SourceFile, imports: ImportRec[], units: RawUnit[], sink: RiskSink): void {
  const pos = (n: ts.Node) => n.getStart(sf);
  for (const im of imports)
    if (im.module === 'solid-js/store')
      sink.add('solid-store', 'medium', 'solid-js/store: nested fine-grained stores have no hooks equivalent; port to useReducer/immutable updates or a store binding (@octanejs/zustand, valtio, ...).', offsetOfLine(sf, im.line));
  const unitStarts = new Set(units.map((u) => u.start - sink.offsetBase));
  const firstFn = (n: ts.Node): ts.SignatureDeclarationBase | undefined => {
    if (ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n)) return n;
    if (ts.isVariableStatement(n)) {
      const init = n.declarationList.declarations[0]?.initializer;
      return init ? firstFn(unwrapParens(init)) : undefined;
    }
    return undefined;
  };
  const visit = (n: ts.Node): void => {
    if (unitStarts.has(n.getStart(sf))) {
      const fn = firstFn(n);
      const p0 = fn?.parameters[0];
      if (p0 && ts.isObjectBindingPattern(p0.name))
        sink.add('solid-props-destructure', 'medium', 'Props destructured in the parameter list: in Solid this reads each prop once (not reactive), so the original never sees prop updates; a hooks port would. Record behavior with prop changes before porting.', pos(p0));
    }
    if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer && ts.isIdentifier(n.initializer) && n.initializer.text === 'props')
      sink.add('solid-props-destructure', 'medium', '`const { … } = props`: non-reactive in Solid; the port re-reads props each render, which changes behavior on prop updates.', pos(n));
    if (ts.isCallExpression(n)) {
      const name = calleeName(n.expression).name;
      if (name === 'createResource')
        sink.add('solid-resource', 'medium', 'createResource: async source with loading/error/refetch state; port to use() with Suspense (@try/@pending) or a data binding (@octanejs/tanstack-query, swr).', pos(n));
      if (name === 'onCleanup')
        sink.add('solid-on-cleanup', 'medium', 'onCleanup: scoped to the owning computation, not the component; map each to the cleanup of the effect it belongs to.', pos(n));
      if (name === 'createStore' || name === 'createMutable')
        sink.add('solid-store', 'medium', `${name}: proxy store with path setters; port to immutable state or a store binding.`, pos(n));
    }
    if (ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) {
      const tag = n.tagName.getText();
      if (tag === 'Index')
        sink.add('solid-control-flow', 'medium', '<Index>: rows are keyed by position and items are signals; a hooks port with keyed rows changes which DOM nodes survive reorders. Use positional keys to match.', pos(n));
      else if (tag === 'For' || tag === 'Show' || tag === 'Switch' || tag === 'Dynamic')
        sink.add('solid-control-flow', 'medium', `<${tag}>: Solid control flow (For keys by reference, Show/Switch create their own scopes); map to @for with an explicit key / @if, and check DOM identity across updates.`, pos(n));
      for (const a of n.attributes.properties)
        if (ts.isJsxAttribute(a) && ts.isJsxNamespacedName(a.name) && a.name.namespace.text === 'use')
          sink.add('solid-directive', 'high', `use:${a.name.name.text} directive: no hooks equivalent; rewrite as a ref callback with an effect.`, pos(a));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}

const LIFECYCLE = /^ng(OnInit|OnChanges|DoCheck|AfterContentInit|AfterContentChecked|AfterViewInit|AfterViewChecked|OnDestroy)$/;

export function angularClassRisks(sf: ts.SourceFile, imports: ImportRec[], sink: RiskSink): void {
  const pos = (n: ts.Node) => n.getStart(sf);
  for (const im of imports) {
    if (im.module === 'rxjs' || im.module.startsWith('rxjs/'))
      sink.add('angular-rxjs', 'medium', 'RxJS observables: subscriptions and operators need a hooks equivalent (effects + state, or @octanejs/rxjs).', offsetOfLine(sf, im.line));
    if (im.module === '@angular/forms')
      sink.add('angular-forms', 'medium', '@angular/forms (FormsModule/ReactiveFormsModule): two-way and form-control state must become controlled inputs (onInput) or a form binding (@octanejs/hook-form, tanstack-form).', offsetOfLine(sf, im.line), DOCS.controlled);
  }
  const visit = (n: ts.Node): void => {
    if (ts.isClassDeclaration(n)) {
      for (const dec of decoratorsOf(n))
        if (decoratorCall(dec).name === 'Directive')
          sink.add('angular-custom-directive', 'high', 'Custom @Directive in this file: attribute directives have no hooks counterpart; rewrite as a ref-callback hook or wrapper component.', pos(n));
      const hooks: string[] = [];
      for (const m of n.members) {
        if (ts.isConstructorDeclaration(m) && m.parameters.length > 0)
          sink.add('angular-di', 'medium', `Constructor injection (${m.parameters.length} dependencies): DI services must become context, props, or module imports.`, pos(m), DOCS.context);
        if (ts.isMethodDeclaration(m) && m.name && ts.isIdentifier(m.name) && LIFECYCLE.test(m.name.text)) hooks.push(m.name.text);
        for (const dec of decoratorsOf(m)) {
          const dn = decoratorCall(dec).name;
          if (dn === 'ViewChild' || dn === 'ViewChildren')
            sink.add('angular-view-child', 'medium', `@${dn}: template queries become refs passed as props.`, pos(dec), DOCS.refsAreProps);
          if (dn === 'ContentChild' || dn === 'ContentChildren')
            sink.add('angular-content-child', 'high', `@${dn}: querying projected content has no direct equivalent; children are opaque render bodies.`, pos(dec), DOCS.children);
        }
      }
      if (hooks.length)
        sink.add('angular-lifecycle', 'medium', `Lifecycle hooks ${hooks.join(', ')}: map each to effects with explicit dependencies; ngOnChanges/ngDoCheck have no 1:1 equivalent.`, pos(n));
    }
    if (ts.isCallExpression(n)) {
      const name = calleeName(n.expression).name;
      if (name === 'inject' && n.arguments.length >= 1)
        sink.add('angular-di', 'medium', 'inject(): DI services must become context, props, or module imports.', pos(n), DOCS.context);
      if (name === 'viewChild' || name === 'viewChildren')
        sink.add('angular-view-child', 'medium', `${name}(): template queries become refs.`, pos(n), DOCS.refsAreProps);
      if (name === 'contentChild' || name === 'contentChildren')
        sink.add('angular-content-child', 'high', `${name}(): querying projected content has no direct equivalent.`, pos(n), DOCS.children);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}

export function vanillaRisks(sf: ts.SourceFile, sink: RiskSink): void {
  const pos = (n: ts.Node) => n.getStart(sf);
  for (const st of sf.statements) {
    if (ts.isVariableStatement(st)) {
      const flags = st.declarationList.flags;
      const mutable = !(flags & ts.NodeFlags.Const);
      const collection = st.declarationList.declarations.some(
        (d) => d.initializer && /^new (Map|Set|WeakMap)\b/.test(d.initializer.getText()),
      );
      if (mutable || collection)
        sink.add('vanilla-module-state', 'medium', `Module-level ${mutable ? 'mutable binding' : 'collection'} (${st.declarationList.declarations.map((d) => d.name.getText()).join(', ')}): shared by every instance; a component port makes it per-instance unless moved to context or a store.`, pos(st));
    }
  }
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) {
      const obj = n.expression.text;
      const name = n.name.text;
      if (obj === 'document' && /^(body|head|documentElement|querySelector|querySelectorAll|getElementById|getElementsByClassName|getElementsByTagName|getElementsByName|title)$/.test(name))
        sink.add('vanilla-global-dom', 'high', `document.${name}: reaches DOM outside the component root; an Octane component owns only its subtree (use a portal or an effect with cleanup).`, pos(n), DOCS.portal);
      if ((obj === 'window' || obj === 'document' || obj === 'globalThis') && name === 'addEventListener')
        sink.add('vanilla-global-listener', 'high', `${obj}.addEventListener: global listener; port it to an effect with a matching removeEventListener cleanup, or it leaks across mounts.`, pos(n));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}

/* ------------------------------------------------------------ preact */

const PREACT_SHARED = new Set(['react-class-component', 'react-default-props', 'react-children-inspection', 'react-hook-in-loop', 'react-hook-no-deps', 'react-forward-ref', 'react-and-guard']);

/** Which React detectors run unchanged on Preact code (as `preact-*`); the React-only ones (RSC, legacy roots, flushSync, synthetic events, text onChange) are dropped. */
export const preactRemap: RiskRemap = (code) => (PREACT_SHARED.has(code) ? { code: code.replace(/^react-/, 'preact-') } : null);

const FILTER_METHODS = new Set(['slice', 'substring', 'substr', 'replace', 'replaceAll', 'filter', 'trim', 'trimStart', 'trimEnd', 'toUpperCase', 'toLowerCase', 'normalize']);

function fnBodyHasEarlyExit(stmt: ts.Statement): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found || isFunctionLike(n)) return;
    if (ts.isReturnStatement(n)) found = true;
    else ts.forEachChild(n, visit);
  };
  visit(stmt);
  return found;
}

/** Is `call` (inside `fn`) reached only on some paths: an if/else branch, a ternary arm, the right side of &&, ||, ??, a switch case? */
function isConditionalIn(call: ts.Node, fn: ts.Node): boolean {
  let child: ts.Node = call;
  for (let p = call.parent; p && p !== fn; child = p, p = p.parent) {
    if (ts.isIfStatement(p) && child !== p.expression) return true;
    if (ts.isConditionalExpression(p) && child !== p.condition) return true;
    if (ts.isBinaryExpression(p) && child === p.right && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(p.operatorToken.kind)) return true;
    if (ts.isCaseClause(p) || ts.isDefaultClause(p)) return true;
  }
  return false;
}

function isFilteredValue(arg: ts.Expression | undefined): boolean {
  if (!arg) return false;
  let hit = false;
  const visit = (n: ts.Node): void => {
    if (hit) return;
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && FILTER_METHODS.has(n.expression.name.text) && /\bvalue\b/.test(n.expression.expression.getText())) hit = true;
    else ts.forEachChild(n, visit);
  };
  visit(arg);
  return hit;
}

/**
 * preact-controlled-reject: a controlled <input>/<textarea> (has `value`) whose onInput/onChange handler calls the
 * state setter only on some paths, or with a filtered/sliced value. Preact leaves the rejected text in the field;
 * React and Octane re-render the field with the state value (it snaps back).
 */
export function preactControlledReject(sf: ts.SourceFile, sink: RiskSink): void {
  const stateOf = new Map<string, string>(); // setter -> state variable
  const fns = new Map<string, ts.SignatureDeclarationBase>();
  const collect = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n)) {
      if (ts.isArrayBindingPattern(n.name) && n.initializer && ts.isCallExpression(n.initializer) && calleeName(n.initializer.expression).name === 'useState') {
        const [a, b] = n.name.elements;
        if (a && b && ts.isBindingElement(a) && ts.isBindingElement(b) && ts.isIdentifier(a.name) && ts.isIdentifier(b.name)) stateOf.set(b.name.text, a.name.text);
      } else if (ts.isIdentifier(n.name) && n.initializer) {
        const init = unwrapParens(n.initializer);
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) fns.set(n.name.text, init);
      }
    } else if (ts.isFunctionDeclaration(n) && n.name) fns.set(n.name.text, n);
    ts.forEachChild(n, collect);
  };
  collect(sf);
  const isSetter = (name: string) => stateOf.has(name) || /^set[A-Z]\w*$/.test(name);

  const rejects = (fn: ts.SignatureDeclarationBase, valueName: string | null): boolean => {
    const body = (fn as ts.FunctionLikeDeclaration).body;
    if (!body) return false;
    // earliest early-exit statement at the top level of a block body: setters after it are conditional
    let exitEnd = Infinity;
    if (ts.isBlock(body))
      for (const st of body.statements)
        if (ts.isIfStatement(st) && !st.elseStatement && fnBodyHasEarlyExit(st.thenStatement)) {
          exitEnd = st.end;
          break;
        }
    let hit = false;
    const visit = (n: ts.Node): void => {
      if (hit) return;
      if (n !== fn && isFunctionLike(n)) return; // nested callbacks run later, not on this path
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && isSetter(n.expression.text)) {
        const state = stateOf.get(n.expression.text);
        const sameField = !valueName || !state || state === valueName;
        if (sameField && (isConditionalIn(n, fn) || n.getStart(sf) >= exitEnd || isFilteredValue(n.arguments[0]))) {
          hit = true;
          return;
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(body);
    return hit;
  };

  const visit = (n: ts.Node): void => {
    if (ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) {
      const tag = n.tagName.getText();
      const valueAttr = jsxAttr(n.attributes, 'value');
      if ((tag === 'input' || tag === 'textarea') && valueAttr) {
        const t = jsxAttr(n.attributes, 'type');
        const tv = t?.initializer && ts.isStringLiteral(t.initializer) ? t.initializer.text : t ? null : 'text';
        if (tag === 'textarea' || (tv !== null && TEXT_INPUT_TYPES.has(tv))) {
          const ve = valueAttr.initializer && ts.isJsxExpression(valueAttr.initializer) && valueAttr.initializer.expression ? unwrapParens(valueAttr.initializer.expression) : null;
          const valueName = ve && ts.isIdentifier(ve) ? ve.text : null;
          for (const evt of ['onInput', 'onChange']) {
            const a = jsxAttr(n.attributes, evt);
            if (!a?.initializer || !ts.isJsxExpression(a.initializer) || !a.initializer.expression) continue;
            const h = unwrapParens(a.initializer.expression);
            const fn = ts.isArrowFunction(h) || ts.isFunctionExpression(h) ? h : ts.isIdentifier(h) ? fns.get(h.text) : undefined;
            if (fn && rejects(fn, valueName)) {
              sink.add('preact-controlled-reject', 'high', `Controlled <${tag}> whose ${evt} handler sets state only on some paths (or with a filtered value): in Preact the rejected text stays in the field; in React and Octane the field snaps back to the state value, so a straight port behaves differently. Mirror the raw text in the port's own state (see demo/preact-lock).`, n.getStart(sf), DOCS.controlled);
              break;
            }
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}

/** preact-compat-onchange, preact-signal-in-jsx, plus the React detectors that carry over. `compat`: the file imports preact/compat or react (aliased). */
export function preactRisks(sf: ts.SourceFile, imports: ImportRec[], units: RawUnit[], sink: RiskSink, compat: boolean): void {
  const saved = sink.remap;
  sink.remap = preactRemap;
  reactRisks(sf, imports, units, sink);
  sink.remap = saved;
  const pos = (n: ts.Node) => n.getStart(sf);
  preactControlledReject(sf, sink);

  const signalFns = new Set<string>();
  for (const im of imports)
    if (im.module === '@preact/signals' || im.module.startsWith('@preact/signals/') || im.module === '@preact/signals-core')
      for (const [local, name] of im.locals) if (['signal', 'computed', 'useSignal', 'useComputed'].includes(name)) signalFns.add(local);
  const signals = new Set<string>();
  const collect = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
      const init = unwrapParens(n.initializer);
      if (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && signalFns.has(init.expression.text)) signals.add(n.name.text);
    }
    ts.forEachChild(n, collect);
  };
  if (signalFns.size) collect(sf);

  const visit = (n: ts.Node): void => {
    if (compat && (ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n))) {
      const hit = textInputOnChange(n);
      if (hit)
        sink.add('preact-compat-onchange', 'high', `onChange on a text <${hit.tag}> under preact/compat fires per keystroke, like React; Octane's onChange is the native change event (on blur/commit). Port to onInput.`, pos(hit.attr), DOCS.controlled);
    }
    if (signals.size && ts.isJsxExpression(n) && n.expression && (ts.isJsxElement(n.parent) || ts.isJsxFragment(n.parent))) {
      const e = unwrapParens(n.expression);
      const name = ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) && e.name.text === 'value' && ts.isIdentifier(e.expression) ? e.expression.text : '';
      if (name && signals.has(name))
        sink.add('preact-signal-in-jsx', 'medium', `{${e.getText()}}: a signal rendered directly updates its text node in place, without re-rendering the component; the port needs ordinary state (useState) so the text re-renders.`, pos(n));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}

/* ------------------------------------------------------------ solid 2 */

const SOLID2_NOTE = 'Solid 2 adapter is experimental: no matched compiler/runtime release is pinnable (a delegated-event key is rewritten at compile time), so a recorded original may carry adapter artifacts; review its recording.';

export const solid2Remap: RiskRemap = (code) => ({ code: code.replace(/^solid-/, 'solid2-') });

export function solid2Experimental(units: RawUnit[], sink: RiskSink): void {
  for (const u of units) sink.add('solid2-experimental', 'info', SOLID2_NOTE, u.start - sink.offsetBase);
}

/**
 * solid2-batched-writes: in one synchronous block, a signal is written (`setN(...)`) and then read (`n()`).
 * Solid 2 batches writes until flush, so the read sees the old value. A `flush()` call clears the pending writes.
 */
export function solid2BatchedWrites(sf: ts.SourceFile, imports: ImportRec[], sink: RiskSink): void {
  const creators = new Set<string>(['createSignal']);
  for (const im of imports) if (im.module === 'solid-js') for (const [local, name] of im.locals) if (name === 'createSignal') creators.add(local);
  const setterOf = new Map<string, string>(); // setter -> getter
  const collect = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isArrayBindingPattern(n.name) && n.initializer && ts.isCallExpression(n.initializer) && ts.isIdentifier(n.initializer.expression) && creators.has(n.initializer.expression.text)) {
      const [g, s] = n.name.elements;
      if (g && s && ts.isBindingElement(g) && ts.isBindingElement(s) && ts.isIdentifier(g.name) && ts.isIdentifier(s.name)) setterOf.set(s.name.text, g.name.text);
    }
    ts.forEachChild(n, collect);
  };
  collect(sf);
  if (setterOf.size === 0) return;
  const getters = new Set(setterOf.values());
  const reported = new Set<string>();

  /** Walks `n` in evaluation order with the set of getters written so far; returns the set after. */
  const walk = (n: ts.Node, written: Set<string>): Set<string> => {
    if (isFunctionLike(n)) return written; // runs later, in its own block
    if (ts.isIfStatement(n)) {
      let w = walk(n.expression, written);
      const a = walk(n.thenStatement, new Set(w));
      const b = n.elseStatement ? walk(n.elseStatement, new Set(w)) : w;
      w = new Set([...a, ...b]);
      return w;
    }
    if (ts.isConditionalExpression(n)) {
      const w = walk(n.condition, written);
      return new Set([...walk(n.whenTrue, new Set(w)), ...walk(n.whenFalse, new Set(w))]);
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const name = n.expression.text;
      let w = written;
      for (const a of n.arguments) w = walk(a, w);
      if (name === 'flush' && n.arguments.length === 0) return new Set();
      const g = setterOf.get(name);
      if (g) return new Set([...w, g]);
      if (getters.has(name) && n.arguments.length === 0 && w.has(name)) {
        const key = `${name}@${n.getStart(sf)}`;
        if (!reported.has(key)) {
          reported.add(key);
          sink.add('solid2-batched-writes', 'high', `${name}() is read after ${[...setterOf].find(([, v]) => v === name)![0]}(...) in the same synchronous block: Solid 2 batches writes until flush, so the read returns the old value (two \`setN(n() + 1)\` add 1, not 2). A hooks port reads render-time state too, but Solid 1 code that relies on read-your-write must be rewritten with an explicit local value or a functional update.`, n.getStart(sf));
        }
      }
      return w;
    }
    let w = written;
    ts.forEachChild(n, (c) => {
      w = walk(c, w);
    });
    return w;
  };
  // each function body is its own block
  const visit = (n: ts.Node): void => {
    if (isFunctionLike(n)) {
      const body = (n as ts.FunctionLikeDeclaration).body;
      if (body) walk(body, new Set());
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}

/* ------------------------------------------------------------ svelte 4 (script) */

/** svelte4-prop-mutated / svelte4-prop-default over a parsed instance script. `base`: offset of the script body in the file. */
export function svelte4PropRisks(sf: ts.SourceFile, base: number, sink: RiskSink): void {
  const props = new Map<string, ts.VariableDeclaration>();
  for (const st of sf.statements)
    if (ts.isVariableStatement(st) && hasModifier(st, ts.SyntaxKind.ExportKeyword) && st.declarationList.flags & ts.NodeFlags.Let)
      for (const d of st.declarationList.declarations)
        if (ts.isIdentifier(d.name)) {
          props.set(d.name.text, d);
          if (d.initializer)
            sink.add('svelte4-prop-default', 'info', `export let ${d.name.text} = ${d.initializer.getText().slice(0, 40)}: the default applies only at creation; a prop the parent later stops passing becomes undefined (the default is not re-applied). Match the port's default handling to that.`, base + d.getStart(sf));
        }
  if (props.size === 0) return;
  const shadowed = (n: ts.Node, name: string): boolean => {
    for (let p = n.parent; p; p = p.parent)
      if (isFunctionLike(p) && (p as ts.FunctionLikeDeclaration).parameters.some((x) => x.name.getText() === name)) return true;
    return false;
  };
  const done = new Set<string>();
  const flag = (name: string, n: ts.Node) => {
    if (done.has(name) || shadowed(n, name)) return;
    done.add(name);
    sink.add('svelte4-prop-mutated', 'medium', `prop \`${name}\` is assigned inside the component: Svelte 4 resets it to the parent's value on every prop update ($set), so the local change is lost; a port needs local state seeded from the prop, with an explicit rule for when the parent value wins.`, base + n.getStart(sf));
  };
  const visit = (n: ts.Node): void => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      const l = unwrapParens(n.left);
      if (ts.isIdentifier(l) && props.has(l.text)) flag(l.text, n);
    }
    if ((ts.isPostfixUnaryExpression(n) || ts.isPrefixUnaryExpression(n)) && (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)) {
      const o = unwrapParens(n.operand);
      if (ts.isIdentifier(o) && props.has(o.text)) flag(o.text, n);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}

/**
 * For a risk found outside every unit (inside a helper statement): the units that use that helper, directly or through
 * other top-level helpers (by identifier name). null: not inside a named declaration, or no unit uses it (apply to all).
 */
export function looseOwners(sf: ts.SourceFile, units: RawUnit[], offsetBase: number): (offset: number) => RawUnit[] | null {
  const names = (st: ts.Statement): string[] => {
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) return [st.name.text];
    if (ts.isVariableStatement(st)) return st.declarationList.declarations.flatMap((d) => (ts.isIdentifier(d.name) ? [d.name.text] : []));
    return [];
  };
  const stmts = sf.statements.map((st) => {
    const refs = new Set<string>();
    const visit = (n: ts.Node): void => {
      if (ts.isIdentifier(n)) refs.add(n.text);
      ts.forEachChild(n, visit);
    };
    visit(st);
    return { start: st.getStart(sf) + offsetBase, end: st.getEnd() + offsetBase, names: names(st), refs };
  });
  const declaring = new Map<string, number[]>();
  stmts.forEach((s, i) => s.names.forEach((n) => declaring.set(n, [...(declaring.get(n) ?? []), i])));
  const reach = units.map((u) => {
    const seen = new Set<number>();
    const queue = stmts.flatMap((s, i) => (s.start <= u.start && u.end <= s.end ? [i] : []));
    while (queue.length) {
      const i = queue.pop()!;
      if (seen.has(i)) continue;
      seen.add(i);
      for (const r of stmts[i]!.refs) for (const j of declaring.get(r) ?? []) if (!seen.has(j)) queue.push(j);
    }
    return seen;
  });
  return (offset) => {
    const si = stmts.findIndex((s) => offset >= s.start && offset < s.end);
    if (si < 0 || stmts[si]!.names.length === 0) return null;
    const owners = units.filter((_, k) => reach[k]!.has(si));
    return owners.length ? owners : null;
  };
}
