import { render } from '@solidjs/web';
import { createSignal } from 'solid-js';

export function App() {
  const [n] = createSignal(0);
  return <p>{n()}</p>;
}
render(() => <App />, document.body);
