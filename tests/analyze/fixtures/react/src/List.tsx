import { Children, cloneElement, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { Fancy } from 'react-fancy-unknown-widget';
import { Field } from './Field';

export default function List({ rows, children }: { rows: string[]; children: ReactNode }) {
  for (const row of rows) {
    useState(row);
  }
  const kids = Children.map(children, (c) => cloneElement(c as never, { 'data-x': 1 }));
  const save = () => flushSync(() => {});
  return (
    <Dialog.Root>
      <Fancy />
      <Field items={rows} />
      {kids}
      <button onClick={save}>save</button>
    </Dialog.Root>
  );
}
