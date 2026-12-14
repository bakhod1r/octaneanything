import { Component, ElementRef, inject, signal } from '@angular/core';
@Component({
  selector: 'app-toggle',
  standalone: true,
  template: `<button (click)="flip()">{{ on() ? 'On' : 'Off' }}</button>`,
})
export class Toggle {
  private el = inject(ElementRef);
  on = signal(false);
  flip() { this.on.set(!this.on()); this.el.nativeElement.setAttribute('aria-expanded', String(this.on())); this.el.nativeElement.classList.toggle('open', this.on()); }
}
