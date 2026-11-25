import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type * as ReactRuntime from 'react';
import type { Root } from 'react-dom/client';
import { rendererAssets } from '../native/renderer-assets.ts';
import { webRendererPrefix } from '../native/visualizations.ts';
import { outputFileUrl, type ArtifactNavigation, type OutputFile } from './output-types.ts';
import { downloadWorkspaceBytes, saveWorkspaceFile, WorkspaceFileSaveError, workspaceBytesBase64 } from './save-workspace-file.ts';
import './office-editor.css';
import { documentCommentPrompt } from './document-comment.ts';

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
  fPt(): void; uPt(): void; MDt(): void; est(): void;
  gzt(): typeof ReactRuntime;
  hMt(): { createRoot: typeof import('react-dom/client').createRoot };
  zxt: Provider; jDt: Provider; Vxt: Provider; $ot: Provider;
  CSt: new () => QueryClient;
}
type PanelModule = { n?(): void; WorkbookPanel: Provider; t: Provider; NotebookPreviewPanel: Provider };
type PreviewProps = { bytes: Uint8Array<ArrayBuffer>; onError(): void };
interface OfficeController { exportFile(options: { format: 'xlsx' | 'pptx' | 'pdf' }): Promise<Uint8Array> }
type NativeOfficeState = { editing: boolean; navigationCommand?: ArtifactNavigation & { requestId: string } };
function officeState() {
  let value: NativeOfficeState = { editing: false };
  const listeners = new Set<() => void>();
  return { read: () => value, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    update(patch: Partial<NativeOfficeState>) {
      const next = { ...value, ...patch };
      if (next.editing === value.editing && next.navigationCommand === value.navigationCommand) return;
      value = next; for (const listener of listeners) listener();
    } };
}
function NativeOfficePanel({ react, panel, props, mode }: { react: typeof ReactRuntime; panel: Provider;
  props: Record<string, unknown>; mode: ReturnType<typeof officeState> }) {
  const { editing, navigationCommand } = react.useSyncExternalStore(mode.subscribe, mode.read);
  return react.createElement(panel, { ...props, isEditing: editing, manualEditUiEnabled: editing, navigationCommand });
}

/** The pinned Office panels own a separate React runtime. Supply their scoped
 * environment at this boundary; never mix their hooks with Yard's. */
