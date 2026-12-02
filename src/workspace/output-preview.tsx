import { BookOpen, ChevronDown, CodeXml, Download } from 'lucide-react';
import { lazy, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useFileContextMenu } from './file-context-menu.tsx';
import { WorkspaceOutputLinks } from './message-markdown.tsx';
import { outputFileUrl, type OutputFile } from './output-types.ts';
import { TextFileViewer } from './text-file-viewer.tsx';
import type { FileDraftStatus, FileSave } from './workspace-file-edits.tsx';
import './output-preview.css';

const DocumentPreview = lazy(() => import('./document-preview.tsx'));
const MarkdownDocument = lazy(() => import('./markdown-document.tsx'));
const EditableTextFile = lazy(() => import('./editable-text-file.tsx'));

function InlineFile({ file, preview, hostId }: { file: OutputFile; preview: 'image' | 'text'; hostId: string }) {
  const [result, setResult] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void (async () => {
      try {
        const response = await fetch(outputFileUrl(file, 'content', hostId), { signal: controller.signal });
        if (!response.ok) throw new Error();
        const value = preview === 'image' ? await response.blob() : await response.text();
        if (controller.signal.aborted) return;
        if (typeof value === 'string') setResult(value);
        else {
          if (!/^image\/(png|jpeg|gif|webp|avif|svg\+xml)$/i.test(value.type)) throw new Error();
          objectUrl = URL.createObjectURL(value);
          setResult(objectUrl);
        }
      } catch { if (!controller.signal.aborted) setFailed(true); }
    })();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file.path, file.name, preview, hostId]);
  if (failed) return <p className="yard-source-file-status" role="alert">Preview unavailable.</p>;
  if (result === undefined) return <p className="yard-source-file-status" role="status">Loading…</p>;
  if (preview === 'image') return <img className="yard-source-file-image" src={result} alt={file.name} onError={() => setFailed(true)} />;
  return <TextFileViewer text={result} name={file.name} line={file.line} endLine={file.endLine} />;
}

type FilePreviewProps = { file: OutputFile; hostId: string; openFile?(file: OutputFile): void; openPage?(url: string): void; appendPrompt?(text: string): void;
  actions?: ReactNode; navigation?: ReactNode;
  edit?: { root: string; request?: { path: string }; onStatus(status: FileDraftStatus, save?: FileSave): void } };

export function OutputPreview(props: FilePreviewProps) {
  return <FilePreview key={props.hostId + ':' + props.file.path} {...props} />;
}

