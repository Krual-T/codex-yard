import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type * as ReactRuntime from 'react';
import type { Root } from 'react-dom/client';
import { rendererAssets } from '../native/renderer-assets.ts';
import { webRendererPrefix } from '../native/visualizations.ts';
import { outputFileUrl, type OutputFile } from './output-types.ts';

const asset = (name: string) => webRendererPrefix + '/assets/' + name;
function stylesheet(name: string) {
  const href = asset(name);
  if (document.querySelector(`link[href="${href}"]`)) return;
  const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = href; document.head.append(link);
}

type Scope = { parent?: Scope };
type QueryClient = { clear(): void };
type Provider = ReactRuntime.ComponentType<Record<string, unknown>>;
interface PanelRuntime {
  fPt(): void; uPt(): void; MDt(): void;
  gzt(): typeof ReactRuntime;
  hMt(): { createRoot: typeof import('react-dom/client').createRoot };
  zxt: Provider; jDt: Provider; Vxt: Provider;
  CSt: new () => QueryClient;
}
type PanelModule = { n?(): void; WorkbookPanel: Provider; t: Provider };
type PreviewProps = { bytes: Uint8Array<ArrayBuffer>; onError(): void };

/** The pinned Office panels own a separate React runtime. Supply their scoped
 * read-only environment at this boundary; never mix their hooks with Yard's. */
function OfficePreview({ bytes, file, onError }: PreviewProps & { file: OutputFile }) {
  const scopeId = useId();
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true, root: Root | undefined, queries: QueryClient | undefined;
    const target = container.current!;
    const workbook = /\.xlsx$/i.test(file.name);
    stylesheet(workbook ? 'workbook-panel-e97180cb239e.css' : 'presentation-panel-8630985e3357.css');
    void Promise.all([
      import(rendererAssets.shared) as Promise<PanelRuntime>,
      import(rendererAssets.application) as Promise<{ dwr: Scope }>,
      import(asset(workbook ? 'workbook-panel-195d50e3c56c.js' : 'presentation-panel-127541c19879.js')) as Promise<PanelModule>,
    ]).then(([runtime, initial, panel]) => {
      if (!active) return;
      panel.n?.(); runtime.fPt(); runtime.uPt(); runtime.MDt();
      const react = runtime.gzt();
      const props = { initialSourceBytes: bytes, initialSourceFormat: workbook ? 'xlsx' : 'pptx', title: file.name,
        className: 'h-full min-h-0', theme: 'codex', isEditing: false, manualEditUiEnabled: false, annotationsEnabled: false,
        alignComposer: false, enablePageNavigation: true, onImportError: onError, onWorkerFailure: onError };
      let element = react.createElement(workbook ? panel.WorkbookPanel : panel.t, props);
      for (let scope: Scope | undefined = initial.dwr; scope; scope = scope.parent) {
        element = react.createElement(runtime.zxt, { scope, value: { clientThreadId: 'yard-file-preview:' + scopeId, pathname: '/', routeKind: 'other' } }, element);
      }
      queries = new runtime.CSt();
      element = react.createElement(runtime.Vxt, { queryClient: queries }, element);
      root = runtime.hMt().createRoot(target, { onUncaughtError: () => { if (active) onError(); } });
      root.render(react.createElement(runtime.jDt, { locale: 'en', messages: {} }, element));
    }).catch(() => { if (active) onError(); });
    return () => { active = false; root?.unmount(); queries?.clear(); };
  }, [bytes, file.name, onError, scopeId]);
  return <div ref={container} className="yard-source-document-surface yard-source-office-preview" />;
}

interface WordEngine { renderAsync(bytes: Uint8Array, body: HTMLElement, styles: HTMLElement, options: Record<string, unknown>): Promise<unknown> }
function WordPreview({ bytes, onError }: PreviewProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    let active = true, resize: ResizeObserver | undefined;
    const element = frame.current!;
    const target = element.contentDocument!;
    target.open(); target.write('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>'); target.close();
    void (import(asset('docx-preview-8513c2dacad2.js')) as Promise<WordEngine>).then(async engine => {
      if (!active) return;
      await engine.renderAsync(bytes, target.body, target.head, { renderAltChunks: false, useBase64URL: true });
      if (active) {
        const style = target.createElement('style');
        style.textContent = 'body{margin:0;background:#eee} .docx-wrapper{padding:16px!important}';
        target.head.append(style);
        const pageWidth = Math.max(...[...target.querySelectorAll<HTMLElement>('section.docx')].map(page => page.getBoundingClientRect().width), 1) + 32;
        const fit = () => {
          const scale = Math.min(1, target.documentElement.clientWidth / pageWidth);
          target.body.style.zoom = String(scale); target.body.style.width = '100%';
        };
        resize = new ResizeObserver(fit); resize.observe(element); fit();
        // The frame permits DOM rendering by Yard, with authored scripts,
        // forms, popups and navigation to the parent all disabled.
        target.addEventListener('click', event => { if ((event.target as Element).closest('a')) event.preventDefault(); });
      }
    }).catch(() => { if (active) onError(); });
    return () => { active = false; resize?.disconnect(); };
  }, [bytes, onError]);
  return <iframe ref={frame} title="Word document" className="yard-source-document-surface" sandbox="allow-same-origin" referrerPolicy="no-referrer" />;
}

