import { createContext, useState } from 'react';
const ThemeCtx = createContext('light');
function Label() {
  return <ThemeCtx.Consumer>{(t) => <p className="label">theme: {t}</p>}</ThemeCtx.Consumer>;
}
export function ThemeBox() {
  const [theme, setTheme] = useState('light');
  return (
    <ThemeCtx.Provider value={theme}>
      <button onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>toggle</button>
      <Label />
    </ThemeCtx.Provider>
  );
}
