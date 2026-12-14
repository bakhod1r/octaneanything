import React from 'react';

export function Guards({ items, count, a, b, total }: { items?: string[]; count: number; a?: object; b?: object; total: number }) {
  return (
    <div>
      {items && items.length > 0 && <ul />}
      {count && <b />}
      {a && b && <i />}
      {total && total > 0 && <u />}
    </div>
  );
}
