import { useState } from 'preact/hooks';

// negative for preact-compat-onchange: core Preact (no compat import) already uses the native change event
export function Core() {
  const [v, setV] = useState('');
  return <input value={v} onChange={(e) => setV((e.target as HTMLInputElement).value)} />;
}
