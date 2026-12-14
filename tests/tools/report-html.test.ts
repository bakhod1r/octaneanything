import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { at, makeUnit, sha, tempProject } from '../commands/fixture.js';
import { buildHtmlReport, VERDICT_TEXT, type PortRun } from '../../src/commands/report-html.js';
import { locateUnit } from '../../src/unit.js';
import { OBSERVER_VERSION } from '../../src/version.js';
import type { DomNode, Observation, ScenarioResult } from '../../src/types.js';

const obs = (a: Observation['at'], dom: DomNode[], extra: Partial<Observation> & Record<string, unknown> = {}): Observation => ({ at: a, dom, controls: [], focus: null, spies: [], console: [], errors: [], ...extra });

/** Overwrite a unit's recording with these results, with valid hashes (so it is not stale). */
function writeRecording(dir: string, results: ScenarioResult[]): void {
  const scText = results.map((r) => JSON.stringify({ name: r.name, props: {}, steps: r.observations.slice(1).map(() => ({ do: 'click', target: { role: 'button' } })) })).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'scenarios.jsonl'), scText);
  const u = JSON.parse(fs.readFileSync(path.join(dir, 'unit.json'), 'utf8'));
  const repo = path.dirname(path.dirname(dir));
  const meta = { kind: 'meta', tool: 't', observer: OBSERVER_VERSION, scenariosSha256: sha(scText), originalSha256: sha(fs.readFileSync(path.join(repo, u.original.file))), source: 'react', recordedAt: at(0), scenarioCount: results.length, resultsSha256: sha(results.map((x) => JSON.stringify(x)).join('\n')) };
  fs.writeFileSync(path.join(dir, 'recording.jsonl'), [meta, ...results].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const t = new Date(at(1));
  for (const f of ['scenarios.jsonl', 'recording.jsonl']) fs.utimesSync(path.join(dir, f), t, t);
}

const same = (dir: string): PortRun => {
  const lines = fs.readFileSync(path.join(dir, 'recording.jsonl'), 'utf8').trim().split('\n').slice(1);
  return { results: lines.map((l) => JSON.parse(l)) };
};

const parse = (html: string) => new JSDOM(html).window.document;

