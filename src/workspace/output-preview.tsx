import { BookOpen, CodeXml, Download } from 'lucide-react';
import { lazy, Suspense, useContext, useEffect, useState, type ReactNode } from 'react';
import { WorkspaceOutputLinks } from './message-markdown.tsx';
import { outputFileUrl, type OutputFile } from './output-types.ts';
import { TextFileViewer } from './text-file-viewer.tsx';
import './output-preview.css';

const DocumentPreview = lazy(() => import('./document-preview.tsx'));
const MarkdownDocument = lazy(() => import('./markdown-document.tsx'));

function InlineFile({ file, preview, hostId, source = false }: { file: OutputFile; preview: 'image' | 'text'; hostId: string; source?: boolean }) {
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
  return !source && /\.(md|markdown)$/i.test(file.name)
    ? <div className="yard-source-file-markdown"><Suspense fallback={<p role="status">Loading…</p>}>
      <MarkdownDocument text={result} />
    </Suspense></div>
    : <TextFileViewer text={result} name={file.name} line={file.line} endLine={file.endLine} />;
}

type FilePreviewProps = { file: OutputFile; hostId: string; openFile?(file: OutputFile): void; openPage?(url: string): void; appendPrompt?(text: string): void;
  actions?: ReactNode; navigation?: ReactNode };

export function OutputPreview(props: FilePreviewProps) {
  return <FilePreview key={props.hostId + ':' + props.file.path} {...props} />;
}

function FilePreview({ file, hostId, openFile, openPage, appendPrompt, actions, navigation }: FilePreviewProps) {
  const links = useContext(WorkspaceOutputLinks);
  const [source, setSource] = useState(!!file.line);
  const [sourceVisited, setSourceVisited] = useState(!!file.line);
  useEffect(() => {
    if (file.line) { setSource(true); setSourceVisited(true); }
  }, [file.line, file.endLine]);
  const rich = file.preview === 'html' || /\.(md|markdown)$/i.test(file.name);
  const content = !file.preview ? <p className="yard-source-file-status">Preview unavailable.</p> :
    file.preview === 'office' || file.preview === 'pdf' || file.preview === 'notebook' ? <Suspense fallback={<p role="status">Loading…</p>}>
    <DocumentPreview file={file} hostId={hostId} appendPrompt={appendPrompt ?? links?.appendPrompt} />
  </Suspense> : file.preview === 'image' && file.url ? <img className="yard-source-file-image" src={outputFileUrl(file, 'content', hostId)} alt={file.name} /> :
    /\.tex$/i.test(file.name) ? <section className="yard-source-tex-preview" aria-label="TeX source">
    <p role="note">PDF preview is unavailable for TeX files. The source is shown below.</p>
    <InlineFile file={file} preview="text" hostId={hostId} source />
  </section> : !rich ? <InlineFile file={file} preview={file.preview as 'image' | 'text'} hostId={hostId} /> : <>
    <div className="yard-source-file-mode" hidden={source} inert={source}>
      {file.preview === 'html' ? <iframe className="yard-source-file-frame" title={file.name}
        sandbox="allow-scripts" referrerPolicy="no-referrer" src={outputFileUrl(file, 'html-preview', hostId)} /> :
        <InlineFile file={file} preview="text" hostId={hostId} />}
    </div>
    {sourceVisited && <div className="yard-source-file-mode" hidden={!source} inert={!source}>
      <InlineFile file={file} preview="text" hostId={hostId} source />
    </div>}
  </>;
  return <WorkspaceOutputLinks value={{ cwd: file.path.slice(0, file.path.lastIndexOf('/')), hostId, threadId: links?.threadId,
    appendPrompt: appendPrompt ?? links?.appendPrompt,
    open: openFile ?? links?.open ?? (() => {}), openPage: openPage ?? links?.openPage }}>
    <section className="yard-source-file-preview" aria-label="File preview">
      <header className="yard-file-toolbar">
        {navigation ?? <span dir="auto" title={file.path}>{file.name}</span>}
        {rich && <button type="button" aria-label={source ? 'View preview' : 'View source'} title={source ? 'View preview' : 'View source'}
          onClick={() => { if (!source) setSourceVisited(true); setSource(!source); }}>
          {navigation ? source ? 'View preview' : 'View source' : source ? <BookOpen size={16} aria-hidden="true" /> : <CodeXml size={16} aria-hidden="true" />}
        </button>}
        {actions}
        <a aria-label="Download file" title="Download file" href={outputFileUrl(file, 'download', hostId)}><Download size={16} aria-hidden="true" /></a>
      </header>
      {content}
    </section>
  </WorkspaceOutputLinks>;
}