interface PdfPage {
  getViewport(options: { scale: number }): { width: number; height: number; scale: number };
  render(options: Record<string, unknown>): { promise: Promise<void>; cancel(): void };
  getTextContent(): Promise<unknown>;
}
interface PdfDocument { numPages: number; getPage(page: number): Promise<PdfPage> }
interface PdfEngine {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(options: Record<string, unknown>): { promise: Promise<PdfDocument>; destroy(): Promise<void> };
  TextLayer: new (options: Record<string, unknown>) => { render(): Promise<void>; cancel(): void };
}
function PdfPreview({ bytes, onError }: PreviewProps) {
  const container = useRef<HTMLDivElement>(null), surface = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<{ engine: PdfEngine; document: PdfDocument }>();
  const [page, setPage] = useState(1), [width, setWidth] = useState(0), [zoom, setZoom] = useState('fit');
  useEffect(() => {
    let active = true, task: ReturnType<PdfEngine['getDocument']> | undefined;
    stylesheet('pdf-preview-panel-a00a474e19b1.css');
    void (import(asset('pdf-2c3153341056.js')) as Promise<PdfEngine>).then(async engine => {
      if (!active) return;
      engine.GlobalWorkerOptions.workerSrc = asset('pdf.worker.min-46513d3652c6.mjs');
      // PDF.js transfers its buffer to the worker. Keep the HTTP bytes owned
      // by React intact for remounts and retries.
      task = engine.getDocument({ data: bytes.slice(), isEvalSupported: false });
      const document = await task.promise;
      if (active) setLoaded({ engine, document });
    }).catch(() => { if (active) onError(); });
    return () => { active = false; void task?.destroy(); };
  }, [bytes, onError]);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(container.current!); return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!loaded || width < 1) return;
    let active = true, drawing: ReturnType<PdfPage['render']> | undefined, text: InstanceType<PdfEngine['TextLayer']> | undefined;
    const target = surface.current!;
    void loaded.document.getPage(page).then(async documentPage => {
      if (!active) return;
      const original = documentPage.getViewport({ scale: 1 });
      const viewport = documentPage.getViewport({ scale: Math.max(0.1, Math.min(3, zoom === 'fit' ? (width - 32) / original.width : Number(zoom))) });
      const ratio = Math.min(devicePixelRatio || 1, 2);
      const canvas = document.createElement('canvas'), layer = document.createElement('div');
      canvas.width = Math.ceil(viewport.width * ratio); canvas.height = Math.ceil(viewport.height * ratio);
      canvas.style.width = viewport.width + 'px'; canvas.style.height = viewport.height + 'px';
      target.style.width = viewport.width + 'px'; target.style.height = viewport.height + 'px';
      target.style.setProperty('--scale-factor', String(viewport.scale));
      layer.className = 'textLayer'; target.replaceChildren(canvas, layer);
      drawing = documentPage.render({ canvasContext: canvas.getContext('2d'), viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
      await drawing.promise;
      const textContentSource = await documentPage.getTextContent();
      if (!active) return;
      text = new loaded.engine.TextLayer({ textContentSource, container: layer, viewport });
      await text.render();
    }).catch(() => { if (active) onError(); });
    return () => { active = false; drawing?.cancel(); text?.cancel(); };
  }, [loaded, page, width, zoom, onError]);
  return <section className="yard-source-pdf" aria-label="PDF document">
    <div className="yard-source-document-controls">
      <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹</button>
      <span>{page} / {loaded?.document.numPages ?? '…'}</span>
      <button type="button" aria-label="Next page" disabled={!loaded || page >= loaded.document.numPages} onClick={() => setPage(page + 1)}>›</button>
      <label>Zoom <select aria-label="Zoom" value={zoom} onChange={event => setZoom(event.target.value)}>
        <option value="fit">Fit width</option><option value="0.75">75%</option><option value="1">100%</option><option value="1.25">125%</option><option value="1.5">150%</option>
      </select></label>
    </div>
    <div ref={container} className="yard-source-pdf-viewport"><div ref={surface} className="yard-source-pdf-page pdfPreviewPage" /></div>
  </section>;
}

export default function DocumentPreview({ file, hostId }: { file: OutputFile; hostId: string }) {
  const [bytes, setBytes] = useState<Uint8Array<ArrayBuffer>>();
  const [failed, setFailed] = useState(false);
  const fail = useCallback(() => setFailed(true), []);
  useEffect(() => {
    const abort = new AbortController();
    void fetch(outputFileUrl(file, 'content', hostId, 40 * 1024 * 1024), { signal: abort.signal }).then(async response => {
      if (!response.ok) throw new Error('Document read failed');
      const buffer = await response.arrayBuffer();
      if (!abort.signal.aborted) setBytes(new Uint8Array(buffer));
    }).catch(() => { if (!abort.signal.aborted) fail(); });
    return () => abort.abort();
  }, [file.path, file.name, hostId, fail]);
  return <div className="yard-source-document-preview">
    {failed ? <p className="yard-source-file-status" role="alert">Couldn’t load this preview. You can download the file.</p> :
      !bytes ? <p className="yard-source-file-status" role="status">Loading…</p> : /\.docx$/i.test(file.name) ?
        <WordPreview bytes={bytes} onError={fail} /> : /\.pdf$/i.test(file.name) ?
        <PdfPreview bytes={bytes} onError={fail} /> : <OfficePreview bytes={bytes} file={file} onError={fail} />}
  </div>;
}
