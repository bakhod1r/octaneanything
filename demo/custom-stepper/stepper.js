// A class-based widget, the shape many jQuery-era and design-system widgets use:
// new Stepper(element, options), stepper.setOptions(options), stepper.destroy().
// No built-in adapter knows this shape, so the unit uses a custom adapter.
export class Stepper {
  constructor(element, options) {
    this.el = element;
    this.options = { min: 0, max: 10, value: 0, ...options };
    this.value = this.options.value;
    this.el.classList.add('stepper');
    this.el.innerHTML = '<button data-act="dec" aria-label="Decrease">-</button><span class="value"></span><button data-act="inc" aria-label="Increase">+</button>';
    this.onClick = (e) => {
      const act = e.target.closest('[data-act]')?.getAttribute('data-act');
      if (act === 'inc') this.set(this.value + 1);
      if (act === 'dec') this.set(this.value - 1);
    };
    this.el.addEventListener('click', this.onClick);
    this.paint();
  }
  set(v) {
    const next = Math.max(this.options.min, Math.min(this.options.max, v));
    if (next === this.value) return;
    this.value = next;
    this.paint();
    this.options.onChange?.(next);
  }
  setOptions(options) {
    this.options = { ...this.options, ...options };
    this.set(this.value);
    this.paint();
  }
  paint() {
    this.el.querySelector('.value').textContent = String(this.value);
    this.el.querySelector('[data-act="dec"]').disabled = this.value <= this.options.min;
    this.el.querySelector('[data-act="inc"]').disabled = this.value >= this.options.max;
  }
  destroy() {
    this.el.removeEventListener('click', this.onClick);
    this.el.innerHTML = '';
    this.el.classList.remove('stepper');
  }
}
