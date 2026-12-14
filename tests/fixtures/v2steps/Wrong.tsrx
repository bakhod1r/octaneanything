import { useState } from 'octane';
// Planted wrong port: same markup; ignores modifiers and pasted data, drops file types/sizes, tooltip never hides, loads too late.
export function Steps() @{
  const [log, setLog] = useState<string[]>([]);
  const [tip, setTip] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [files, setFiles] = useState('');
  const [text, setText] = useState('');
  const note = (s: string) => setLog((l) => [...l, s]);
  <div>
    <input aria-label="Third" onFocus={() => note('third')} />
    <input aria-label="Second" tabIndex={2} onFocus={() => note('second')} />
    <input aria-label="First" tabIndex={1} onFocus={() => note('first')} />
    <input aria-label="Off" disabled onFocus={() => note('off')} />
    <input aria-label="Gone" hidden onFocus={() => note('gone')} />
    <span tabIndex={-1} onFocus={() => note('minus')}>{'skip'}</span>
    <button type="button" onFocus={() => note('btn')} onClick={() => note('click')} onKeyDown={(e) => note('key:' + e.key)}>{'Mod'}</button>
    <input placeholder="Paste here" value={text} onInput={(e) => setText(e.currentTarget.value)} maxLength={8} />
    <input type="file" aria-label="Upload" multiple onChange={(e) => setFiles(Array.from(e.currentTarget.files ?? []).map((f) => f.name).join(';'))} />
    <span title="Help" onMouseEnter={() => setTip(true)}>{'?'}</span>
    @if (tip) {
      <p role="tooltip">{'Tip'}</p>
    }
    <img alt="Logo" onClick={() => note('logo')} />
    <button type="button" onClick={() => setTimeout(() => setLoaded(true), 5000)}>{'Load'}</button>
    @if (loaded) {
      <p>{'Loaded'}</p>
    }
    <p>{files}</p>
    <p>{log.join(',')}</p>
  </div>
}
