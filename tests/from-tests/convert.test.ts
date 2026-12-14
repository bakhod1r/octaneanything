import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { convert } from '../../src/from-tests/convert.js';
import { globToRegExp, literalHint, matchesGlob } from '../../src/from-tests/glob.js';
import { scanProject } from '../../src/from-tests/scan.js';
import type { Action, CapturedRender, CapturedTest } from '../../src/from-tests/types.js';

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-ft-convert-'));
fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
fs.mkdirSync(path.join(repo, 'tests'), { recursive: true });
fs.writeFileSync(path.join(repo, 'src', 'api.js'), 'export const load = () => 1;\n');
fs.writeFileSync(path.join(repo, 'src', 'Card.jsx'), "import { load } from './api.js';\nexport function Card() { return null; }\n");
fs.writeFileSync(path.join(repo, 'src', 'Plain.jsx'), 'export function Plain() { return null; }\n');
fs.writeFileSync(path.join(repo, 'tests', 'mocked.test.jsx'), "vi.mock('../src/api.js');\n");
const scan = scanProject(repo);

const tgt = { target: { role: 'button', name: 'Go' }, how: 'query', from: 'getByRole' };
const click = (dom = '<b>1</b>'): Action => ({ kind: 'user', api: 'user.click', name: 'click', args: [], el: { tag: 'button', type: 'submit', text: false, multiple: false, focused: false, files: false }, target: tgt, dom, state: { controls: [], focus: null }, spy: {} });
const render = (file: string, exp: string, actions: Action[] = [click()], extra: Partial<CapturedRender> = {}): CapturedRender => ({
  index: 0, root: { kind: 'component', name: exp }, unit: { file, export: exp }, props: {}, issues: [], env: [], spies: [], mount: { dom: '<b>0</b>', state: { controls: [], focus: null }, spy: {} }, actions, ...extra,
});
const cap = (file: string, test: string, renders: CapturedRender[], unrouted: string[] = []): CapturedTest => ({ file: path.join(repo, 'tests', file), test, renders, unrouted, queries: 0 });
const opts = { repo, scan, approx: 'allow' as const, compositions: true, failed: new Set<string>() };

