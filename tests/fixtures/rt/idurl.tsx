import { useId, useState } from 'react';
export function I({ name = 'x' }: { name?: string }) {
  const a = useId();
  const b = useId();
  const [on, setOn] = useState(false);
  return (
    <form>
      <label htmlFor={a}>First</label>
      <input id={a} aria-describedby={b} />
      <label htmlFor={b}>Second</label>
      <input id={b} />
      <p id={b + '-hint'}>{name}</p>
      <svg width="10" height="10"><defs><clipPath id={a + '-clip'}><rect width="5" height="5" /></clipPath></defs><rect width="10" height="10" clipPath={'url(#' + a + '-clip)'} fill={'url(#' + b + ')'} /></svg>
      <a href={'#' + b}>jump</a>
      <button type="button" aria-controls="pane-1" onClick={() => setOn(!on)}>toggle</button>
      <div id="pane-1" hidden={!on}>pane</div>
      <span id=":r0:">collide</span>
    </form>
  );
}
