// record --from-tests end to end on a real React project: vitest (31 tests) and jest (8 tests),
// Testing Library in fireEvent and user-event styles. Needs the built tool (dist/) and the
// fixture packages (cached under os.tmpdir(); skipped with the reason when npm cannot install).
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { treeChanges, treeSums } from '../enable/helpers.js';
import { distReason, ensureFixtureDeps, listFiles, loadFromTests, makeProject, type FromTestsModule } from './helpers.js';

const skip = ensureFixtureDeps('react-app') ?? distReason();
if (skip) process.stderr.write(`SKIPPED ${'react-e2e'}: ${skip}\n`), console.warn(`SKIPPED tests/from-tests/react-e2e: ${skip}`);

const notNodeModules = (rel: string) => rel === 'node_modules';
const readLines = (f: string) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
const reasons = (data: Record<string, any>) => (data.refusedByReason as { reason: string; count: number }[]).map((r) => r.reason).join('\n');

describe.skipIf(!!skip)(`record --from-tests on a React project (vitest + jest)${skip ? ` [SKIPPED: ${skip}]` : ''}`, () => {
  let m: FromTestsModule;
  let app = '';
  const unitDir = (n: string) => path.join(app, 'octane-port', n);
  const run = (flags: Record<string, string | boolean>, positional: string[] = []) => m.fromTests({ positional, flags: { project: app, ...flags } });

  beforeAll(async () => {
    m = await loadFromTests();
    app = makeProject('react-app');
  }, 120_000);

  it('--dry-run reports everything and writes nothing', async () => {
    const before = treeSums(app, notNodeModules);
    const r = await run({ 'dry-run': true });
    expect(treeChanges(before, treeSums(app, notNodeModules))).toEqual([]);
    expect(r.data.dryRun).toBe(true);
    expect(r.data.testsSeen).toBe(39);
    expect(r.data.emitted).toBe(33);
    expect(r.data.verified).toBe(32);
    expect(r.text).toContain('dry run: nothing was written.');
  }, 600_000);

  it('converts, refuses with reasons, rejects the known-bad conversion, verifies the rest', async () => {
    const before = treeSums(app, notNodeModules);
    const r = await run({});
    expect(r.ok, r.text).toBe(true);
    const d = r.data;
    // the user's own tests pass under capture, in both runners
    expect(d.runs.map((x: any) => [x.runner, x.tests, x.passed, x.failed])).toEqual([['vitest', 31, 31, 0], ['jest', 8, 8, 0]]);
    expect(d.testsSeen).toBe(39);
    expect(d.rendersSeen).toBe(40);
    expect(d.emitted).toBe(33);
    expect(d.duplicates).toBe(1);
    expect(d.refused).toBe(6);
    expect(d.rejected).toBe(1);
    expect(d.verified).toBe(32);
    // every refusal carries its reason
    const why = reasons(d);
    expect(why).toMatch(/module "..\/..\/src\/api.js" is mocked by the test/);
    expect(why).toMatch(/fetch replaced by the test/);
    expect(why).toMatch(/props.footer: element\/JSX is not serializable/);
    expect(why).toMatch(/props.icon: plain function/);
    expect(why).toMatch(/fireEvent.blur on an element that is not focused/);
    expect(why).toMatch(/modifier \{Shift>\} held across keys/);
    expect(why).toMatch(/user.pointer/);
    // no edits to the user's files: only additions (port stubs, unit dirs, generated compositions)
    const changes = treeChanges(before, treeSums(app, notNodeModules));
    expect(changes.filter((c) => !c.startsWith('A '))).toEqual([]);
    expect(changes.filter((c) => c.startsWith('A ') && !/^A (octane-port\/|octane-from-tests\/|src\/\w+\.tsrx$)/.test(c))).toEqual([]);
    // focus differs after fireEvent only; counted, never a rejection
    expect(d.units.reduce((n: number, u: any) => n + u.focusExpected, 0)).toBeGreaterThan(0);
    // the known-bad conversion: fireEvent.keyDown(Enter) in a form field also submits in the runner
    const sign = unitDir('signup-form');
    const rejected = readLines(path.join(sign, 'scenarios.from-tests.rejected.jsonl'));
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.name).toBe('t: tests/jest/signup.test.jsx > jest: Enter keyDown alone does not submit');
    expect(rejected[0]!.note).toMatch(/REJECTED: spy differs at 0 \(test: 0 \/ tool: 1\)/);
    const verified = readLines(path.join(sign, 'scenarios.from-tests.jsonl'));
    expect(verified.map((s) => s.name)).not.toContain(rejected[0]!.name);
    // the 26-char user.type into maxLength=20: user-event stops at 20; with the runner's maxlength support it now verifies
    const maxLen = verified.find((s) => s.name.endsWith('maxLength stops typing at 20 characters'));
    expect(maxLen, 'maxLength scenario is verified now that the runner respects maxlength').toBeDefined();
    expect(maxLen!.steps.at(-1)).toMatchObject({ do: 'type', text: 'abcdefghijklmnopqrstuvwxyz' });
  }, 600_000);

  it('writes names, notes, a report, and the within(rows[1]) Delete case targets the second row', () => {
    for (const u of fs.readdirSync(path.join(app, 'octane-port'))) {
      for (const s of readLines(path.join(unitDir(u), 'scenarios.from-tests.jsonl'))) {
        expect(s.name.startsWith('t: tests/')).toBe(true);
        expect(s.note).toMatch(/^from tests\//);
      }
      expect(fs.existsSync(path.join(unitDir(u), 'from-tests.report.json'))).toBe(true);
    }
    const todo = readLines(path.join(unitDir('todo-list'), 'scenarios.from-tests.jsonl'));
    const del = todo.find((s) => s.name.endsWith('deletes the second row using within'))!;
    expect(del.steps).toEqual([{ do: 'click', target: { role: 'button', name: 'Delete', nth: 1 } }]);
    // the generated compositions are real files, and their units exist
    expect(fs.readdirSync(path.join(app, 'octane-from-tests')).filter((f) => f.endsWith('.jsx')).sort()).toEqual(['ComposedThemeProvider.jsx', 'ComposedThemedButtonInDark.jsx', 'Composeddiv.jsx']);
  });

  it('--accept appends only verified lines; re-running replaces generated lines and leaves hand-written ones alone', async () => {
    const counter = path.join(unitDir('counter'), 'scenarios.jsonl');
    const hand = '{"name":"my-own","props":{"initial":7},"steps":[{"do":"click","target":{"role":"button","name":"Increment"}}]}\n';
    const starter = fs.readFileSync(counter, 'utf8');
    fs.writeFileSync(counter, starter + hand);
    const a = await run({ accept: true });
    expect(a.ok, a.text).toBe(true);
    const after = fs.readFileSync(counter, 'utf8');
    expect(after.startsWith(starter + hand)).toBe(true);
    const names = readLines(counter).map((s) => s.name);
    expect(names.filter((n) => n.startsWith('t: ')).length).toBe(7);
    expect(names).toContain('my-own');
    // not in scenarios.jsonl: the rejected one
    expect(readLines(path.join(unitDir('signup-form'), 'scenarios.jsonl')).map((s) => s.name)).not.toContain('t: tests/jest/signup.test.jsx > jest: Enter keyDown alone does not submit');
    // second run: idempotent
    const b = await run({ accept: true });
    expect(b.ok, b.text).toBe(true);
    expect(fs.readFileSync(counter, 'utf8')).toBe(after);
    expect(b.data.units.find((u: any) => u.unit === 'counter').accepted).toMatchObject({ replaced: 7, removed: 0 });
  }, 900_000);

  it('<unit>, --runner and --only restrict what is generated', async () => {
    const r = await run({ 'dry-run': true, runner: 'vitest', only: 'tests/vitest/counter*' }, ['counter']);
    expect(r.ok, r.text).toBe(true);
    expect(r.data.runs.map((x: any) => x.runner)).toEqual(['vitest']);
    expect(r.data.units.map((u: any) => u.unit)).toEqual(['counter']);
    expect(r.data.emitted).toBe(5);
    expect(r.data.units[0].verified).toBe(5);
  }, 600_000);

  it('--approx refuse drops tests that need an approximation; --no-compositions refuses wrapper tests', async () => {
    const strict = await run({ 'dry-run': true, runner: 'vitest', approx: 'refuse', 'no-compositions': true });
    expect(strict.data.emitted).toBeLessThan(27);
    expect(reasons(strict.data)).toMatch(/approximation not allowed \(--approx refuse\)/);
    expect(reasons(strict.data)).toMatch(/--no-compositions/);
    expect(strict.data.rejected).toBe(0);
  }, 600_000);
});
