import { Component, computed, input, model } from '@angular/core';

@Component({
  selector: 'app-cart-line',
  standalone: true,
  template: `
    <div class="line">
      <span class="name"><ng-content /></span>
      <button aria-label="Decrease" [disabled]="quantity() <= min()" (click)="change(-1)">-</button>
      <output>{{ quantity() }}</output>
      <button aria-label="Increase" [disabled]="quantity() >= max()" (click)="change(1)">+</button>
      <span class="total">{{ total() }}</span>
      @if (quantity() === max()) {
        <small>Limit reached</small>
      }
    </div>
  `,
})
export class CartLine {
  price = input.required<number>();
  min = input(1);
  max = input(5);
  quantity = model(1);
  total = computed(() => '$' + (this.price() * this.quantity()).toFixed(2));

  change(delta: number) {
    const next = Math.min(this.max(), Math.max(this.min(), this.quantity() + delta));
    if (next !== this.quantity()) this.quantity.set(next);
  }
}
