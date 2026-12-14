// Page shell for the HTML report: inline CSS and JS, a strict CSP, no external requests.
import { createHash } from 'node:crypto';

/** Escape for HTML text and double- or single-quoted attribute values. */
export function esc(s: unknown): string {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export const CSS = `
:root{color-scheme:light dark;--bg:#fff;--fg:#1b1f24;--mut:#57606a;--line:#d0d7de;--card:#f6f8fa;
--pass:#1a7f37;--passbg:#dafbe1;--fail:#cf222e;--failbg:#ffebe9;--warn:#9a6700;--warnbg:#fff8c5;--info:#0969da;--infobg:#ddf4ff;
--add:#dafbe1;--del:#ffebe9;--chg:#fff8c5;--mark:#ffd8b5}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--fg:#e6edf3;--mut:#8d96a0;--line:#30363d;--card:#161b22;
--pass:#3fb950;--passbg:#12261e;--fail:#f85149;--failbg:#2d1214;--warn:#d29922;--warnbg:#272115;--info:#58a6ff;--infobg:#121d2f;
--add:#12261e;--del:#2d1214;--chg:#272115;--mark:#5a3a12}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:1400px;margin:0 auto;padding:16px}
h1,h2,h3{line-height:1.2}
a{color:var(--info)}
code,.mono,.tree{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px}
:focus-visible{outline:3px solid var(--info);outline-offset:2px}
.banner{border:3px solid;border-radius:8px;padding:16px 20px;margin:8px 0 16px}
.banner h1{margin:0 0 6px;font-size:28px;letter-spacing:.02em}
.banner p{margin:4px 0}
.v-pass{border-color:var(--pass);background:var(--passbg)}.v-pass h1{color:var(--pass)}
.v-fail{border-color:var(--fail);background:var(--failbg)}.v-fail h1{color:var(--fail)}
.v-notverified,.v-stale,.v-ungated{border-color:var(--warn);background:var(--warnbg)}.v-notverified h1,.v-stale h1,.v-ungated h1{color:var(--warn)}
.facts{display:grid;grid-template-columns:max-content 1fr;gap:2px 16px;margin:0}
.facts dt{color:var(--mut)}.facts dd{margin:0;word-break:break-all}
table{border-collapse:collapse;width:100%;margin:8px 0}
th,td{border:1px solid var(--line);padding:4px 8px;text-align:left;vertical-align:top}
th{background:var(--card)}
td pre{margin:0;white-space:pre-wrap;word-break:break-word}
.st{font-weight:700;white-space:nowrap}
.st-pass{color:var(--pass)}.st-fail{color:var(--fail)}.st-skip{color:var(--warn)}
.toolbar{position:sticky;top:0;background:var(--bg);border-bottom:1px solid var(--line);padding:8px 0;z-index:2;display:flex;gap:8px;flex-wrap:wrap;align-items:center}
button{font:inherit;padding:4px 10px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg);cursor:pointer}
details.scenario,details.step{border:1px solid var(--line);border-radius:6px;margin:8px 0;background:var(--bg)}
details.scenario>summary,details.step>summary{padding:6px 10px;cursor:pointer;background:var(--card);border-radius:6px}
details.step{margin:6px 10px}
.body{padding:6px 10px}
.pill{display:inline-block;border-radius:10px;padding:0 8px;font-size:12px;font-weight:700;margin-left:6px}
.p-ok{background:var(--passbg);color:var(--pass)}.p-bad{background:var(--failbg);color:var(--fail)}.p-acc{background:var(--infobg);color:var(--info)}.p-warn{background:var(--warnbg);color:var(--warn)}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:0;border:1px solid var(--line);border-radius:4px;overflow:auto;max-height:70vh}
.cols .hd{position:sticky;top:0;background:var(--card);font-weight:700;padding:2px 6px;border-bottom:1px solid var(--line);z-index:1}
.tree{grid-column:1/3}
.row{display:grid;grid-template-columns:1fr 1fr;list-style:none}
summary.row{cursor:pointer}
summary.row::-webkit-details-marker{display:none}
.c{padding:0 6px 0 calc(6px + var(--d,0) * 14px);white-space:pre-wrap;word-break:break-all;border-right:1px solid var(--line);min-height:1.4em}
details.sub>summary .c:first-child::before{content:'▸ ';color:var(--mut)}
details.sub[open]>summary .c:first-child::before{content:'▾ '}
.del{background:var(--del)}.add{background:var(--add)}.chg{background:var(--chg)}.gap{background:repeating-linear-gradient(45deg,transparent 0 6px,var(--card) 6px 12px)}
mark.d{background:var(--mark);color:inherit;border-radius:3px}
.note .c{color:var(--mut);font-style:italic}
.t{color:var(--info)}.an{color:var(--warn)}.tx{color:var(--fg)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.kv td:first-child{width:14%;color:var(--mut)}
.kv td.diffc{background:var(--chg)}
.difflist li{margin:2px 0}
.acc{color:var(--info)}
.hide-same .step.same{display:none}
`;

/** Only operates on the report's own elements; recorded content is never parsed as HTML. */
export const JS = `
(function(){
  var d=document;
  function all(sel){return Array.prototype.slice.call(d.querySelectorAll(sel));}
  function setOpen(v){all('details.scenario,details.step').forEach(function(x){x.open=v;});}
  var e=d.getElementById('expand'),c=d.getElementById('collapse'),o=d.getElementById('onlydiff');
  if(e)e.addEventListener('click',function(){setOpen(true);});
  if(c)c.addEventListener('click',function(){setOpen(false);});
  if(o)o.addEventListener('click',function(){var on=d.body.classList.toggle('hide-same');o.setAttribute('aria-pressed',on?'true':'false');});
})();
`;

const hash = (s: string) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;

/** Full document. `body` must already be escaped markup produced by this module's callers. */
export function page(title: string, body: string): string {
  // default-src 'none': no network, no frames, no images, no fonts. Only this page's own style and script run.
  const csp = `default-src 'none'; style-src ${hash(CSS)}; script-src ${hash(JS)}; img-src 'none'; base-uri 'none'; form-action 'none'`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${esc(csp)}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
${body}
</main>
<script>${JS}</script>
</body>
</html>
`;
}
