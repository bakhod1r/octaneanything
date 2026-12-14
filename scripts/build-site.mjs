#!/usr/bin/env node
// Builds the static documentation site into site/.
// No dependencies: a small markdown converter covers the features the docs use
// (headings, paragraphs, nested lists, code fences, inline code, bold/italic,
// links, tables, blockquotes, rules).
//
// Inputs : README.md, docs/*.md, site/_src/index.html (landing body), site/style.css
// Outputs: site/*.html

import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Owner: set this to the public repository URL (no trailing slash) before publishing.
export const GITHUB_URL = 'https://github.com/bakhod1r/octaneanything';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = join(ROOT, 'site');

// ---------------------------------------------------------------- markdown

const escapeHtml = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function stripInline(s) {
  return s
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/[*_]/g, (m) => (m === '*' ? '' : m));
}

export function slugify(text) {
  return stripInline(text)
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/**
 * ctx: { src: repo-relative source path, links: (href) => {href, cls?, external?} }
 */
function inline(raw, ctx) {
  const codes = [];
  let s = raw.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _t, body) => {
    codes.push(`<code>${escapeHtml(body.trim())}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = escapeHtml(s);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text, href) => {
    const r = ctx.link(href.replace(/&amp;/g, '&'));
    if (r.external) return `${text} (<code>${escapeHtml(r.href)}</code>)`;
    const cls = r.cls ? ` class="${r.cls}"` : '';
    return `<a href="${escapeHtml(r.href)}"${cls}>${text}</a>`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[\s(])_([^_\s][^_]*)_(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
}

const FENCE = /^\s*```/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

const indentOf = (l) => l.match(/^ */)[0].length;

function splitRow(line) {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  // split on pipes that are not escaped
  return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

function startsBlock(lines, i) {
  const l = lines[i];
  return (
    FENCE.test(l) ||
    HEADING.test(l) ||
    LIST.test(l) ||
    /^\s*>/.test(l) ||
    RULE.test(l) ||
    (l.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))
  );
}

/** Returns an array of {type, html}. `ctx.headings` collects headings. */
function blocks(lines, ctx) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    if (FENCE.test(line)) {
      const lang = line.trim().slice(3).trim().split(/\s+/)[0];
      const fenceIndent = indentOf(line);
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        body.push(lines[i].slice(Math.min(fenceIndent, indentOf(lines[i]))));
        i++;
      }
      i++;
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
      out.push({
        type: 'pre',
        html: `<pre tabindex="0"><code${cls}>${escapeHtml(body.join('\n'))}</code></pre>`,
      });
      continue;
    }

    const h = line.match(HEADING);
    if (h) {
      const level = h[1].length;
      const text = h[2];
      const id = ctx.uniqueId(slugify(text));
      ctx.headings.push({ level, text: stripInline(text), id });
      out.push({ type: 'h', html: `<h${level} id="${id}">${inline(text, ctx)}</h${level}>` });
      i++;
      continue;
    }

    if (RULE.test(line) && !LIST.test(line)) {
      out.push({ type: 'hr', html: '<hr>' });
      i++;
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      const th = head.map((c) => `<th scope="col">${inline(c, ctx)}</th>`).join('');
      const trs = rows
        .map((r) => `<tr>${head.map((_, k) => `<td>${inline(r[k] ?? '', ctx)}</td>`).join('')}</tr>`)
        .join('\n');
      out.push({
        type: 'table',
        html: `<div class="table-wrap" role="region" aria-label="Scrollable table" tabindex="0"><table>\n<thead><tr>${th}</tr></thead>\n<tbody>\n${trs}\n</tbody>\n</table></div>`,
      });
      continue;
    }

    if (/^\s*>/.test(line)) {
      const q = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        q.push(lines[i].replace(/^\s*> ?/, ''));
        i++;
      }
      const inner = blocks(q, ctx)
        .map((b) => b.html)
        .join('\n');
      out.push({ type: 'quote', html: `<blockquote>\n${inner}\n</blockquote>` });
      continue;
    }

    const lm = line.match(LIST);
    if (lm) {
      const base = lm[1].length;
      const ordered = /\d/.test(lm[2]);
      const start = ordered ? parseInt(lm[2], 10) : 1;
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(LIST);
        if (!m || m[1].length !== base || /\d/.test(m[2]) !== ordered) break;
        const contentIndent = base + m[2].length + 1;
        const body = [m[3]];
        i++;
        while (i < lines.length) {
          const l = lines[i];
          if (!l.trim()) {
            // blank: part of the item only if the next non-blank line is indented deeper
            let j = i;
            while (j < lines.length && !lines[j].trim()) j++;
            if (j < lines.length && indentOf(lines[j]) > base) {
              body.push('');
              i++;
              continue;
            }
            break;
          }
          if (indentOf(l) > base) {
            body.push(l.slice(Math.min(contentIndent, indentOf(l))));
            i++;
            continue;
          }
          // lazy continuation of a paragraph
          if (indentOf(l) <= base && !startsBlock(lines, i) && body[body.length - 1].trim()) {
            body.push(l.trim());
            i++;
            continue;
          }
          break;
        }
        items.push(body);
        // skip one blank line between items of the same list
        let j = i;
        while (j < lines.length && !lines[j].trim()) j++;
        if (j > i && j < lines.length) {
          const nm = lines[j].match(LIST);
          if (nm && nm[1].length === base && /\d/.test(nm[2]) === ordered) i = j;
        }
      }
      const lis = items.map((body) => {
        const bs = blocks(body, ctx);
        const inner =
          bs.length === 1 && bs[0].type === 'p'
            ? bs[0].html.replace(/^<p>|<\/p>$/g, '')
            : '\n' + bs.map((b) => b.html).join('\n') + '\n';
        return `<li>${inner}</li>`;
      });
      const tag = ordered ? 'ol' : 'ul';
      const startAttr = ordered && start !== 1 ? ` start="${start}"` : '';
      out.push({ type: 'list', html: `<${tag}${startAttr}>\n${lis.join('\n')}\n</${tag}>` });
      continue;
    }

    // paragraph
    const para = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) {
      para.push(lines[i].trim());
      i++;
    }
    out.push({ type: 'p', html: `<p>${inline(para.join(' '), ctx)}</p>` });
  }
  return out;
}

