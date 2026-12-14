export function Z({ onPick }: { onPick?: (v: unknown) => void }) { return <button onClick={() => onPick?.({ v: 0, when: undefined })}>Pick</button>; }
