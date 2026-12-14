// Per supported source: a correct Octane port passes (a); the five planted wrong ports from the spike are caught
// and the message names the element. Vue and Solid originals have user-visible pre-hydration bugs (select value,
// Solid textarea value): those are reported as findings, fail by default, and pass only through reviewed
// ssr-known-diffs.jsonl entries accepted by hash.
import { describe, expect, it } from 'vitest';
import { ssrCheck, combinedKnownSha } from '../../src/ssr/index.js';
import { plant, widgetUnit } from './helpers.js';

const AGREE = '    <input aria-label="Agree" type="checkbox" checked={agree} onChange={(e) => setAgree(e.currentTarget.checked)} />';
const WRONG: Record<string, { pairs: [string, string][]; mentions: RegExp }> = {
  'different text': { pairs: [['<p class="zero">Zero</p>', '<p class="zero">None</p>']], mentions: /p\.zero|Zero/ },
  'missing else branch': { pairs: [[' @else {\n      <p class="zero">Zero</p>\n    }', '']], mentions: /p\.(zero|pos)|Zero|Positive/ },
  'wrong attribute': { pairs: [['data-kind="demo"', 'data-kind="Demo"']], mentions: /section\.widget.*data-kind|data-kind/ },
  'wrong initial checkbox state': { pairs: [['useState(true)', 'useState(false)']], mentions: /input.*state checked: expected true, got false/ },
  'swapped element order': { pairs: [[AGREE + '\n', ''], ['    <input aria-label="Name"', AGREE + '\n    <input aria-label="Name"']], mentions: /input/ },
};

for (const source of ['react', 'vue', 'svelte', 'solid'] as const) {
  describe(`${source} original vs Octane port`, () => {
    const needsKnown = source === 'vue' || source === 'solid';
    const run = async (port?: (s: string) => string) => {
      const u = widgetUnit(source, port ? { port } : {});
      return ssrCheck(u, { hydration: false, ...(needsKnown ? { acceptKnownDiffs: combinedKnownSha(u) } : {}) });
    };

    it('a correct port passes (a)', async () => {
      const r = await run();
      expect(r.scenarios[0]!.serverHtml, JSON.stringify(r.scenarios[0]!.serverHtml)).toMatchObject({ status: 'pass' });
    }, 60_000);

    if (needsKnown) {
      it('the original\'s user-visible pre-hydration difference is a finding that fails unless reviewed', async () => {
        const u = widgetUnit(source);
        const r = await ssrCheck(u, { hydration: false });
        const a = r.scenarios[0]!.serverHtml;
        expect(a.status).toBe('fail');
        expect(a.differences!.join('\n')).toMatch(/original differs from port before hydration: section\.widget > select: state value: expected "free", got "pro"/);
        expect(r.notes.join('\n')).toMatch(/not applied: after reviewing them pass --accept-known-diffs/);
        // a wrong hash accepts nothing
        const wrong = await ssrCheck(u, { hydration: false, acceptKnownDiffs: '0'.repeat(12) });
        expect(wrong.scenarios[0]!.serverHtml.status).toBe('fail');
      }, 60_000);
    }

    for (const [name, v] of Object.entries(WRONG)) {
      it(`planted wrong port "${name}" is caught by (a)`, async () => {
        const r = await run(plant(v.pairs));
        const a = r.scenarios[0]!.serverHtml;
        expect(a.status, JSON.stringify(a)).toBe('fail');
        expect((a.differences ?? []).join('\n')).toMatch(v.mentions);
      }, 60_000);
    }
  });
}
