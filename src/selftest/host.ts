// The "host" selftest fixture: an Angular original that sets attributes imperatively on its host
// element. With `"host": "keep"` the port's single root element stands for the host, and the
// attributes on it are the `host` observation channel. The mutation check runs this fixture for
// that channel only (see `channels`), because only an Angular original has a host element.
import type { Fixture } from './fixtures.js';

const ORIGINAL = `import { Component, ElementRef, inject, signal } from '@angular/core';
@Component({
  selector: 'app-toggle',
  standalone: true,
  template: \`<button (click)="flip()">{{ on() ? 'On' : 'Off' }}</button>\`,
})
export class Toggle {
  private el = inject(ElementRef);
  on = signal(false);
  flip() {
    this.on.set(!this.on());
    this.el.nativeElement.setAttribute('aria-expanded', String(this.on()));
    this.el.nativeElement.classList.toggle('open', this.on());
  }
}
`;

function port(patch: (s: string) => string = (s) => s): string {
  return patch(`import { useState } from 'octane';
export function Toggle() @{
  const [on, setOn] = useState<boolean | null>(null);
  <div aria-expanded={on === null ? undefined : String(on)} class={on ? 'open' : undefined}>
    <button onClick={() => setOn(!on)}>{on ? 'On' : 'Off'}</button>
  </div>
}
`);
}

const swap = (a: string, b: string) => (s: string) => {
  if (!s.includes(a)) throw new Error(`selftest fixture patch not found: ${a}`);
  return s.replace(a, b);
};

export const HOST_FIXTURE: Fixture = {
  source: 'angular',
  label: 'host',
  mutation: true,
  channels: ['host'],
  files: { 'src/toggle.component.ts': ORIGINAL },
  original: { file: 'src/toggle.component.ts', export: 'Toggle' },
  port: { file: 'src/Toggle.tsrx', export: 'Toggle' },
  unitExtra: { host: 'keep' },
  scenarios: [
    { name: 'mount', props: {} },
    { name: 'flip-twice', props: {}, steps: [{ do: 'click', target: { role: 'button' } }, { do: 'click', target: { role: 'button' } }] },
  ],
  correct: port(),
  wrong: [
    { name: 'host class not toggled (keep mode, dom)', source: port(swap(" class={on ? 'open' : undefined}", '')) },
    { name: 'host aria-expanded not set (keep mode, dom)', source: port(swap('aria-expanded={on === null ? undefined : String(on)} ', '')) },
  ],
  // Children host mode: the port has no host element, so what the original sets on it can only
  // be a difference. The DOM below the host is identical, so only the host channel sees it.
  alt: [{
    name: 'no host element (host, children mode)',
    unitExtra: {},
    source: `import { useState } from 'octane';
export function Toggle() @{ const [on, setOn] = useState(false); <button onClick={() => setOn(!on)}>{on ? 'On' : 'Off'}</button> }
`,
  }],
  needs: ['@angular/core', '@angular/compiler', '@angular/compiler-cli', '@angular/platform-browser', 'octane'],
};
