export function Panel({ title, footer, children, icon }) {
  return <section aria-label={title}><header>{icon ? icon() : null}{title}</header><div>{children}</div>{footer && <footer>{footer}</footer>}</section>;
}