describe('report --html', () => {
  it('verdict text matches the gate outcome: pass, fail, not-verified, stale', async () => {
    const repo = tempProject();
    const pass = makeUnit(repo, { name: 'p', record: true, gate: { ok: true, min: 6 } });
    const fail = makeUnit(repo, { name: 'f', record: true, gate: { ok: false, min: 6 } });
    const stale = makeUnit(repo, { name: 's', record: true, gate: { ok: true, min: 6 }, inputsMin: 10 });
    const nv = makeUnit(repo, { name: 'nv', record: true });
    fs.appendFileSync(path.join(repo, 'octane-port', 'audit.jsonl'), JSON.stringify({ at: at(6), unit: 'nv', ok: false, outcome: 'not-verified', seed: null, checks: [{ name: 'held-out', status: 'skip', reason: '--no-fuzz given' }] }) + '\n');
    const ungated = makeUnit(repo, { name: 'u', record: true });
    const cases: [string, string][] = [[pass, 'pass'], [fail, 'fail'], [stale, 'stale'], [nv, 'not-verified'], [ungated, 'ungated']];
    for (const [dir, want] of cases) {
      const r = await buildHtmlReport(locateUnit(dir), { port: same(dir) });
      expect(r.verdict).toBe(want);
      const doc = parse(r.html);
      const banner = doc.querySelector('.banner')!;
      expect(banner.getAttribute('data-verdict')).toBe(want);
      expect(banner.querySelector('h1')!.textContent).toBe(VERDICT_TEXT[r.verdict].title);
      // Nothing that is not a current pass may say PASSED anywhere in its banner.
      if (want !== 'pass') expect(banner.textContent).not.toMatch(/PASSED/);
    }
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('recorded markup is inert: script, onerror and attribute breakouts stay text', async () => {
    const repo = tempProject();
    const dir = makeUnit(repo, { name: 'x', record: true, gate: { ok: false, min: 6 } });
    const evil: DomNode[] = [
      { tag: 'script', attrs: {}, children: ['window.__pwned = 1'] },
      { tag: 'img', attrs: { src: 'https://evil.example/x.png', onerror: 'window.__pwned = 2' }, children: [] },
      { tag: 'div', attrs: { title: '"><script>window.__pwned=3</script>' }, children: ['</pre></td><script>window.__pwned=4</script>'] },
    ];
    writeRecording(dir, [{ name: 'evil', observations: [obs('mount', evil, { console: [{ level: 'error', text: '<img src=x onerror=alert(1)>' }] })] }]);
    const port: PortRun = { results: [{ name: 'evil', observations: [obs('mount', [...evil, { tag: 'iframe', attrs: { src: 'javascript:alert(1)' }, children: [] }])] }] };
    const r = await buildHtmlReport(locateUnit(dir), { port });
    const dom = new JSDOM(r.html, { runScripts: 'dangerously' });
    const doc = dom.window.document;
    expect((dom.window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    expect(doc.querySelectorAll('script').length).toBe(1);
    expect(doc.querySelectorAll('img,iframe,object,embed,link,base,form').length).toBe(0);
    for (const el of doc.querySelectorAll('*')) {
      for (const a of el.getAttributeNames()) expect(a.startsWith('on')).toBe(false);
      expect(el.hasAttribute('src')).toBe(false);
      expect(el.hasAttribute('href')).toBe(false);
    }
    expect(doc.body.textContent).toContain('onerror');
    expect(doc.body.textContent).toContain('window.__pwned = 1');
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('has no external URLs, a strict CSP, and shows differences, accepted ones and unknown channels', async () => {
    const repo = tempProject();
    const dir = makeUnit(repo, { name: 'd', record: true, gate: { ok: false, min: 6, checks: [{ name: 'held-out', status: 'fail', reason: '3/50 failed\n  reproduce: octane-anything fuzz d --seed 5 --fresh 50 --perturbed 50 --keep' }] } });
    writeRecording(dir, [
      { name: 'one', observations: [obs('mount', [{ tag: 'p', attrs: { class: 'a' }, children: ['hi'] }], { network: [{ url: 'api/x', method: 'GET' }] } as never), obs(0, [{ tag: 'p', attrs: {}, children: ['1'] }], { step: 'click button', focus: 'button' })] },
    ]);
    fs.writeFileSync(path.join(dir, 'known-diffs.jsonl'), JSON.stringify({ scenario: 'one', at: 0, path: 'focus', reason: 'focus differs by design' }) + '\n');
    const port: PortRun = { results: [{ name: 'one', observations: [obs('mount', [{ tag: 'p', attrs: { class: 'b' }, children: ['hi'] }], { network: [] } as never), obs(0, [{ tag: 'p', attrs: {}, children: ['1'] }], { step: 'click button', focus: null })] }] };
    const r = await buildHtmlReport(locateUnit(dir), { port });
    expect(r.html).not.toMatch(/https?:\/\//);
    expect(r.html).not.toMatch(/url\(/);
    const doc = parse(r.html);
    const csp = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute('content')!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(doc.querySelectorAll('mark.d').length).toBeGreaterThan(0);
    expect(doc.body.textContent).toContain('network (channel)');
    expect(doc.body.textContent).toContain('accepted (known-diffs.jsonl: focus differs by design)');
    expect(doc.body.textContent).toContain('reproduce with octane-anything fuzz d --seed 5');
    expect(r.matched).toBe(0);
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('never shows port output when the port could not run', async () => {
    const repo = tempProject();
    const dir = makeUnit(repo, { name: 'n', record: true });
    const r = await buildHtmlReport(locateUnit(dir), { port: { results: null, error: 'could not bundle the port' } });
    expect(r.portError).toBe('could not bundle the port');
    expect(parse(r.html).body.textContent).toContain('The port was not run');
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('stays small for a 10k-node DOM (identical subtrees collapsed)', async () => {
    const repo = tempProject();
    const dir = makeUnit(repo, { name: 'big', record: true });
    const rows: DomNode[] = Array.from({ length: 2500 }, (_, i) => ({ tag: 'li', attrs: { class: 'r' }, children: [{ tag: 'span', attrs: {}, children: [`item ${i}`] }, 'x'] }));
    const big: DomNode[] = [{ tag: 'ul', attrs: {}, children: rows }];
    const changed: DomNode[] = [{ tag: 'ul', attrs: {}, children: rows.map((r, i) => (i === 1234 ? { tag: 'li', attrs: { class: 'r sel' }, children: (r as { children: DomNode[] }).children } : r)) }];
    writeRecording(dir, [{ name: 'big', observations: [obs('mount', big), obs(0, changed)] }]);
    const t = Date.now();
    const r = await buildHtmlReport(locateUnit(dir), { port: { results: [{ name: 'big', observations: [obs('mount', big), obs(0, big)] }] } });
    expect(Date.now() - t).toBeLessThan(10_000);
    expect(r.html.length).toBeLessThan(3_000_000);
    const doc = parse(r.html);
    expect(doc.body.textContent).toContain('identical node(s) inside, not listed');
    expect(doc.querySelectorAll('.row.diff').length).toBeGreaterThan(0);
    fs.rmSync(repo, { recursive: true, force: true });
  }, 30_000);
});
