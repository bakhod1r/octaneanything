let instances = 0;

export class CounterEl extends HTMLElement {
  connectedCallback() {
    instances++;
    this.textContent = String(instances);
    document.body.classList.add('has-counter');
    window.addEventListener('resize', () => this.render());
  }
  render() {}
}
customElements.define('counter-el', CounterEl);
