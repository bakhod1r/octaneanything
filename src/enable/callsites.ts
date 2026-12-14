// Static scan of the places a unit's original is rendered, looking for what fails
// across an OctaneCompat boundary: React element children and render props
// (in practice Octane error #3, invalid child). Definite findings refuse enable;
// what the scan cannot see is reported as uncertain.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type { Unit } from '../unit.js';
import { relativeImports, resolveRelative } from './graph.js';

export interface CallSiteFinding {
  file: string;
  line: number;
  why: string;
}

export interface CallSiteScan {
  sites: number;
  definite: CallSiteFinding[];
  uncertain: CallSiteFinding[];
}

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', '.git', 'octane-port']);

export function sourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx|jsx|ts|js|mjs)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p);
    }
  };
  walk(root);
  return out.sort();
}

function containsJsx(n: ts.Node): boolean {
  if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) return true;
  return ts.forEachChild(n, containsJsx) ?? false;
}

const isPlainValue = (e: ts.Expression) =>
  ts.isStringLiteral(e) || ts.isNumericLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) || e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword || e.kind === ts.SyntaxKind.NullKeyword;

/** Every JSX use of the unit's original export in the project, classified. */
export function scanCallSites(u: Unit, root = u.repo): CallSiteScan {
  const original = path.resolve(u.repo, u.config.original.file);
  const exportName = u.config.original.export;
  const scan: CallSiteScan = { sites: 0, definite: [], uncertain: [] };
  for (const file of sourceFiles(root)) {
    if (file === original) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (!relativeImports(text).some((s) => resolveRelative(file, s) === original)) continue;
    const rel = path.relative(root, file).split(path.sep).join('/');
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.(tsx|jsx)$/.test(file) || /\.js$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const line = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
    const locals = new Set<string>();
    const namespaces = new Set<string>();
    for (const st of sf.statements) {
      const spec = (ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? st.moduleSpecifier.text : null;
      if (!spec || resolveRelative(file, spec) !== original) continue;
      if (ts.isExportDeclaration(st)) {
        scan.uncertain.push({ file: rel, line: line(st), why: 're-exports the original; callers that import it through this module were not followed' });
        continue;
      }
      const c = (st as ts.ImportDeclaration).importClause;
      if (!c) continue;
      if (c.name && exportName === 'default') locals.add(c.name.text);
      const nb = c.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) namespaces.add(nb.name.text);
      if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) if ((el.propertyName ?? el.name).text === exportName) locals.add(el.name.text);
    }
    const isTag = (t: ts.JsxTagNameExpression) =>
      (ts.isIdentifier(t) && locals.has(t.text)) ||
      (ts.isPropertyAccessExpression(t) && ts.isIdentifier(t.expression) && namespaces.has(t.expression.text) && t.name.text === exportName);
    const visit = (n: ts.Node): void => {
      const opening = ts.isJsxElement(n) ? n.openingElement : ts.isJsxSelfClosingElement(n) ? n : null;
      if (opening && isTag(opening.tagName)) {
        scan.sites++;
        for (const a of opening.attributes.properties) {
          if (ts.isJsxSpreadAttribute(a)) {
            scan.uncertain.push({ file: rel, line: line(a), why: 'spread props: cannot see whether they carry React elements or render functions' });
            continue;
          }
          const name = a.name.getText(sf);
          const init = a.initializer;
          if (!init) continue;
          if (ts.isJsxElement(init) || ts.isJsxSelfClosingElement(init) || ts.isJsxFragment(init)) scan.definite.push({ file: rel, line: line(a), why: `prop "${name}" is a React element` });
          else if (ts.isJsxExpression(init) && init.expression) {
            const e = init.expression;
            if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) {
              if (containsJsx(e)) scan.definite.push({ file: rel, line: line(a), why: `prop "${name}" is a render function (returns React elements)` });
            } else if (containsJsx(e)) scan.definite.push({ file: rel, line: line(a), why: `prop "${name}" holds React elements` });
            else if (name === 'children' && !isPlainValue(e)) scan.uncertain.push({ file: rel, line: line(a), why: 'children passed as a prop value the scan cannot see into' });
          }
        }
        if (ts.isJsxElement(n)) {
          for (const ch of n.children) {
            if (ts.isJsxText(ch)) continue;
            if (ts.isJsxExpression(ch)) {
              const e = ch.expression;
              if (!e || isPlainValue(e) || (ts.isTemplateExpression(e) && !containsJsx(e))) continue;
              if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) scan.definite.push({ file: rel, line: line(ch), why: 'children is a render function' });
              else if (containsJsx(e)) scan.definite.push({ file: rel, line: line(ch), why: 'children include React elements' });
              else scan.uncertain.push({ file: rel, line: line(ch), why: `child expression \`${e.getText(sf).slice(0, 60)}\` may be a React element` });
            } else scan.definite.push({ file: rel, line: line(ch), why: 'children include React elements' });
          }
        }
      } else if (ts.isIdentifier(n) && locals.has(n.text)) {
        const p = n.parent;
        const inImport = ts.isImportSpecifier(p) || ts.isImportClause(p);
        const asTag = (ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p) || ts.isJsxClosingElement(p)) && p.tagName === n;
        if (!inImport && !asTag) scan.uncertain.push({ file: rel, line: line(n), why: `${n.text} is used as a value, not rendered as JSX here; its props were not checked` });
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return scan;
}