/**
 * Convert markdown to HTML.
 * opts.src: repo-relative path of the source file (for link resolution)
 * opts.link: (href) => {href, cls?, external?}  (default: unchanged)
 */
export function markdownToHtml(md, opts = {}) {
  const seen = new Map();
  const ctx = {
    headings: [],
    link: opts.link ?? ((href) => ({ href })),
    uniqueId(id) {
      const n = seen.get(id) ?? 0;
      seen.set(id, n + 1);
      return n === 0 ? id : `${id}-${n}`;
    },
  };
  const html = blocks(md.replace(/\r\n/g, '\n').split('\n'), ctx)
    .map((b) => b.html)
    .join('\n');
  return { html, headings: ctx.headings };
}

// ---------------------------------------------------------------- site model

const read = (p) => readFileSync(join(ROOT, p), 'utf8');

/** Split README into the intro (before the first h2) and h2 sections (fence-aware). */
export function splitReadme(md) {
  const lines = md.split('\n');
  const sections = [];
  let cur = { title: null, lines: [] };
  let fence = false;
  for (const l of lines) {
    if (/^```/.test(l.trim())) fence = !fence;
    const m = !fence && l.match(/^## (.*)$/);
    if (m) {
      sections.push(cur);
      cur = { title: m[1].trim(), lines: [l] };
    } else cur.lines.push(l);
  }
  sections.push(cur);
  return sections;
}

const START_TITLES = new Set(['Install', 'Try it in this repository', 'Commands']);

const NAV = [
  ['index.html', 'Home'],
  ['getting-started.html', 'Getting started'],
  ['how-it-works.html', 'How it works'],
  ['reference.html', 'Reference'],
  ['decisions.html', 'Decisions'],
  ['status.html', 'Status'],
  ['codex.html', 'Codex'],
];

const PAGE_OF_DOC = {
  'README.md': 'getting-started.html',
  'docs/how-it-works.md': 'how-it-works.html',
  'docs/decisions.md': 'decisions.html',
  'docs/STATUS.md': 'status.html',
  'docs/codex.md': 'codex.html',
};

function layout({ file, title, description, body, toc }) {
  const nav = NAV.map(
    ([href, label]) =>
      `<li><a href="${href}"${href === file ? ' aria-current="page"' : ''}>${label}</a></li>`,
  ).join('');
  const tocHtml =
    toc && toc.length > 2
      ? `<details class="toc"><summary>On this page</summary><ul>${toc
          .map((h) => `<li><a href="#${h.id}">${escapeHtml(h.text)}</a></li>`)
          .join('')}</ul></details>`
      : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="stylesheet" href="style.css">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site-header">
<div class="wrap">
<a class="brand" href="index.html">octane-anything</a>
<nav aria-label="Primary"><ul>${nav}<li><a class="repo-link" href="${GITHUB_URL}">Repository</a></li></ul></nav>
</div>
</header>
<main id="main" class="wrap">
${tocHtml}
${body}
</main>
<footer class="site-footer">
<div class="wrap">
<p>MIT licensed. Unofficial: not affiliated with or endorsed by the Octane project.</p>
<p>Source: <a class="repo-link" href="${GITHUB_URL}">${GITHUB_URL}</a></p>
</div>
</footer>
</body>
</html>
`;
}

export function build() {
  const readme = read('README.md');
  const sections = splitReadme(readme);

  // Which page does each README section live on, and which ids does it get?
  const startMd = [];
  const refMd = [];
  for (const s of sections) {
    const text = s.lines.join('\n');
    if (s.title === null) startMd.push(text.replace(/^# .*\n+/, ''));
    else if (START_TITLES.has(s.title)) startMd.push(text);
    else refMd.push(text);
  }

  // README anchor -> page
  const anchorPage = new Map();
  for (const [file, md] of [
    ['getting-started.html', startMd.join('\n')],
    ['reference.html', refMd.join('\n')],
  ]) {
    for (const h of markdownToHtml(md).headings) anchorPage.set(h.id, file);
  }

  const makeLink = (srcPath, ownPage) => (href) => {
    if (/^https?:\/\//.test(href)) {
      if (/^https:\/\/(www\.)?npmjs\.com\//.test(href)) return { href };
      return { href, external: true };
    }
    const [pathPart, hash = ''] = href.split('#');
    const frag = hash ? `#${hash}` : '';
    if (!pathPart) {
      const page = srcPath === 'README.md' ? anchorPage.get(hash) : ownPage;
      if (page) return { href: page === ownPage ? frag : `${page}${frag}` };
      return { href: `${GITHUB_URL}/blob/main/${srcPath}${frag}`, cls: 'repo-link' };
    }
    const target = posix.normalize(posix.join(posix.dirname(srcPath), pathPart));
    const page = PAGE_OF_DOC[target];
    if (page) {
      if (target === 'README.md' && hash) {
        const p = anchorPage.get(hash) ?? page;
        return { href: `${p}${frag}` };
      }
      return { href: `${page}${frag}` };
    }
    return { href: `${GITHUB_URL}/blob/main/${target}${frag}`, cls: 'repo-link' };
  };

  mkdirSync(SITE, { recursive: true });
  const write = (name, html) => writeFileSync(join(SITE, name), html);

  const docPage = ({ file, title, description, md, src, ownPage = file }) => {
    const { html, headings } = markdownToHtml(md, { src, link: makeLink(src, ownPage) });
    // demote nothing: markdown h1 (if present) is the page title; otherwise add one
    const hasH1 = headings.some((h) => h.level === 1);
    const body = `${hasH1 ? '' : `<h1>${escapeHtml(title)}</h1>\n`}${html}`;
    write(file, layout({ file, title: `${title} - octane-anything`, description, body, toc: headings.filter((h) => h.level === 2) }));
  };

  docPage({
    file: 'getting-started.html',
    title: 'Getting started',
    description: 'Install octane-anything, try the demo units and learn the commands.',
    md: startMd.join('\n'),
    src: 'README.md',
  });
  docPage({
    file: 'reference.html',
    title: 'Reference',
    description: 'What a pass means, fake clock, fuzzing, confidence, SSR, sources and limits.',
    md: refMd.join('\n'),
    src: 'README.md',
  });
  docPage({
    file: 'how-it-works.html',
    title: 'How it works',
    description: 'Unit files, scenarios, observations, adapters, fuzzing and the gate checks.',
    md: read('docs/how-it-works.md'),
    src: 'docs/how-it-works.md',
  });
  docPage({
    file: 'decisions.html',
    title: 'Decisions',
    description: 'Where the build departed from the original design, and why.',
    md: read('docs/decisions.md'),
    src: 'docs/decisions.md',
  });
  docPage({
    file: 'status.html',
    title: 'Status',
    description: 'What was actually run, what was found, and what is not verified.',
    md: read('docs/STATUS.md'),
    src: 'docs/STATUS.md',
  });
  docPage({
    file: 'codex.html',
    title: 'Codex',
    description: 'Using octane-anything from Codex.',
    md: read('docs/codex.md'),
    src: 'docs/codex.md',
  });

  // ---- landing page
  const fences = (md) => [...md.matchAll(/```(\w*)\n([\s\S]*?)```/g)].map((m) => ({ lang: m[1], body: m[2].replace(/\n$/, '') }));
  const sec = (t) => sections.find((s) => s.title === t).lines.join('\n');
  const installFence = fences(sec('Install'))[0];
  const tryFences = fences(sec('Try it in this repository'));
  const pre = (f) => `<pre tabindex="0"><code class="language-${f.lang}">${escapeHtml(f.body)}</code></pre>`;
  const quickstart = [
    '<p>Clone and build (Node 22.22.2 or newer):</p>',
    pre(installFence),
    '<p>A port that looks right but resets to 0 instead of the start value. <code>diff</code> shows the first place it differs:</p>',
    pre(tryFences[0]),
    pre(tryFences[1]),
    '<p>The correct port, then the gate:</p>',
    pre(tryFences[2]),
    pre(tryFences[3]),
  ].join('\n');

  const sourcesSection = sec('Sources');
  const tableMd = sourcesSection.split('\n').filter((l) => l.trim().startsWith('|')).join('\n');
  const sourcesTable = markdownToHtml(tableMd, { link: makeLink('README.md', 'index.html') }).html;

  const tpl = read('site/_src/index.html');
  const body = tpl
    .replaceAll('{{QUICKSTART}}', quickstart)
    .replaceAll('{{SOURCES_TABLE}}', sourcesTable)
    .replaceAll('{{GITHUB_URL}}', GITHUB_URL);
  write(
    'index.html',
    layout({
      file: 'index.html',
      title: 'octane-anything: check an Octane port against the original',
      description:
        'Record an original UI component, replay the same interactions on its Octane port, diff, fuzz with held-out cases and gate.',
      body,
    }),
  );

  if (!existsSync(join(SITE, 'style.css'))) throw new Error('site/style.css is missing');
  return NAV.map(([f]) => f);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pages = build();
  console.log(`site built: ${pages.length} pages in ${SITE}`);
  if (GITHUB_URL.includes('OWNER')) console.log('note: GITHUB_URL is still the placeholder (scripts/build-site.mjs)');
}
