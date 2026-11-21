import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';

type Handler = (...args: unknown[]) => unknown;

/** The existing opaque-origin document owns authored JS. Only explicitly
 * supplied MessagePort handlers are exposed; code previews supply none. */
export function VisualizationFrame({ html, title = 'Code preview', globals, methods = {}, onError }: {
  html: string; title?: string; globals?: Record<string, unknown>; methods?: Record<string, Handler>; onError?(): void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const id = useId();
  const [failed, setFailed] = useState(false);
  const updateGlobals = useRef<(value: Record<string, unknown>) => void>(undefined);
  const invoke = useEffectEvent((method: string, args: unknown[]) => methods[method]?.(...args));
  const fail = useEffectEvent(() => { setFailed(true); onError?.(); });
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    let api: Record<string, MessagePort> | undefined;
    let active = true;
    const ports = new Set<MessagePort>();
    const call = (method: string, value: unknown) => {
      const target = api?.[method];
      if (!target) return;
      const { port1, port2 } = new MessageChannel();
      ports.add(port1);
      port1.onmessage = event => {
        if (active && event.data?.[0] === 'REJECT') fail();
        port1.close(); ports.delete(port1);
      };
      target.postMessage(['CALL', value], [port2]);
    };
    const theme = () => ({ theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light' });
    const initialize = (event: MessageEvent) => {
      if (event.source !== element.contentWindow || event.origin !== 'null' || event.data?.type !== 'init' || api) return;
      api = event.data.ports as Record<string, MessagePort>;
      const handlers = Object.fromEntries(Object.keys(methods).map(method => {
        const { port1, port2 } = new MessageChannel();
        ports.add(port1);
        port1.onmessage = async event => {
          const reply = event.ports[0];
          if (!reply || event.data?.[0] !== 'CALL') return;
          ports.add(reply);
          try { const value = await invoke(method, event.data.slice(1)); if (active) reply.postMessage(['RESOLVE', value]); }
          catch (error) { if (active) reply.postMessage(['REJECT', { message: error instanceof Error ? error.message : String(error) }]); }
          finally { reply.close(); ports.delete(reply); }
        };
        return [method, port2];
      }));
      event.data.replyPort.postMessage(handlers, Object.values(handlers));
      event.data.replyPort.close();
      call('renderHtml', { html, widgetId: id, ...globals, ...theme() });
      updateGlobals.current = value => call('setAdditionalGlobals', { additionalGlobals: value });
    };
    window.addEventListener('message', initialize);
    const observer = new MutationObserver(() => call('setTheme', theme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    element.src = '/?app=skybridge';
    return () => {
      active = false; window.removeEventListener('message', initialize); observer.disconnect();
      updateGlobals.current = undefined;
      for (const port of Object.values(api ?? {})) port.close();
      for (const port of ports) port.close();
    };
    // Initial globals and method names belong to this document. Handler bodies
    // follow React updates without restarting the authored page.
  }, [html, id]);
  useEffect(() => { if (globals) updateGlobals.current?.(globals); }, [globals]);
  return <>
    {failed && <p role="status">Unable to render this preview.</p>}
    <iframe ref={frame} className="yard-source-code-preview" title={title} sandbox="allow-scripts" referrerPolicy="no-referrer" />
  </>;
}
