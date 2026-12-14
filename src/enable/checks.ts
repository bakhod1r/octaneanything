// Why `enable` would refuse a unit. Every check is read-only.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type { Unit } from '../unit.js';
import { isUnportedStub, readUnitState, STUB_MARKER } from '../commands/map.js';
import { codemodMarkerIn } from '../codemod.js';
import { portDependencies } from './graph.js';
import { scanCallSites, type CallSiteFinding } from './callsites.js';
import type { EnabledConfig } from './config.js';

export interface Refusal {
  code:
    | 'interface'
    | 'source'
    | 'port-missing'
    | 'stub'
    | 'codemod-unreviewed'
    | 'plugin'
    | 'child-not-enabled'
    | 'react-child'
    | 'element-children'
    | 'gate-none'
    | 'gate-not-verified'
    | 'gate-fail'
    | 'gate-stale';
  message: string;
}

const VITE_CONFIGS = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs', 'vite.config.cts', 'vite.config.cjs'];

export const PLUGIN_SETUP = [`import { octaneEnable } from 'octane-anything/vite';`, `plugins: [octaneEnable(), /* then octane(...), react() */],`];

/**
 * True when a Vite config really calls octaneEnable() inside the `plugins` array of its default
 * export (or `module.exports`). Parsed with the TypeScript compiler: a mention in a comment or a
 * string, an import that is never called, or a call outside `plugins` does not count.
 */
export function configInstallsEnable(text: string, fileName = 'vite.config.ts'): boolean {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, /\.[cm]?js$/.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const FROM = 'octane-anything/vite';
  const fnNames = new Set<string>(); // local names bound to octaneEnable
  const nsNames = new Set<string>(); // local names bound to the whole module
  const vars = new Map<string, ts.Expression>();
  const strLit = (n: ts.Node | undefined) => (n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : undefined);
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && strLit(st.moduleSpecifier) === FROM && st.importClause && !st.importClause.isTypeOnly) {
      const nb = st.importClause.namedBindings;
      if (nb && ts.isNamedImports(nb)) for (const e of nb.elements) if (!e.isTypeOnly && (e.propertyName ?? e.name).text === 'octaneEnable') fnNames.add(e.name.text);
      if (nb && ts.isNamespaceImport(nb)) nsNames.add(nb.name.text);
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        const req = (e: ts.Expression | undefined) => !!e && ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'require' && strLit(e.arguments[0]) === FROM;
        const init = d.initializer && ts.isAwaitExpression(d.initializer) ? d.initializer.expression : d.initializer;
        if (ts.isIdentifier(d.name) && d.initializer) {
          if (req(init)) nsNames.add(d.name.text);
          else vars.set(d.name.text, d.initializer);
        } else if (ts.isObjectBindingPattern(d.name) && (req(init) || (init && ts.isCallExpression(init) && init.expression.kind === ts.SyntaxKind.ImportKeyword && strLit(init.arguments[0]) === FROM))) {
          for (const e of d.name.elements) if (ts.isIdentifier(e.name) && ((e.propertyName && ts.isIdentifier(e.propertyName) ? e.propertyName.text : e.name.text) === 'octaneEnable')) fnNames.add(e.name.text);
        }
      }
    }
  }
  const isEnableCall = (e: ts.Expression): boolean => {
    if (!ts.isCallExpression(e)) return false;
    const c = e.expression;
    if (ts.isIdentifier(c)) return fnNames.has(c.text);
    if (ts.isPropertyAccessExpression(c)) return c.name.text === 'octaneEnable' && ts.isIdentifier(c.expression) && nsNames.has(c.expression.text);
    return false;
  };
  const seen = new Set<ts.Node>();
  /** Expressions a config value may be: unwraps defineConfig(...), functions, as/satisfies, parentheses, identifiers. */
  const configObjects = (e: ts.Expression | undefined, out: ts.ObjectLiteralExpression[] = []): ts.ObjectLiteralExpression[] => {
    if (!e || seen.has(e)) return out;
    seen.add(e);
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e)) return configObjects(e.expression, out);
    if (ts.isObjectLiteralExpression(e)) out.push(e);
    else if (ts.isIdentifier(e)) configObjects(vars.get(e.text), out);
    else if (ts.isCallExpression(e)) for (const a of e.arguments) configObjects(a, out);
    else if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) {
      if (ts.isBlock(e.body)) {
        const visit = (n: ts.Node) => {
          if (ts.isReturnStatement(n)) configObjects(n.expression, out);
          else if (!ts.isFunctionLike(n)) ts.forEachChild(n, visit);
        };
        ts.forEachChild(e.body, visit);
      } else configObjects(e.body, out);
    }
    return out;
  };
  const arrayHasEnable = (e: ts.Expression | undefined, depth = 0): boolean => {
    if (!e || depth > 4) return false;
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) return arrayHasEnable(e.expression, depth + 1);
    if (ts.isIdentifier(e)) return arrayHasEnable(vars.get(e.text), depth + 1);
    if (!ts.isArrayLiteralExpression(e)) return false;
    return e.elements.some((x) => (ts.isSpreadElement(x) ? arrayHasEnable(x.expression, depth + 1) : ts.isArrayLiteralExpression(x) ? arrayHasEnable(x, depth + 1) : isEnableCall(x)));
  };
  const roots: ts.Expression[] = [];
  for (const st of sf.statements) {
    if (ts.isExportAssignment(st) && !st.isExportEquals) roots.push(st.expression);
    else if (ts.isExportAssignment(st)) roots.push(st.expression);
    else if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const l = st.expression.left;
      if (ts.isPropertyAccessExpression(l) && ts.isIdentifier(l.expression) && l.expression.text === 'module' && l.name.text === 'exports') roots.push(st.expression.right);
    }
  }
  for (const root of roots) {
    for (const obj of configObjects(root)) {
      for (const p of obj.properties) {
        if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === 'plugins' && arrayHasEnable(p.initializer)) return true;
        if (ts.isShorthandPropertyAssignment(p) && p.name.text === 'plugins' && arrayHasEnable(p.name)) return true;
      }
    }
  }
  return false;
}

