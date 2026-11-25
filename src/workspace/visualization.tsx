import { Maximize2, Minimize2 } from 'lucide-react';
import { useContext, useEffect, useRef, useState } from 'react';
import { webRendererPrefix } from '../native/visualizations.ts';
import { requestWorkspaceFetch } from '../native/browser-workspace-rpc.ts';
import { record } from '../native/protocol.ts';
import { browserAtoms, sendExistingThread, sendHostMessage, writeAtom } from './host.ts';
import { WorkspaceOutputLinks } from './message-markdown.tsx';
import { VisualizationFrame } from './visualization-frame.tsx';

type HtmlKit = { getVisualizationSandboxHtml(fragment: string, options?: Record<string, unknown>): string };
let kit: Promise<HtmlKit> | undefined;
function loadKit() {
  return kit ??= import(webRendererPrefix + '/assets/visualization-sandbox-html-40e5bd259ff9.js') as Promise<HtmlKit>;
}

export function Visualization({ path, wide, title }: { path: string; wide: boolean; title?: string }) {
  const workspace = useContext(WorkspaceOutputLinks);
  const hostId = workspace?.hostId ?? 'local', threadId = workspace?.threadId;
  const stateKey = 'yard:visualization:' + JSON.stringify([hostId, threadId, path]);
  const [widgetState, setWidgetState] = useState<unknown>(() => browserAtoms()[stateKey] ?? null);
  const [html, setHtml] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [height, setHeight] = useState(wide ? 400 : 300);
  const [expanded, setExpanded] = useState(false);
  const [request, setRequest] = useState<{ prompt?: string; url?: string; title: string }>();
  const [sending, setSending] = useState(false);
  const [requestError, setRequestError] = useState(false);
  const surface = useRef<HTMLDialogElement>(null), confirmation = useRef<HTMLDialogElement>(null);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let current = true;
    if (threadId) void Promise.all([
      requestWorkspaceFetch<{ contents: string }>(sendHostMessage, 'visualization-read', { path, threadId }, hostId), loadKit(),
    ]).then(([file, kit]) => {
      if (current) setHtml(kit.getVisualizationSandboxHtml(file.contents, { syncHostStyles: false }));
    }).catch(() => { if (current) setFailed(true); });
    else setFailed(true);
    return () => { current = false; };
  }, [path, threadId, hostId]);
  useEffect(() => { if (request) confirmation.current?.showModal(); }, [request]);
  function display(expand: boolean) {
    const dialog = surface.current;
    if (!dialog || expand === expanded) return;
    // A nonmodal dialog occupies the normal message flow. Entering the top
    // layer keeps its iframe connected, preserving every authored JS object.
    dialog.close();
    if (expand) dialog.showModal(); else dialog.show();
    setExpanded(expand);
  }
  async function confirm() {
    if (!request || sending || !threadId) return;
    setSending(true); setRequestError(false);
    try {
      if (request.prompt) await sendExistingThread(threadId, request.prompt, () => mounted.current, [], hostId);
      else if (request.url) workspace?.openPage?.(request.url);
      if (mounted.current) { confirmation.current?.close(); setRequest(undefined); }
    } catch { if (mounted.current) setRequestError(true); }
    finally { if (mounted.current) setSending(false); }
  }
  const methods = {
    async updateWidgetState(_id: unknown, state: unknown) {
      if (JSON.stringify(state)?.length > 1024 * 1024) throw new Error('Visualization state exceeds 1 MiB');
      await writeAtom(stateKey, state);
      if (mounted.current) setWidgetState(state);
      return { ok: true };
    },
    callTool(name: unknown, value: unknown) {
      const data = record(value);
      if (name === '__codex_inline_visualization_height__' && typeof data.height === 'number' && Number.isFinite(data.height)) {
        setHeight(Math.max(64, Math.min(1600, Math.ceil(data.height))));
      } else if (name === '__codex_inline_visualization_error__') setFailed(true);
      else if (!['__codex_inline_visualization_ready__', '__codex_inline_visualization_input__',
        '__codex_inline_visualization_click__', '__codex_inline_visualization_hover__', '__codex_inline_visualization_preview_key__'].includes(String(name))) {
        throw new Error('Tool is unavailable to this visualization');
      }
      return {};
    },
    sendFollowUpMessage(value: unknown) {
      const data = record(value);
      if (typeof data.prompt !== 'string' || !data.prompt.trim() || data.prompt.length > 100_000) throw new Error('Invalid follow-up');
      setRequest({ prompt: data.prompt, title: typeof data.title === 'string' ? data.title : 'Continue this conversation?' });
      return {};
    },
    openExternal(value: unknown) {
      const url = new URL(String(record(value).href));
      if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Unsupported link');
      setRequest({ url: url.href, title: 'Open this link?' });
      return {};
    },
    requestDisplayMode(value: unknown) {
      const mode = record(value).mode;
      if (mode !== 'inline' && mode !== 'fullscreen') throw new Error('Unsupported display mode');
      display(mode === 'fullscreen'); return { mode };
    },
    notifyEnvironmentError() { setFailed(true); },
  };
  return <section className="yard-source-visualization" aria-label={title || 'Interactive visualization'}>
    <dialog ref={surface} open className="yard-source-visualization-dialog" role={expanded ? 'dialog' : 'group'}
      aria-label={title || 'Visualization'} data-expanded={expanded} onCancel={event => { event.preventDefault(); display(false); }}>
      <div className="yard-source-visualization-bar">
        <button type="button" aria-label={expanded ? 'Close visualization preview' : 'Expand visualization'}
          title={expanded ? 'Close visualization preview' : 'Expand visualization'} onClick={() => display(!expanded)}>
          {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>
      </div>
      {failed ? <p role="alert">An error occurred inside the visualization</p> : html ?
        <div data-visualization-thread-frame={stateKey} className="yard-source-visualization-frame" style={{ height: expanded ? '100%' : height }}>
          <VisualizationFrame html={html} title={title || 'Interactive visualization'} methods={methods}
            globals={{ widgetState, displayMode: expanded ? 'fullscreen' : 'inline' }} onError={() => setFailed(true)} />
        </div> : <p role="status">Loading visualization…</p>}
    </dialog>
    {request && <dialog ref={confirmation} className="yard-source-visualization-confirm" aria-label={request.title}
      onCancel={event => { if (sending) event.preventDefault(); else setRequest(undefined); }}>
      <h3>{request.title}</h3><p dir="auto">{request.prompt ?? request.url}</p>
      {requestError && <p role="alert">The request failed. Check this conversation before trying again.</p>}
      <div><button type="button" disabled={sending} onClick={() => { confirmation.current?.close(); setRequest(undefined); }}>Cancel</button>
        <button type="button" disabled={sending} onClick={() => void confirm()}>{sending ? 'Sending…' : 'Confirm'}</button></div>
    </dialog>}
  </section>;
}
