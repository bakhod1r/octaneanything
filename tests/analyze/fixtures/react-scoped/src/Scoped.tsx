import React, { forwardRef } from 'react';

// helpers that are not exported: their risks belong to the units that use them
const Deep = forwardRef<HTMLSpanElement, { n: number }>(function Deep(props, ref) {
  return <span ref={ref}>{props.n}</span>;
});
const Inner = forwardRef<HTMLDivElement, { n: number }>(function Inner(props, ref) {
  return <div ref={ref}><Deep n={props.n} /></div>;
});

export function UsesInner() {
  return <Inner n={1} />;
}

export function Plain() {
  return <p>no helpers here</p>;
}

// unreferenced helper: nobody uses it, so its risk stays shared by the whole file
const Orphan = forwardRef<HTMLDivElement, object>(function Orphan(_p, ref) {
  return <div ref={ref} />;
});
export const keep = Orphan;
