import { A } from './A';
export function B() { return <div>{false && <A />}</div>; }
