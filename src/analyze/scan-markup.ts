import type { RiskRemap, RiskSink } from './common.js';
import { DOCS } from './scan-script.js';

export interface ScriptBlock {
  /** Offset of the script body in the file. */
  start: number;
  body: string;
  attrs: string;
}

/**
 * Splits an SFC (.vue / .svelte) into script blocks and markup with scripts and
 * styles blanked out (offsets preserved). Returns an error on an unterminated block.
 */
export function splitSfc(text: string): { scripts: ScriptBlock[]; markup: string } | { error: string } {
  const scripts: ScriptBlock[] = [];
  let markup = text;
  // strip HTML comments from consideration
  markup = markup.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
  const open = /<(script|style)\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  const blanks: [number, number][] = [];
  while ((m = open.exec(markup)) !== null) {
    const tag = m[1]!.toLowerCase();
    const bodyStart = m.index + m[0].length;
    const close = markup.toLowerCase().indexOf(`</${tag}>`, bodyStart);
    if (close < 0) return { error: `unterminated <${tag}> block at offset ${m.index}` };
    if (tag === 'script') scripts.push({ start: bodyStart, body: text.slice(bodyStart, close), attrs: m[2] ?? '' });
    blanks.push([m.index, close + tag.length + 3]);
    open.lastIndex = close;
  }
  let out = '';
  let last = 0;
  for (const [s, e] of blanks) {
    out += markup.slice(last, s) + markup.slice(s, e).replace(/[^\n]/g, ' ');
    last = e;
  }
  out += markup.slice(last);
  return { scripts, markup: out };
}

function each(re: RegExp, text: string, fn: (m: RegExpExecArray) => void): void {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  let m: RegExpExecArray | null;
  let guard = 0;
  while ((m = g.exec(text)) !== null && guard++ < 10000) {
    fn(m);
    if (m[0].length === 0) g.lastIndex++;
  }
}

/** Strip string literals and comments from script text (same length) so regexes don't match inside them. */
export function codeOnly(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, (m) => {
    if (m.startsWith('/')) return m.replace(/[^\n]/g, ' ');
    return m[0] + m.slice(1, -1).replace(/[^\n]/g, ' ') + m[m.length - 1];
  });
}

const VUE_BUILTIN_DIRECTIVES = new Set(['if', 'else', 'else-if', 'for', 'show', 'model', 'bind', 'on', 'slot', 'html', 'text', 'once', 'memo', 'cloak', 'pre', 'is']);