describe('convert', () => {
  it('emits a named scenario with the unit, checks per step, and a note', () => {
    const c = convert([cap('plain.test.jsx', 'Plain > clicks', [render('src/Plain.jsx', 'Plain')])], opts);
    const u = c.units.get('src/Plain.jsx#Plain')!;
    expect(u.candidates).toHaveLength(1);
    const s = u.candidates[0]!;
    expect(s.scenario.name).toBe('t: tests/plain.test.jsx > Plain > clicks');
    expect(s.scenario.steps).toEqual([{ do: 'click', target: { role: 'button', name: 'Go' } }]);
    expect(s.scenario.note).toMatch(/^from tests\/plain.test.jsx > Plain > clicks/);
    expect(s.checks.map((k) => k.at)).toEqual(['mount', 0]);
  });
  it('merges tests that produce the same props+steps, and says which', () => {
    const c = convert([cap('plain.test.jsx', 'a', [render('src/Plain.jsx', 'Plain')]), cap('plain.test.jsx', 'b', [render('src/Plain.jsx', 'Plain')])], opts);
    expect(c.outcomes.map((o) => o.status)).toEqual(['emitted', 'duplicate']);
    expect(c.outcomes[1]!.duplicateOf).toBe('t: tests/plain.test.jsx > a');
    const only = c.units.get('src/Plain.jsx#Plain')!.candidates;
    expect(only).toHaveLength(1);
    expect(only[0]!.scenario.note).toContain('same as tests/plain.test.jsx > b');
  });
  it('different props are different scenarios; several renders in one test get #n', () => {
    const r2 = render('src/Plain.jsx', 'Plain', [click()], { props: { x: 1 } });
    const c = convert([cap('p.test.jsx', 'two renders', [render('src/Plain.jsx', 'Plain'), r2])], opts);
    expect(c.units.get('src/Plain.jsx#Plain')!.candidates.map((x) => x.scenario.name)).toEqual(['t: tests/p.test.jsx > two renders #1', 't: tests/p.test.jsx > two renders #2']);
  });
  it('refuses a test that mocks a module the component imports', () => {
    const c = convert([cap('mocked.test.jsx', 'card', [render('src/Card.jsx', 'Card')])], opts);
    expect(c.outcomes[0]!.status).toBe('refused');
    expect(c.outcomes[0]!.reasons.join()).toMatch(/module "..\/src\/api.js" is mocked/);
    expect(convert([cap('mocked.test.jsx', 'plain', [render('src/Plain.jsx', 'Plain')])], opts).outcomes[0]!.status).toBe('emitted');
  });
  it('refuses with the reason for: replaced globals, non-serializable props, unrouted actions, failed tests, unconvertible actions', () => {
    const base = (extra: Partial<CapturedRender>, unrouted: string[] = []) => convert([cap('r.test.jsx', 't', [render('src/Plain.jsx', 'Plain', [click()], extra)], unrouted)], opts).outcomes[0]!;
    expect(base({ env: ['stubbed-global:fetch'] }).reasons[0]).toMatch(/fetch replaced by the test/);
    expect(base({ issues: ['prop props.icon: plain function (icon) is not serializable'] }).reasons[0]).toMatch(/not serializable/);
    expect(base({}, ['user.click: target is outside every rendered container']).reasons[0]).toMatch(/unrouted action/);
    expect(base({ actions: [{ ...click(), name: 'tripleClick', api: 'user.tripleClick' }] }).reasons[0]).toMatch(/unconvertible: user.tripleClick/);
    const failed = convert([cap('r.test.jsx', 't', [render('src/Plain.jsx', 'Plain')])], { ...opts, failed: new Set([`${path.join(repo, 'tests', 'r.test.jsx')}|t`]) }).outcomes[0]!;
    expect(failed.reasons[0]).toMatch(/fails under capture/);
  });
  it('--approx refuse turns any approximation into a refusal', () => {
    const fireClick: Action = { kind: 'fire', api: 'fireEvent.click', name: 'click', init: null, el: click().el!, target: tgt, dom: '<b>1</b>' };
    const t = cap('f.test.jsx', 'fire', [render('src/Plain.jsx', 'Plain', [fireClick])]);
    expect(convert([t], opts).outcomes[0]!.status).toBe('emitted');
    const strict = convert([t], { ...opts, approx: 'refuse' }).outcomes[0]!;
    expect(strict.status).toBe('refused');
    expect(strict.reasons[0]).toMatch(/--approx refuse/);
  });
  it('a root that is not a project export is refused; a wrapper becomes a composition unless --no-compositions', () => {
    const noUnit = render('src/Plain.jsx', 'Local', [], { unit: null, issues: ['component Local is not an export of a project module'] });
    expect(convert([cap('n.test.jsx', 'x', [noUnit])], opts).outcomes[0]!.reasons[0]).toMatch(/no unit/);
    const wrapped = render('src/Plain.jsx', 'Plain', [click()], {
      wrapper: { name: 'Shell', unit: null },
      wrapperTree: { type: { kind: 'host', name: 'div' }, props: { className: 'shell' }, children: { type: { kind: 'component', name: '__octane_slot__' } } },
    });
    const c = convert([cap('w.test.jsx', 'wrapped', [wrapped])], opts);
    expect(c.outcomes[0]!.status).toBe('emitted');
    expect(c.compositions[0]!.unit.file).toBe('octane-from-tests/ComposedPlainInShell.jsx');
    expect(c.compositions[0]!.code).toContain('<div className={"shell"}><Plain {...props.inner} /></div>');
    expect([...c.units.values()][0]!.candidates[0]!.scenario.props).toEqual({ inner: {} });
    const off = convert([cap('w.test.jsx', 'wrapped', [wrapped])], { ...opts, compositions: false });
    expect(off.outcomes[0]!.status).toBe('refused');
    expect(off.outcomes[0]!.reasons.join()).toMatch(/--no-compositions/);
  });
  it('unitFilter keeps only the selected unit', () => {
    const t = [cap('a.test.jsx', 'p', [render('src/Plain.jsx', 'Plain')]), cap('a.test.jsx', 'c', [render('src/Card.jsx', 'Card')])];
    const c = convert(t, { ...opts, unitFilter: new Set(['src/Plain.jsx#Plain']) });
    expect([...c.units.keys()]).toEqual(['src/Plain.jsx#Plain']);
    expect(c.outcomes[1]!.reasons).toEqual(['other unit (not selected)']);
  });
  it('turns a recorded wait into a wait step with an approximation note', () => {
    const w: Action = { kind: 'wait', api: 'real-time gap (waitFor)', ms: 150, gap: 90, dom: '<b>0</b>' };
    const c = convert([cap('w.test.jsx', 'waits', [render('src/Plain.jsx', 'Plain', [w, click()])])], opts);
    expect(c.units.get('src/Plain.jsx#Plain')!.candidates[0]!.scenario.steps.map((s) => s.do)).toEqual(['wait', 'click']);
    expect(c.outcomes[0]!.approx.join()).toMatch(/waited ~90ms/);
  });
});

describe('scan', () => {
  it('indexes exports and import graph', () => {
    expect(scan.entries.map((e) => `${e.file}#${e.export}`).sort()).toEqual(['src/Card.jsx#Card', 'src/Plain.jsx#Plain', 'src/api.js#load']);
  });
});

describe('--only globs', () => {
  it('matches repo-relative paths', () => {
    expect(matchesGlob('tests/vitest/**', 'tests/vitest/a/b.test.jsx')).toBe(true);
    expect(matchesGlob('tests/vitest/*.jsx', 'tests/vitest/a/b.jsx')).toBe(false);
    expect(matchesGlob('counter.test.jsx', 'tests/vitest/counter.test.jsx')).toBe(true);
    expect(matchesGlob('*.test.jsx', 'tests/vitest/counter.test.jsx')).toBe(true);
    expect(globToRegExp('a?c').test('abc')).toBe(true);
    expect(literalHint('tests/vitest/**/counter*.jsx')).toBe('tests/vitest/');
  });
});
