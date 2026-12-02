import { useCallback, useEffect, useRef, useState } from 'react';
import { MessageSquarePlus } from 'lucide-react';
import { registerComposerWebReference, useComposerContext } from '../workspace/composer-context.tsx';
import type { IabPanelRequest, IabPanelState } from './iab-protocol.ts';
import { iabTabReference } from './iab-references.ts';

function IabTabButton({ sessionId, tab, selected, choose }: {
  sessionId: string; tab: IabPanelState['tabs'][number]; selected: boolean; choose(): void;
}) {
  const composer = useComposerContext();
  const reference = iabTabReference(sessionId, tab), path = reference?.path, label = reference?.label;
  const hostId = composer?.hostId, threadId = composer?.threadId;
  useEffect(() => {
    if (hostId && threadId && path && label) return registerComposerWebReference(hostId, threadId,
      'iab:' + sessionId + ':' + tab.id, { kind: 'web', label, path });
  }, [hostId, threadId, sessionId, tab.id, path, label]);
  return <button type="button" aria-pressed={selected} title={tab.url} onClick={choose}>{tab.title || 'New tab'}</button>;
}

/** A view of the same tabs controlled by the original Browser plugin. Removing
 * this view stops polling; its pages and ongoing agent work belong to Yard. */
export function IabBrowserPanel({ sessionId, request }: { sessionId: string; request(value: IabPanelRequest): Promise<IabPanelState> }) {
  const composer = useComposerContext();
  const [state, setState] = useState<IabPanelState>({ tabs: [] }), [error, setError] = useState('');
  const [address, setAddress] = useState<string | undefined>(), [text, setText] = useState('');
  const pending = useRef(false), current = useRef({ sessionId, request });
  const queue = useRef(Promise.resolve());
  current.current = { sessionId, request };
  const run = useCallback(async (operation: IabPanelRequest['operation'], extra: Partial<IabPanelRequest> = {}) => {
    if (pending.current && operation === 'state') return;
    const owner = current.current;
    const work = queue.current.then(async () => {
      if (current.current.sessionId !== owner.sessionId) return;
      pending.current = true;
      try {
        const value = await owner.request({ sessionId: owner.sessionId, operation, ...extra });
        if (current.current.sessionId === owner.sessionId) { setState(value); setError(''); }
      } catch (cause) { if (current.current.sessionId === owner.sessionId) setError((cause as Error).message); }
      finally { pending.current = false; }
    });
    queue.current = work.catch(() => {});
    await work;
  }, []);
  useEffect(() => {
    setState({ tabs: [] }); setAddress(undefined); setError('');
    void run('state');
    const timer = setInterval(() => { void run('state'); }, 1500);
    return () => clearInterval(timer);
  }, [sessionId, run]);
  const selected = state.tabs.find(tab => tab.id === state.selectedTabId);
  const selectedReference = selected && iabTabReference(sessionId, selected);
  return <section aria-label="Yard Browser" data-codex-character-input-boundary style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, gap: 8, padding: 8 }}>
    <nav aria-label="Browser tabs" style={{ display: 'flex', gap: 4, overflowX: 'auto' }}>
      {state.tabs.map(tab => <IabTabButton key={tab.id} sessionId={sessionId} tab={tab} selected={tab.id === state.selectedTabId}
        choose={() => { setAddress(undefined); void run('select', { tabId: tab.id }); }} />)}
      <button type="button" aria-label="New browser tab" onClick={() => { setAddress(undefined); void run('new'); }}>＋</button>
    </nav>
    <form style={{ display: 'flex', gap: 4 }} aria-label="Browser navigation" onSubmit={event => {
      event.preventDefault(); void run('navigate', { tabId: selected?.id, url: address ?? selected?.url ?? 'about:blank' }); setAddress(undefined);
    }}>
      <button type="button" aria-label="Reload browser tab" disabled={!selected} onClick={() => { void run('reload', { tabId: selected?.id }); }}>↻</button>
      <input aria-label="Browser URL" value={address ?? selected?.url ?? ''} onChange={e => setAddress(e.target.value)} spellCheck={false} style={{ flex: 1, minWidth: 0 }} placeholder="https://example.com" />
      <button type="submit">Go</button>
      {composer?.insertReference && <button type="button" aria-label="Add selected browser tab to chat" title="Add to chat"
        disabled={!selectedReference} onClick={() => { if (selectedReference) composer.insertReference!(selectedReference); }}><MessageSquarePlus size={16} aria-hidden="true" /></button>}
      <button type="button" aria-label="Close browser tab" disabled={!selected} onClick={() => { void run('close', { tabId: selected?.id }); }}>×</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {!selected && <p>新建一个标签页，或在聊天中让 Browser 打开网页。页面由 Yard 保留，关闭此面板后仍可继续。</p>}
    {state.frame && <div style={{ flex: 1, minHeight: 0, overflow: 'auto', background: '#fff' }}>
      <img src={state.frame.image} alt={selected?.title || 'Browser page'} draggable={false} tabIndex={0}
        style={{ width: '100%', display: 'block', outlineOffset: -2 }}
        onClick={event => {
          const bounds = event.currentTarget.getBoundingClientRect(), frame = state.frame!;
          void run('click', { tabId: selected?.id, x: (event.clientX - bounds.left) / bounds.width * frame.width, y: (event.clientY - bounds.top) / bounds.height * frame.height });
        }}
        onKeyDown={event => {
          if (event.ctrlKey || event.altKey || event.metaKey) return;
          if (['Tab', 'Enter', 'Backspace', 'Delete', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
            event.preventDefault(); void run('key', { tabId: selected?.id, key: event.key });
          } else if (event.key.length === 1) { event.preventDefault(); void run('text', { tabId: selected?.id, text: event.key }); }
        }} />
    </div>}
    {selected && <form style={{ display: 'flex', gap: 4 }} onSubmit={event => { event.preventDefault(); void run('text', { tabId: selected.id, text }); setText(''); }}>
      <input aria-label="Text for focused browser field" value={text} onChange={e => setText(e.target.value)} placeholder="向网页中选中的输入框填写文字" style={{ flex: 1, minWidth: 0 }} />
      <button type="submit">输入</button>
    </form>}
  </section>;
}