/** The project's Vite config and whether it loads the enable plugin. */
export function vitePlugin(root: string): { config: string | null; installed: boolean } {
  const config = VITE_CONFIGS.map((f) => path.join(root, f)).find((f) => fs.existsSync(f)) ?? null;
  if (!config) return { config, installed: false };
  return { config, installed: configInstallsEnable(fs.readFileSync(config, 'utf8'), config) };
}

export interface EnableCheck {
  refusals: Refusal[];
  uncertain: CallSiteFinding[];
  callSites: number;
}

export function checkEnable(u: Unit, all: Unit[], enabled: EnabledConfig): EnableCheck {
  const c = u.config;
  const refusals: Refusal[] = [];
  const add = (code: Refusal['code'], message: string) => refusals.push({ code, message });
  const portAbs = path.resolve(u.repo, c.port.file);
  let uncertain: CallSiteFinding[] = [];
  let callSites = 0;

  if (c.interface && c.interface.confirmed !== true) add('interface', 'unit.json "interface" is not confirmed; review the prop/event map and set "confirmed": true.');
  if (c.source !== 'react') {
    add(
      'source',
      `${c.name} is a ${c.source} component. enable swaps a React component for its port inside a React app (through OctaneCompat); there is no compat boundary for a ${c.source} host. ` +
        `What is possible: wrap the port in a custom element and use that element from ${c.source} code. octane-anything does not build that wrapper.`,
    );
  }
  if (!fs.existsSync(portAbs)) add('port-missing', `the port ${c.port.file} does not exist.`);
  else {
    const text = fs.readFileSync(portAbs, 'utf8');
    if (isUnportedStub(portAbs)) add('stub', `${c.port.file} still carries the "${STUB_MARKER}" marker: it is the unported stub.`);
    const cm = codemodMarkerIn(text);
    if (cm) add('codemod-unreviewed', `${c.port.file} is codemod ${cm} output nobody has reviewed: review the notes in TASK.md, then delete the "octane-anything:codemod ${cm} unreviewed" line (and re-run gate).`);
  }
  const vp = vitePlugin(u.repo);
  if (!vp.installed) {
    add(
      'plugin',
      `${vp.config ? path.basename(vp.config) : 'no vite.config.* found in ' + u.repo}${vp.config ? ' does not load the enable plugin' : ''}. enable needs it (Vite only; Rspack/webpack are not supported). Add these two lines:\n  ${PLUGIN_SETUP.join('\n  ')}`,
    );
  }
  if (c.source === 'react' && fs.existsSync(portAbs)) {
    for (const d of portDependencies(u, all)) {
      if (d.unit && !enabled.units[d.unit]) {
        add('child-not-enabled', `the port imports "${d.spec}", the original of unit "${d.unit}", which is not enabled. Enable children first (leaf-first): octane-anything enable ${d.unit}`);
      } else if (!d.unit && d.reactModule) {
        add(
          'react-child',
          `the port imports "${d.spec}" (${path.relative(u.repo, d.resolved!)}), a React module that is not a unit. Inside an enabled port it would render as React within Octane (React error #321). Bridge, port, gate and enable it first, or render it through ReactCompat in the port.`,
        );
      }
    }
    const scan = scanCallSites(u);
    callSites = scan.sites;
    uncertain = scan.uncertain;
    for (const f of scan.definite) {
      add('element-children', `${f.file}:${f.line}: ${f.why}. React elements and render functions do not cross the OctaneCompat boundary (Octane error #3, invalid child); enable the caller's unit instead, or change the call site.`);
    }
  }

  const s = readUnitState(u);
  const g = s.lastGate;
  if (!g) add('gate-none', `${c.name} has never been gated: octane-anything gate ${c.name}`);
  else if (g.outcome === 'not-verified') add('gate-not-verified', `the last gate (${g.at}) was "not verified" (held-out check skipped or too small); that is not a pass. Run: octane-anything gate ${c.name}`);
  else if (g.outcome === 'fail') add('gate-fail', `the last gate (${g.at}) failed. Fix the port and run: octane-anything gate ${c.name}`);
  else if (!s.gateCurrent) {
    const why = [...s.changedSinceGate.map((f) => `${f} changed`), ...s.stale].join('; ') || 'inputs changed';
    add('gate-stale', `the passing gate (${g.at}) is not current: ${why}. Run: octane-anything gate ${c.name}`);
  }
  return { refusals, uncertain, callSites };
}

/** Enabled units whose ports import `name`'s original or port, transitively. */
export function enabledDependents(name: string, all: Unit[], enabled: EnabledConfig): string[] {
  const out: string[] = [];
  const visit = (target: string) => {
    for (const u of all) {
      const n = u.config.name;
      if (n === name || out.includes(n) || !enabled.units[n]) continue;
      if (portDependencies(u, all).some((d) => d.unit === target)) {
        out.push(n);
        visit(n);
      }
    }
  };
  visit(name);
  return out;
}
