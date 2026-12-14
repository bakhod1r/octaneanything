import { useState, forwardRef } from 'react';
import type { ButtonHTMLAttributes } from 'react';
type P = ButtonHTMLAttributes<HTMLButtonElement> & { tone?: string };
function Inner({ onClick, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...rest} onClick={onClick}>{children}</button>;
}
export function R({ tone = 'a', className, onClick, children, ...rest }: P) {
  const [log, setLog] = useState('');
  return (
    <section className={'wrap ' + (className ?? '')} data-tone={tone}>
      <Inner {...rest} onClick={(e) => { setLog(log + 'i'); onClick?.(e); }}>{children ?? 'go'}</Inner>
      <output>{log}</output>
    </section>
  );
}