function OfficePreview({ bytes, file, hostId, revision: initialRevision, reload, onError }: PreviewProps & {
  file: OutputFile; hostId: string; revision?: string; reload(): void;
}) {
  const scopeId = useId();
  const container = useRef<HTMLDivElement>(null);
  const [mode] = useState(officeState);
  const [controller, setController] = useState<OfficeController>();
  const [editing, setEditing] = useState(false), [dirty, setDirty] = useState(false), [saving, setSaving] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [revision, setRevision] = useState(initialRevision), [saved, setSaved] = useState(false);
  const [failure, setFailure] = useState<{ message: string; conflict?: boolean }>();
  const editVersion = useRef(0);
  const canEdit = /\.(xlsx|pptx)$/i.test(file.name), macroWorkbook = /\.xlsm$/i.test(file.name);
  const canExportPdf = /\.(xlsx|xlsm|pptx|csv|tsv)$/i.test(file.name);
  const format = /\.pptx$/i.test(file.name) ? 'pptx' : 'xlsx';
  useEffect(() => { mode.update({ editing }); }, [mode, editing]);
  useEffect(() => {
    const target = file.artifact?.target;
    const workbook = /\.(xlsx|xlsm|csv|tsv)$/i.test(file.name);
    mode.update({ navigationCommand: target?.artifactKind === (workbook ? 'workbook' : 'presentation')
      ? { ...target, requestId: JSON.stringify(target) } : undefined });
  }, [mode, file.artifact, file.name]);
  useEffect(() => {
    if (!dirty) return;
    const retain = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', retain);
    return () => window.removeEventListener('beforeunload', retain);
  }, [dirty]);
  async function save(copy = false, exportFormat: 'xlsx' | 'pptx' | 'pdf' = format) {
    if (!controller || saving || !copy && !revision) return;
    setSaving(true); setDownloading(copy);
    if (!copy) { setFailure(undefined); setSaved(false); }
    const version = editVersion.current;
    try {
      const result = await controller.exportFile({ format: exportFormat });
      if (copy) downloadWorkspaceBytes(result, exportFormat === 'pdf' ? file.name.replace(/\.[^.]+$/, '.pdf') : macroWorkbook ? file.name.replace(/\.xlsm$/i, '.xlsx') : file.name);
      else {
        const next = await saveWorkspaceFile({ hostId, path: file.path, base64: workspaceBytesBase64(result), expectedRevision: revision! });
        setRevision(next.revision);
        // Edits made while an export/write was in flight still need saving.
        const unchanged = version === editVersion.current;
        setDirty(!unchanged); setSaved(unchanged);
      }
    } catch (error) {
      setFailure(previous => ({ message: error instanceof Error ? error.message : String(error),
        conflict: previous?.conflict || error instanceof WorkspaceFileSaveError && error.conflict }));
    } finally { setSaving(false); setDownloading(false); }
  }
  useEffect(() => {
    let active = true, root: Root | undefined, queries: QueryClient | undefined;
    const target = container.current!;
    const workbook = /\.(xlsx|xlsm|csv|tsv)$/i.test(file.name);
    const notebook = file.preview === 'notebook';
    if (!notebook) stylesheet(workbook ? 'workbook-panel-e97180cb239e.css' : 'presentation-panel-8630985e3357.css');
    void Promise.all([
      import(rendererAssets.shared) as Promise<PanelRuntime>,
      import(rendererAssets.application) as Promise<{ dwr: Scope }>,
      import(asset(notebook ? 'notebook-preview-panel-30ba5f76ae3a.js' : workbook ? 'workbook-panel-195d50e3c56c.js' : 'presentation-panel-127541c19879.js')) as Promise<PanelModule>,
    ]).then(([runtime, initial, panel]) => {
      if (!active) return;
      panel.n?.(); runtime.fPt(); runtime.uPt(); runtime.MDt(); runtime.est();
      const react = runtime.gzt();
      const props = notebook ? { contentsBase64: workspaceBytesBase64(bytes),
        // The workspace tab already owns file actions; the full App header
        // expects its global persistence services and is not portable.
        header: null, hostId, path: file.path, title: file.name, onDownload: () => {
          const link = document.createElement('a'); link.href = outputFileUrl(file, 'download', hostId); link.download = file.name; link.click();
        } } : { initialSourceBytes: bytes, initialSourceFormat: /\.csv$/i.test(file.name) ? 'csv' : /\.tsv$/i.test(file.name) ? 'tsv' : workbook ? 'xlsx' : 'pptx', title: file.name,
        className: 'h-full min-h-0', theme: 'codex', annotationsEnabled: false,
        alignComposer: false, enablePageNavigation: true, onImportError: onError, onWorkerFailure: onError,
        onControllerReady: (value: OfficeController) => { if (active) setController(value); },
        onCrdtUpdate: () => { if (active && mode.read().editing) { editVersion.current++; setDirty(true); setSaved(false); } } };
      let element = notebook ? react.createElement(panel.NotebookPreviewPanel, props) :
        react.createElement(NativeOfficePanel, { react, panel: workbook ? panel.WorkbookPanel : panel.t, props, mode });
      for (let scope: Scope | undefined = initial.dwr; scope; scope = scope.parent) {
        element = react.createElement(runtime.zxt, { scope, value: { clientThreadId: 'yard-file-preview:' + scopeId, pathname: '/', routeKind: 'other' } }, element);
      }
      queries = new runtime.CSt();
      element = react.createElement(runtime.Vxt, { queryClient: queries }, element);
      element = react.createElement(runtime.$ot, { client: queries }, element);
      root = runtime.hMt().createRoot(target, { onUncaughtError: error => { console.error('File preview renderer failed', error); if (active) onError(); } });
      root.render(react.createElement(runtime.jDt, { locale: 'en', messages: {} }, element));
    }).catch(error => { console.error('File preview load failed', error); if (active) onError(); });
    return () => { active = false; root?.unmount(); queries?.clear(); };
  }, [bytes, file.path, hostId, onError, scopeId, mode]);
  return <>
    {(canEdit || macroWorkbook || canExportPdf) && <div className="yard-source-office-editor-controls">
      {canEdit && <button type="button" aria-pressed={editing} disabled={!controller || !revision || saving}
        title={!revision ? 'Saving is unavailable for this file' : undefined} onClick={() => setEditing(value => !value)}>{editing ? 'Done editing' : 'Edit file'}</button>}
      {canEdit && (editing || dirty || saved) && <button type="button" disabled={!dirty || saving} onClick={() => { void save(); }}>Save file</button>}
      {((canEdit && (editing || dirty)) || macroWorkbook) && <button type="button" disabled={!controller || saving} onClick={() => { void save(true); }}>
        {macroWorkbook ? 'Download .xlsx copy' : 'Download edited copy'}</button>}
      {canExportPdf && <button type="button" disabled={!controller || saving} onClick={() => { void save(true, 'pdf'); }}>Download PDF</button>}
      {macroWorkbook && <span>This macro workbook is read-only.</span>}
      {canEdit && !revision && <span>This file is read-only. Download it to edit a copy.</span>}
      {(canEdit || saving) && <span role="status">{saving ? downloading ? 'Preparing download…' : 'Saving…' : dirty ? 'Unsaved changes' : saved ? 'Saved' : ''}</span>}
    </div>}
    {failure && <div className="yard-source-office-save-error" role="alert"><span>{failure.message}</span>
      {failure.conflict && <button type="button" onClick={reload}>Discard edits and reload</button>}</div>}
    <div ref={container} className="yard-source-document-surface yard-source-office-preview" />
  </>;
}