function FilePreview({ file, hostId, openFile, openPage, appendPrompt, actions, navigation, edit }: FilePreviewProps) {
  const links = useContext(WorkspaceOutputLinks);
  const fileMenu = useFileContextMenu(), save = useRef<FileSave>(undefined);
  const download = async () => {
    if (await save.current?.() === false) return;
    const anchor = document.createElement('a');
    anchor.href = outputFileUrl(file, 'download', hostId); anchor.download = file.name; anchor.click();
  };
  const [source, setSource] = useState(!!file.line);
  const [sourceVisited, setSourceVisited] = useState(!!file.line);
  const [previewVisited, setPreviewVisited] = useState(!file.line);
  useEffect(() => {
    if (file.line) { setSource(true); setSourceVisited(true); }
  }, [file.line, file.endLine]);
  const markdown = /\.(md|markdown)$/i.test(file.name);
  const rich = file.preview === 'html' || markdown;
  const sourceToggle = rich || !!edit && file.preview !== 'text' && file.preview !== null;
  const request = edit?.request;
  useLayoutEffect(() => {
    if (request?.path === file.path) { setSource(true); setSourceVisited(true); }
  }, [request, file.path]);
  const directEditor = !!edit && (markdown || file.preview === 'text' || file.preview === null);
  const showEditor = !!edit && (directEditor || source);
  const content = !file.preview ? <p className="yard-source-file-status">Preview unavailable.</p> :
    file.preview === 'office' || file.preview === 'pdf' || file.preview === 'notebook' ? <Suspense fallback={<p role="status">Loading…</p>}>
    <DocumentPreview file={file} hostId={hostId} appendPrompt={appendPrompt ?? links?.appendPrompt} />
  </Suspense> : file.preview === 'image' && file.url ? <img className="yard-source-file-image" src={outputFileUrl(file, 'content', hostId)} alt={file.name} /> :
    /\.tex$/i.test(file.name) ? <section className="yard-source-tex-preview" aria-label="TeX source">
    <p role="note">PDF preview is unavailable for TeX files. The source is shown below.</p>
    <InlineFile file={file} preview="text" hostId={hostId} />
  </section> : !rich ? <InlineFile file={file} preview={file.preview as 'image' | 'text'} hostId={hostId} /> : <>
    {previewVisited && <div className="yard-source-file-mode" hidden={source} inert={source}>
      {file.preview === 'html' ? <iframe className="yard-source-file-frame" title={file.name}
        sandbox="allow-scripts" referrerPolicy="no-referrer" src={outputFileUrl(file, 'html-preview', hostId)} /> :
        <Suspense fallback={<p role="status">Loading…</p>}>
          <MarkdownDocument url={outputFileUrl(file, 'content', hostId)} />
        </Suspense>}
    </div>}
    {sourceVisited && !edit && <div className="yard-source-file-mode" hidden={!source} inert={!source}>
      <InlineFile file={file} preview="text" hostId={hostId} />
    </div>}
  </>;
  return <WorkspaceOutputLinks value={{ cwd: file.path.slice(0, file.path.lastIndexOf('/')), hostId, threadId: links?.threadId,
    appendPrompt: appendPrompt ?? links?.appendPrompt, reveal: links?.reveal,
    open: openFile ?? links?.open ?? (() => {}), openPage: openPage ?? links?.openPage }}>
    <section className="yard-source-file-preview" aria-label="File preview">
      <header className="yard-file-toolbar">
        {navigation ?? <span dir="auto" title={file.path}>{file.name}</span>}
        <span className="yard-file-toolbar-spacer" />
        {sourceToggle && <button type="button" aria-label={source ? 'View preview' : 'View source'} title={source ? 'View preview' : 'View source'}
          onClick={() => { if (source) setPreviewVisited(true); else setSourceVisited(true); setSource(!source); }}>
          {source ? <BookOpen size={16} aria-hidden="true" /> : <CodeXml size={16} aria-hidden="true" />}
          {navigation && (source ? 'View preview' : 'View source')}
        </button>}
        <div className="yard-file-open">
          <button type="button" aria-label="Download file" title="Open" onClick={() => { void download(); }}><Download size={16} aria-hidden /><span>Open</span></button>
          <button type="button" aria-label="Open file options" title="Open file options" aria-haspopup="menu" onClick={async event => {
            const anchor = event.currentTarget;
            if (await save.current?.() === false) return;
            fileMenu(event, { file, hostId, open: () => { void download(); }, reveal: links?.reveal ? () => links.reveal!(file) : undefined }, anchor);
          }}><ChevronDown size={13} aria-hidden /></button>
        </div>
        {actions}
      </header>
      {!directEditor && (rich ? content : <div className="yard-source-file-mode" hidden={showEditor} inert={showEditor}>{content}</div>)}
      {edit && (directEditor || sourceVisited) && <div className="yard-source-file-mode" hidden={!showEditor} inert={!showEditor}>
        <Suspense fallback={<p role="status">Loading…</p>}><EditableTextFile file={file} hostId={hostId} root={edit.root}
          sourceMode={source || !markdown} focusRequest={request?.path === file.path ? request : undefined}
          onStatus={(status, flush) => { save.current = flush; edit.onStatus(status, flush); }} fallback={content} /></Suspense>
      </div>}
    </section>
  </WorkspaceOutputLinks>;
}