/** Vue rules over script code (offsets relative to `base`). */
export function vueScriptRisks(raw: string, isSetup: boolean, base: number, sink: RiskSink): void {
  const code = codeOnly(raw);
  const at = (i: number) => base + i;
  each(/\bflush\s*:\s*['"](pre|post|sync)['"]|\b(watchPostEffect|watchSyncEffect)\s*\(/, raw, (m) =>
    sink.add('vue-watch-flush', 'high', `Watcher timing ${m[1] ? `flush: '${m[1]}'` : m[2]}: Vue runs it ${m[1] === 'sync' || m[2] === 'watchSyncEffect' ? 'synchronously on mutation' : m[1] === 'pre' ? 'before the DOM update' : 'after the DOM update'}; hooks effects run after commit, so ordering-sensitive code diverges.`, at(m.index)),
  );
  each(/\bdefineModel\s*[<(]|['"]update:modelValue['"]/, raw, (m) =>
    sink.add('vue-v-model', 'medium', `${m[0].startsWith('define') ? 'defineModel' : 'update:modelValue'}: a two-way model becomes a value prop plus a callback in the port; map it in unit.json "interface", and port a field the owner does not feed back as an uncontrolled input synced from an effect.`, at(m.index), DOCS.controlled),
  );
  each(/\b(provide|inject)\s*\(|^\s*(provide|inject)\s*:/m, code, (m) =>
    sink.add('vue-provide-inject', 'medium', `${m[1] ?? m[2]}: Vue DI becomes context (createContext + <Ctx value>); injected refs stay reactive in Vue, context values do not unless state is lifted.`, at(m.index), DOCS.context),
  );
  each(/^\s*(mixins|extends)\s*:/m, code, (m) =>
    sink.add('vue-mixin', 'high', `${m[1]}: merged option sets with implicit precedence; inline them as custom hooks before porting.`, at(m.index)),
  );
  each(/^\s*directives\s*:|\bconst\s+(v[A-Z]\w*)\s*[:=]/m, code, (m) =>
    sink.add('vue-custom-directive', 'high', `Custom directive ${m[1] ?? '(directives option)'}: no hooks counterpart; rewrite as a ref callback with an effect.`, at(m.index)),
  );
  each(/\buseSlots\s*\(|\$slots\b/, code, (m) =>
    sink.add('vue-slot', 'medium', 'Programmatic slot access: slots become children/render-prop props; inspecting them needs descriptorChildren.', at(m.index), DOCS.children),
  );
  each(/\buseTemplateRef\s*\(|\$refs\b/, code, (m) =>
    sink.add('vue-template-ref', 'medium', 'Template ref access: becomes a ref passed as a prop / useRef.', at(m.index), DOCS.refsAreProps),
  );
  if (!isSetup) {
    const m = /^\s*(data\s*\(|methods\s*:|computed\s*:|watch\s*:|mounted\s*\(|created\s*\()/m.exec(code);
    if (m)
      sink.add('vue-options-api', 'medium', 'Options API component: `this`-based data/methods/computed/lifecycle must be regrouped into hooks.', at(m.index));
  }
}

export function vueTemplateRisks(markup: string, sink: RiskSink): void {
  each(/<(Transition|transition|TransitionGroup|transition-group)\b/, markup, (m) =>
    sink.add('vue-transition', 'high', `<${m[1]}>: enter/leave classes keep removed nodes in the DOM until the animation ends; a hooks port unmounts immediately. Needs @octanejs/transition-group or motion.`, m.index),
  );
  each(/<(KeepAlive|keep-alive)\b/, markup, (m) =>
    sink.add('vue-keep-alive', 'high', `<${m[1]}>: cached inactive component instances (activated/deactivated); closest is Octane's Activity, behavior differs.`, m.index),
  );
  each(/<(Teleport|teleport)\b/, markup, (m) =>
    sink.add('vue-teleport', 'medium', `<${m[1]}>: becomes createPortal; check target lifecycle and disabled prop.`, m.index, DOCS.portal),
  );
  each(/\bv-model(?::([\w-]+))?(?=[\s=>])/, markup, (m) =>
    sink.add('vue-v-model', 'medium', `v-model${m[1] ? ':' + m[1] : ''}: a two-way binding (modelValue + onUpdate:modelValue) becomes a value prop plus a callback in the port; map it in unit.json "interface", and a field the parent does not feed back must be ported as an uncontrolled input synced from an effect.`, m.index, DOCS.controlled),
  );
  each(/\bv-model(?::[\w-]+)?((?:\.\w+)+)/, markup, (m) =>
    sink.add('vue-v-model-modifier', 'medium', `v-model${m[1]}: modifiers (lazy = change event, trim, number) must be reproduced by hand on a controlled input.`, m.index, DOCS.controlled),
  );
  each(/\s:?ref\s*=\s*["']/, markup, (m) =>
    sink.add('vue-template-ref', 'medium', 'Template ref: becomes a ref passed as a prop / useRef.', m.index + 1, DOCS.refsAreProps),
  );
  each(/\sv-([a-z][\w-]*)/, markup, (m) => {
    const name = m[1]!.split(/[:.]/)[0]!;
    if (!VUE_BUILTIN_DIRECTIVES.has(name))
      sink.add('vue-custom-directive', 'high', `v-${name}: custom directive; rewrite as a ref callback with an effect.`, m.index + 1);
  });
  each(/<slot\b([^>]*)>/, markup, (m) => {
    const scoped = /\s(:[\w-]+|v-bind)/.test(m[1] ?? '');
    sink.add(scoped ? 'vue-scoped-slot' : 'vue-slot', scoped ? 'medium' : 'info', scoped ? 'Scoped slot: becomes a render-prop function prop.' : '<slot>: becomes children / a named render prop.', m.index, DOCS.children);
  });
  each(/\s(v-slot(?::[\w-]+)?|#[\w-]+)\s*=\s*["']/, markup, (m) =>
    sink.add('vue-scoped-slot', 'medium', `${m[1]}="…": consumes a scoped slot; becomes a render-prop function.`, m.index + 1, DOCS.children),
  );
}

const RUNES = new Set(['state', 'derived', 'effect', 'props', 'bindable', 'inspect', 'host', 'slots', 'restProps', 'props']);

export function svelteScriptRisks(code: string, base: number, sink: RiskSink): void {
  const at = (i: number) => base + i;
  each(/^\s*\$:/m, code, (m) =>
    sink.add('svelte-reactive-statement', 'high', '`$:` reactive statement (Svelte 4): reruns by compile-time dependency analysis in topological order; becomes derived values / effects with explicit ordering.', at(m.index + m[0].indexOf('$'))),
  );
  each(/\bfrom\s+['"]svelte\/store['"]/, code, (m) =>
    sink.add('svelte-store', 'medium', 'svelte/store: writable/readable/derived stores become state + context or a store binding (useSyncExternalStore, @octanejs/zustand).', at(m.index)),
  );
  each(/\$derived(\.by)?\s*\(/, code, (m) =>
    sink.add('svelte-rune-derived', 'medium', `$derived${m[1] ?? ''}: lazily recomputed signal; becomes a value computed in render or useMemo.`, at(m.index)),
  );
  each(/\$effect(\.pre|\.root)?\s*\(/, code, (m) =>
    sink.add('svelte-rune-effect', 'medium', `$effect${m[1] ?? ''}: auto-tracked${m[1] === '.pre' ? ', runs before DOM update' : ''}; becomes useEffect${m[1] === '.pre' ? '/useLayoutEffect' : ''} (Octane infers dependencies, check the inferred set).`, at(m.index), DOCS.deps),
  );
  each(/\b(setContext|getContext|hasContext|getAllContexts)\s*\(/, code, (m) =>
    sink.add('svelte-context', 'medium', `${m[1]}: becomes createContext + <Ctx value> / useContext.`, at(m.index), DOCS.context),
  );
  each(/\bcreateEventDispatcher\s*\(/, code, (m) =>
    sink.add('svelte-event-dispatcher', 'medium', 'createEventDispatcher: component events become callback props (onX); CustomEvent detail shape changes.', at(m.index)),
  );
  storeRefs(code, base, sink);
}

function storeRefs(code: string, base: number, sink: RiskSink): void {
  each(/(?<![\w$.])\$([a-zA-Z_]\w*)\b(?!\s*:)/, code, (m) => {
    if (!RUNES.has(m[1]!))
      sink.add('svelte-store', 'medium', `$${m[1]}: store auto-subscription; becomes a subscription hook (useSyncExternalStore).`, base + m.index);
  });
}

export function svelteMarkupRisks(markup: string, sink: RiskSink): void {
  each(/\sbind:(\w+)/, markup, (m) =>
    sink.add('svelte-bind', 'medium', m[1] === 'this' ? 'bind:this: becomes a ref.' : `bind:${m[1]}: two-way binding becomes a controlled value + onInput/callback prop.`, m.index + 1, m[1] === 'this' ? DOCS.refsAreProps : DOCS.controlled),
  );
  each(/\suse:([\w.]+)/, markup, (m) =>
    sink.add('svelte-action', 'high', `use:${m[1]} action: imperative node lifecycle (update/destroy); rewrite as a ref callback with an effect.`, m.index + 1),
  );
  each(/\s(transition|in|out|animate):([\w.]+)/, markup, (m) =>
    sink.add('svelte-transition', 'high', `${m[1]}:${m[2]}: Svelte keeps outroing nodes in the DOM until the transition ends; a hooks port removes them immediately unless a transition library is used.`, m.index + 1),
  );
  each(/\{#await\b/, markup, (m) =>
    sink.add('svelte-await', 'medium', '{#await}: becomes use() inside @try/@pending (Suspense); pending/catch states and race behavior differ.', m.index),
  );
  // store auto-subscriptions in markup expressions
  each(/\{[^{}]*\}/, markup, (m) => {
    if (!/^\{[#/:@]/.test(m[0])) storeRefs(m[0], m.index, sink);
  });
}

export function angularTemplateRisks(tpl: string, base: number, sink: RiskSink, where: string): void {
  const at = (i: number) => base + i;
  each(/\|\s*async\b/, tpl, (m) =>
    sink.add('angular-async-pipe', 'high', `async pipe${where}: subscribes to an Observable/Promise in the template; becomes a subscription hook or use(), with different timing.`, at(m.index)),
  );
  const pipes = new Set<string>();
  each(/(?<!\|)\|(?!\|)\s*([a-zA-Z]\w*)/, tpl, (m) => {
    if (m[1] !== 'async' && !pipes.has(m[1]!)) {
      pipes.add(m[1]!);
      sink.add('angular-pipe', 'medium', `Pipe "${m[1]}"${where}: becomes a function call (memoize impure/expensive ones).`, at(m.index));
    }
  });
  each(/\*(ng(?:If|For|Switch\w*|TemplateOutlet|ComponentOutlet))\b/, tpl, (m) =>
    sink.add('angular-structural-directive', 'medium', `*${m[1]}${where}: becomes @if/@for (ngFor trackBy -> key).`, at(m.index)),
  );
  each(/\s\*([a-zA-Z]\w*)/, tpl, (m) => {
    if (!/^ng(If|For|Switch\w*|TemplateOutlet|ComponentOutlet)$/.test(m[1]!))
      sink.add('angular-custom-directive', 'high', `*${m[1]}${where}: custom structural directive; no hooks counterpart.`, at(m.index + 1));
  });
  each(/<ng-content\b/, tpl, (m) =>
    sink.add('angular-content-projection', 'medium', `<ng-content>${where}: becomes children / named render props (select= slots need explicit props).`, at(m.index), DOCS.children),
  );
  each(/\[\(ngModel\)\]|\[formControl(Name)?\]|\[formGroup\]/, tpl, (m) =>
    sink.add('angular-forms', 'medium', `${m[0]}${where}: form binding becomes a controlled input with onInput.`, at(m.index), DOCS.controlled),
  );
}

/** Svelte 4 reuses the Svelte rules where the syntax is the same; runes do not exist there. */
export const svelte4Remap: RiskRemap = (code) => {
  if (code === 'svelte-rune-derived' || code === 'svelte-rune-effect') return null;
  if (code === 'svelte-bind') return { code: 'svelte4-bind-prop' };
  return { code: code.replace(/^svelte-/, 'svelte4-') };
};

/** Named slots, slot props (`<slot x={y}>`, `let:x`) and `slot="name"` consumers: the adapter supports only the default text slot. */
export function svelte4MarkupRisks(markup: string, sink: RiskSink): void {
  const msg = (what: string) => `${what}: the Svelte 4 adapter feeds only the default slot (as one text node); named slots and slot props cannot be recorded, and a port needs render-prop or children props for them.`;
  each(/<slot\b([^>]*)>/, markup, (m) => {
    const attrs = m[1] ?? '';
    if (/\sname\s*=/.test(attrs) || /^name\s*=/.test(attrs.trimStart())) sink.add('svelte4-named-slot', 'high', msg('named <slot>'), m.index, DOCS.children);
    else if (/\s[\w:-]+\s*=|\s\{/.test(attrs)) sink.add('svelte4-named-slot', 'high', msg('<slot> with props'), m.index, DOCS.children);
  });
  each(/\slet:([\w-]+)/, markup, (m) => sink.add('svelte4-named-slot', 'high', msg(`let:${m[1]} (slot props)`), m.index + 1, DOCS.children));
  each(/\sslot\s*=\s*["'][\w-]+["']/, markup, (m) => sink.add('svelte4-named-slot', 'high', msg('slot="…" (fills a named slot)'), m.index + 1, DOCS.children));
}
