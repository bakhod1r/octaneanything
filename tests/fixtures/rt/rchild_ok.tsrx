import { useState } from 'octane';
function Inner({ onClick, children, ...rest }: any) @{
  <button type="button" {...rest} onClick={onClick}>{children}</button>
}
export function R({ tone = 'a', className, onClick, children, ...rest }: any) @{
  const [log, setLog] = useState('');
  <section class={'wrap ' + (className ?? '')} data-tone={tone}>
    <Inner {...rest} onClick={(e: any) => { setLog(log + 'i'); onClick?.(e); }}>{children ?? 'go'}</Inner>
    <output>{log}</output>
  </section>
}
