import { useLinkedState } from 'octane';
import type { OctaneNode } from 'octane';

// Port of cart-line.component.ts. Angular's model('quantity') becomes a
// `quantity` prop plus an `onQuantityChange` callback; local edits follow the
// prop again whenever the owner passes a new value, as a model input does.
// <ng-content> becomes `children`.
export function CartLine({ price, min = 1, max = 5, quantity = 1, onQuantityChange, children }: {
  price: number;
  min?: number;
  max?: number;
  quantity?: number;
  onQuantityChange?: (quantity: number) => void;
  children?: OctaneNode;
}) @{
  const [qty, setQty] = useLinkedState(quantity, () => quantity);

  function change(delta: number) {
    const next = Math.min(max, Math.max(min, qty + delta));
    if (next === qty) return;
    setQty(next);
    onQuantityChange?.(next);
  }

  <div class="line">
    <span class="name">{children}</span>
    <button aria-label="Decrease" disabled={qty <= min} onClick={() => change(-1)}>-</button>
    <output>{String(qty)}</output>
    <button aria-label="Increase" disabled={qty >= max} onClick={() => change(1)}>+</button>
    <span class="total">{'$' + (price * qty).toFixed(2)}</span>
    @if (qty === max) {
      <small>Limit reached</small>
    }
  </div>
}
