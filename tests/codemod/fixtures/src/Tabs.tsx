import { Children, cloneElement, isValidElement, useState, type ReactElement, type ReactNode } from 'react';
export function Tab({ title, active, onPick, children }: { title: string; active?: boolean; onPick?: () => void; children?: ReactNode }) {
  return <section><button aria-pressed={!!active} onClick={onPick}>{title}</button>{active ? <div>{children}</div> : null}</section>;
}
export function Tabs({ children }: { children: ReactNode }) {
  const [sel, setSel] = useState(0);
  return <div className="tabs">{Children.map(children, (c, i) => isValidElement(c) ? cloneElement(c as ReactElement<any>, { active: i === sel, onPick: () => setSel(i) }) : c)}</div>;
}
export function TabsDemo() {
  return <Tabs><Tab title="One">first</Tab><Tab title="Two">second</Tab></Tabs>;
}
