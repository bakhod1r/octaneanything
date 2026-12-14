import { memo } from 'react';
import { Button } from './index';

function Inner() {
  return <section><Button label="p" /></section>;
}
export default memo(Inner);
export function helper() { return 1; }
