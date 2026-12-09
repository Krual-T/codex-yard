import { useEffect, useRef, useState } from 'react';
import { feishuDocumentUrl, feishuMemberId, type FeishuWebComponent, type FeishuWebComponentKind } from '../../lib/feishu.ts';
import { FeishuRequestError, readFeishu, useFeishu } from './feishu-connection.tsx';
import { failureText, PageDialog, PageError } from './page-controls.tsx';

export interface FeishuPickedDocument {
  url: string;
  title?: string;
  owner?: { id: string; name: string };
}

interface DialogProps {
  kind: FeishuWebComponentKind;
  member?: string;
  close(): void;
  select?(document: FeishuPickedDocument): void;
  fullSearch?(): void;
}

export default function FeishuWebDialog({ kind, member, close, select, fullSearch }: DialogProps) {
  const { reload } = useFeishu();
  const frame = useRef<HTMLIFrameElement>(null);
  const [component, setComponent] = useState<FeishuWebComponent>();
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const searching = kind === 'selector';
  const title = searching ? 'Search Feishu documents' : 'Feishu member card';
  const origin = component && new URL(component.auth.url).origin;

  useEffect(() => {
    const controller = new AbortController();
    void readFeishu<FeishuWebComponent>('web-component?kind=' + kind, {
      method: 'POST', signal: controller.signal,
      headers: member ? { 'X-Yard-Feishu-Member': member } : undefined,
    }).then(result => {
      if (!controller.signal.aborted) setComponent(result);
    }, cause => {
      if (controller.signal.aborted) return;
      if (cause instanceof FeishuRequestError && (cause.kind === 'not-connected' || cause.kind === 'reconnect')) void reload();
      setError(failureText(cause));
      setState('error');
    });
    return () => controller.abort();
  }, [kind, member, attempt, reload]);

  useEffect(() => {
    if (!origin) return;
    const timedOut = window.setTimeout(() => fail('Feishu did not finish loading.'), 15_000);
    function fail(message: string) {
      window.clearTimeout(timedOut);
      setError(message);
      setState('error');
    }
    function update(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow || event.origin !== origin ||
        event.data?.type !== 'yard-feishu-web-component-state' || event.data.kind !== kind) return;
      const data = event.data;
      if (data.state === 'ready') {
        window.clearTimeout(timedOut);
        setState('ready');
        if (searching) requestAnimationFrame(() => frame.current?.contentWindow?.postMessage({
          type: 'yard-feishu-web-component-focus',
        }, origin));
      } else if (data.state === 'auth-error') fail('Feishu could not authorize this component. Check Feishu settings.');
      else if (data.state === 'error') fail('Feishu could not load this component.');
      else if (data.state === 'close') close();
      else if (searching && data.state === 'selected') {
        const src = (value: unknown) => typeof value === 'string' ? feishuDocumentUrl(value, true) : undefined;
        const url = src(data.url) ?? src(data.docUrl);
        if (!url) { setError('Feishu did not return a document link for this result.'); return; }
        const id = feishuMemberId(data.ownerId);
        const name = typeof data.ownerName === 'string' ? data.ownerName.trim().slice(0, 180) : '';
        const pickedTitle = typeof data.title === 'string' ? data.title.replace(/<\/?hb?>/gi, '').trim().slice(0, 500) : undefined;
        select?.({ url, title: pickedTitle, ...(id && name ? { owner: { id, name } } : {}) });
      }
    }
    window.addEventListener('message', update);
    return () => { window.clearTimeout(timedOut); window.removeEventListener('message', update); };
  }, [origin, kind, searching, close, select]);

  function retry() {
    setError('');
    setState('loading');
    setComponent(undefined);
    setAttempt(value => value + 1);
  }

  return <PageDialog title={title} close={close} className={'yard-feishu-sdk-dialog yard-feishu-sdk-dialog-' + kind}>
    <div className="yard-feishu-sdk-content" data-state={state}>
      <PageError error={error} retry={state === 'error' ? retry : undefined} />
      {state === 'loading' && <p className="yard-page-muted" role="status">Loading Feishu…</p>}
      {state !== 'error' && component && <iframe ref={frame} className="yard-feishu-sdk-frame" data-ready={state === 'ready'}
        src={component.auth.url + '?component=' + kind} title={title + ' component'} referrerPolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin"
        onLoad={event => {
          if (!origin) return;
          event.currentTarget.contentWindow?.postMessage({
            type: 'yard-feishu-web-component', kind, component, dark: document.documentElement.dataset.theme === 'dark',
            locale: navigator.language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US',
          }, origin);
        }} />}
    </div>
    {fullSearch && <footer><button type="button" className="yard-page-text-button" onClick={fullSearch}>Use full search</button></footer>}
  </PageDialog>;
}
