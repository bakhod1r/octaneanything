import { createContext, useContext } from 'react';
const ThemeContext = createContext('light');
export function ThemeProvider({ theme = 'light', children }) { return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>; }
export function ThemedButton({ children, onClick }) { const theme = useContext(ThemeContext); return <button className={`btn btn-${theme}`} onClick={onClick}>{children}</button>; }
