import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const site = join(root, 'site');
const script = join(root, 'scripts', 'build-site.mjs');
const pages = [
  'index.html',
  'getting-started.html',
  'how-it-works.html',
  'reference.html',
  'decisions.html',
  'status.html',
  'codex.html',
];

describe('site build', () => {
  beforeAll(() => {
    execFileSync(process.execPath, [script], { cwd: root, stdio: 'pipe' });
  });

  it('writes every page and the stylesheet', () => {
    for (const p of [...pages, 'style.css']) expect(existsSync(join(site, p)), p).toBe(true);
  });

  it('resolves every internal href and src to a file or anchor', () => {
    for (const p of pages) {
      const html = readFileSync(join(site, p), 'utf8');
      const ids = (file: string) =>
        new Set([...readFileSync(join(site, file), 'utf8').matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
      for (const m of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
        const url = m[1];
        if (/^https?:\/\//.test(url)) continue;
        const [path, hash] = url.split('#');
        const target = path === '' ? p : path;
        expect(existsSync(join(site, target)), `${p} -> ${url}`).toBe(true);
        if (hash) expect(ids(target).has(hash), `${p} -> ${url} (anchor)`).toBe(true);
      }
    }
  });

  it('has no external URLs except the repository placeholder and npm', async () => {
    const mod = await import(pathToFileURL(script).href);
    const github: string = mod.GITHUB_URL;
    for (const p of pages) {
      const html = readFileSync(join(site, p), 'utf8');
      for (const m of html.matchAll(/\s(?:href|src|action)="(https?:\/\/[^"]*)"/g)) {
        const url = m[1];
        const ok = url.startsWith(github) || /^https:\/\/(www\.)?npmjs\.com\//.test(url);
        expect(ok, `${p}: ${url}`).toBe(true);
      }
      expect(html).not.toMatch(/<script/i);
      expect(html).not.toMatch(/url\(\s*['"]?https?:/);
    }
  });

  it('keeps landmarks and a skip link', () => {
    const html = readFileSync(join(site, 'index.html'), 'utf8');
    for (const s of ['<header', '<main id="main"', '<footer', 'class="skip"', '<nav aria-label']) {
      expect(html).toContain(s);
    }
  });
});

describe('markdown converter', () => {
  const conv = async (md: string) => {
    const mod = await import(pathToFileURL(script).href);
    return mod.markdownToHtml(md).html as string;
  };

  it('handles headings, inline, lists and code fences', async () => {
    const html = await conv(
      '## Title `x`\n\nText with **bold**, *em* and [a link](docs/x.md).\n\n- one\n  - nested\n- two\n\n1. a\n2. b\n\n```sh\nnpm i <x>\n```\n',
    );
    expect(html).toContain('<h2 id="title-x">Title <code>x</code></h2>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>em</em>');
    expect(html).toContain('<li>nested</li>');
    expect(html).toContain('<ol>');
    expect(html).toContain('npm i &lt;x&gt;');
  });

  it('handles tables with escaped pipes, blockquotes and rules', async () => {
    const html = await conv('| A | B |\n| --- | --- |\n| `a\\|b` | c |\n\n> quoted\n\n---\n');
    expect(html).toContain('<th scope="col">A</th>');
    expect(html).toContain('<code>a|b</code>');
    expect(html).toContain('<blockquote>');
    expect(html).toContain('<hr>');
  });
});
