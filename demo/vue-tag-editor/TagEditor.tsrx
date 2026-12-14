import { useState } from 'octane';

// Port of TagEditor.vue. Interface map (unit.json): prop `initial` -> `initialTags`,
// emit `change` -> callback `onTagsChange`, emit `full` -> callback `onFull`.
export function TagEditor({ initialTags = [], max = 3, onTagsChange, onFull }: {
  initialTags?: string[];
  max?: number;
  onTagsChange?: (tags: string[]) => void;
  onFull?: () => void;
}) @{
  const [tags, setTags] = useState<string[]>(() => [...initialTags]);
  const [draft, setDraft] = useState('');
  const remaining = max - tags.length;

  function commit(next: string[]) {
    setTags(next);
    onTagsChange?.(next);
  }

  function add() {
    const t = draft.trim();
    if (!t || tags.includes(t) || remaining <= 0) return;
    const next = [...tags, t];
    commit(next);
    setDraft('');
    if (next.length === max) onFull?.();
  }

  <div class="tags">
    @if (tags.length) {
      <ul>
        @for (const t of tags; key t) {
          <li>
            <span>{t}</span>
            <button aria-label={'Remove ' + t} onClick={() => commit(tags.filter((x) => x !== t))}>x</button>
          </li>
        }
      </ul>
    } @else {
      <p class="empty">No tags</p>
    }
    <input
      value={draft}
      aria-label="New tag"
      disabled={remaining <= 0}
      onInput={(e) => setDraft(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          add();
        }
      }}
    />
    <button disabled={remaining <= 0} onClick={add}>Add</button>
    <small>{remaining + ' left'}</small>
  </div>
}
