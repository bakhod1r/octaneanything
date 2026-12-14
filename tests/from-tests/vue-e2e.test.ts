// record --from-tests end to end on a real Vue project (@vue/test-utils + vitest).
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { distReason, ensureFixtureDeps, loadFromTests, makeProject, type FromTestsModule } from './helpers.js';

const skip = ensureFixtureDeps('vue-app') ?? distReason();
if (skip) process.stderr.write(`SKIPPED ${'vue-e2e'}: ${skip}\n`), console.warn(`SKIPPED tests/from-tests/vue-e2e: ${skip}`);

const readLines = (f: string) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);

describe.skipIf(!!skip)(`record --from-tests on a Vue project (VTU + vitest)${skip ? ` [SKIPPED: ${skip}]` : ''}`, () => {
  let m: FromTestsModule;
  let app = '';
  beforeAll(async () => {
    m = await loadFromTests();
    app = makeProject('vue-app');
  }, 120_000);

  it('converts the VTU tests, refuses global.provide with the reason, verifies the rest', async () => {
    const r = await m.fromTests({ positional: [], flags: { project: app, accept: true } });
    expect(r.ok, r.text).toBe(true);
    const d = r.data;
    expect(d.runs.map((x: any) => [x.runner, x.tests, x.passed, x.failed])).toEqual([['vitest', 7, 7, 0]]);
    expect(d.rendersSeen).toBe(7);
    expect(d.emitted).toBe(6);
    expect(d.refused).toBe(1);
    expect(d.rejected).toBe(0);
    expect(d.verified).toBe(6);
    expect(d.refusedByReason.map((x: any) => x.reason).join()).toMatch(/mount option global.provide/);
    expect(d.units.map((u: any) => u.key).sort()).toEqual(['src/Prefs.vue#default', 'src/TagEditor.vue#default', 'src/Toggle.vue#default']);
    // emits become spies on the on<Emit> props; trigger(keydown.enter) becomes keydown Enter
    const tags = readLines(path.join(app, 'octane-port', 'tag-editor', 'scenarios.from-tests.jsonl'));
    expect(tags.some((s) => (s.props.onChange as any)?.$spy === 'change')).toBe(true);
    expect(tags.some((s) => s.steps.some((x: any) => x.do === 'keydown' && x.key === 'Enter'))).toBe(true);
    // accepted lines are all generated-prefixed and present
    const accepted = readLines(path.join(app, 'octane-port', 'tag-editor', 'scenarios.jsonl')).filter((s) => s.name.startsWith('t: '));
    expect(accepted).toHaveLength(4);
  }, 600_000);
});
