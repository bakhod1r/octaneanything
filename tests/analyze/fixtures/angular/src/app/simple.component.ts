import { Component, input } from '@angular/core';
import { HeroComponent } from './hero.component';

@Component({
  selector: 'app-simple',
  standalone: true,
  template: `@if (name()) { <p>{{ name() }}</p> } <i>{{ a || b }}</i>`,
})
export class SimpleComponent {
  name = input('');
}
