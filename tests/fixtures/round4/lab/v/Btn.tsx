import type { ButtonHTMLAttributes } from 'react';
export function Btn({ variant = 'primary', ...rest }: { variant?: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button className={'btn ' + variant} {...rest}>Press</button>;
}