interface WordEngine { renderAsync(bytes: Uint8Array, body: HTMLElement, styles: HTMLElement, options: Record<string, unknown>): Promise<unknown> }
function WordPreview({ bytes, file, onError, pageNumber, appendPrompt }: PreviewProps & { file: OutputFile; pageNumber?: number; appendPrompt?(text: string): void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [rendered, setRendered] = useState(false);
  const [selection, setSelection] = useState<{ quote: string; page: number }>();
  const [commenting, setCommenting] = useState(false), [comment, setComment] = useState(''), [added, setAdded] = useState(false);
  useEffect(() => {
    if (rendered && pageNumber) frame.current?.contentDocument?.querySelectorAll('section.docx')[pageNumber - 1]?.scrollIntoView();
  }, [rendered, pageNumber]);
  useEffect(() => {
    let active = true, resize: ResizeObserver | undefined;
    const element = frame.current!;
    const target = element.contentDocument!;
    target.open(); target.write('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>'); target.close();
    const selected = () => {
      const range = target.getSelection(), quote = range?.toString().trim();
      if (!quote) return;
      const node = range?.anchorNode;
      const page = (node?.nodeType === 1 ? node as Element : node?.parentElement)?.closest('section.docx');
      const index = page ? [...target.querySelectorAll('section.docx')].indexOf(page) : -1;
      setSelection({ quote, page: index + 1 || 1 }); setAdded(false);
    };
    target.addEventListener('selectionchange', selected);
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
        setRendered(true);
        // The frame permits DOM rendering by Yard, with authored scripts,
        // forms, popups and navigation to the parent all disabled.
        target.addEventListener('click', event => { if ((event.target as Element).closest('a')) event.preventDefault(); });
      }
    }).catch(() => { if (active) onError(); });
    return () => { active = false; resize?.disconnect(); target.removeEventListener('selectionchange', selected); };
  }, [bytes, onError]);
  return <>
    {appendPrompt && <div className="yard-source-word-comments">
      <div><button type="button" disabled={!selection} onClick={() => setCommenting(true)}>Comment on selection</button>
        <span>{selection ? `Page ${selection.page} selected` : 'Select document text to comment'}</span></div>
      {commenting && selection && <form onSubmit={event => {
        event.preventDefault(); if (!comment.trim()) return;
        appendPrompt(documentCommentPrompt({ path: file.path, ...selection, comment }));
        setComment(''); setCommenting(false); setAdded(true);
      }}><blockquote dir="auto">{selection.quote}</blockquote>
        <textarea aria-label="Document comment" placeholder="Comment" rows={3} value={comment} onChange={event => setComment(event.target.value)} autoFocus />
        <div><button type="submit" disabled={!comment.trim()}>Add comment to chat draft</button>
          <button type="button" onClick={() => setCommenting(false)}>Cancel</button></div>
      </form>}
      {added && <span role="status">Comment added to chat draft.</span>}
    </div>}
    <iframe ref={frame} title="Word document" className="yard-source-document-surface" sandbox="allow-same-origin" referrerPolicy="no-referrer" />
  </>;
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
function PdfPreview({ bytes, onError, pageNumber }: PreviewProps & { pageNumber?: number }) {
  const container = useRef<HTMLDivElement>(null), surface = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<{ engine: PdfEngine; document: PdfDocument }>();
  const [page, setPage] = useState(1), [width, setWidth] = useState(0), [zoom, setZoom] = useState('fit');
  useEffect(() => {
    if (loaded && pageNumber) setPage(Math.min(pageNumber, loaded.document.numPages));
  }, [loaded, pageNumber]);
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

export default function DocumentPreview({ file, hostId, appendPrompt }: { file: OutputFile; hostId: string; appendPrompt?(text: string): void }) {
  const [bytes, setBytes] = useState<Uint8Array<ArrayBuffer>>();
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState<string>(), [attempt, setAttempt] = useState(0);
  const fail = useCallback(() => setFailed(true), []);
  useEffect(() => {
    const abort = new AbortController();
    setBytes(undefined); setFailed(false); setRevision(undefined);
    void fetch(outputFileUrl(file, 'content', hostId, 40 * 1024 * 1024), { signal: abort.signal }).then(async response => {
      if (!response.ok) throw new Error('Document read failed');
      const buffer = await response.arrayBuffer();
      if (!abort.signal.aborted) { setBytes(new Uint8Array(buffer)); setRevision(response.headers.get('X-Yard-File-Revision') ?? undefined); }
    }).catch(() => { if (!abort.signal.aborted) fail(); });
    return () => abort.abort();
  }, [file.path, hostId, fail, attempt]);
  return <div className="yard-source-document-preview">
    {failed ? <p className="yard-source-file-status" role="alert">Couldn’t load this preview. You can download the file.</p> :
      !bytes ? <p className="yard-source-file-status" role="status">Loading…</p> : /\.docx$/i.test(file.name) ?
        <WordPreview bytes={bytes} file={file} onError={fail} appendPrompt={appendPrompt} pageNumber={file.artifact?.target.artifactKind === 'document' ? file.artifact.target.pageNumber : undefined} /> : /\.pdf$/i.test(file.name) ?
        <PdfPreview bytes={bytes} onError={fail} pageNumber={file.artifact?.target.artifactKind === 'document' ? file.artifact.target.pageNumber : undefined} /> :
          <OfficePreview key={attempt} bytes={bytes} file={file} hostId={hostId} revision={revision} reload={() => setAttempt(value => value + 1)} onError={fail} />}
  </div>;
}
