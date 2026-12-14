import { useState } from 'octane';
export function Steps() @{
  const [log, setLog] = useState<string[]>([]);
  const [tip, setTip] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [files, setFiles] = useState('');
  const [text, setText] = useState('');
  const note = (s: string) => setLog((l) => [...l, s]);
  const mods = (e: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }) =>
    [e.shiftKey ? 'S' : '', e.ctrlKey ? 'C' : '', e.altKey ? 'A' : '', e.metaKey ? 'M' : ''].join('');
  <div>
    <input aria-label="Third" onFocus={() => note('third')} />
    <input aria-label="Second" tabIndex={2} onFocus={() => note('second')} />
    <input aria-label="First" tabIndex={1} onFocus={() => note('first')} />
    <input aria-label="Off" disabled onFocus={() => note('off')} />
    <input aria-label="Gone" hidden onFocus={() => note('gone')} />
    <span tabIndex={-1} onFocus={() => note('minus')}>{'skip'}</span>
    <button type="button" onFocus={() => note('btn')} onClick={(e) => note('click' + mods(e))} onKeyDown={(e) => note('key:' + e.key + mods(e))}>{'Mod'}</button>
    <input placeholder="Paste here" value={text} onInput={(e) => setText(e.currentTarget.value)} onPaste={(e) => note('paste:' + (e as ClipboardEvent).clipboardData!.getData('text'))} maxLength={8} />
    <input type="file" aria-label="Upload" multiple onChange={(e) => setFiles(Array.from(e.currentTarget.files ?? []).map((f) => `${f.name}/${f.type}/${f.size}`).join(';'))} />
    <span title="Help" onMouseEnter={() => setTip(true)} onMouseLeave={() => setTip(false)}>{'?'}</span>
    @if (tip) {
      <p role="tooltip">{'Tip'}</p>
    }
    <img alt="Logo" onClick={() => note('logo')} />
    <button type="button" onClick={() => setTimeout(() => setLoaded(true), 60)}>{'Load'}</button>
    @if (loaded) {
      <p>{'Loaded'}</p>
    }
    <p>{files}</p>
    <p>{log.join(',')}</p>
  </div>
}
