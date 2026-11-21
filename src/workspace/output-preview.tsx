import { lazy, Suspense, useContext, useEffect, useState } from 'react';
import { WorkspaceOutputLinks } from './message-markdown.tsx';
import { outputFileUrl, type OutputFile } from './output-types.ts';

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
  }, [file, preview, hostId]);
  if (failed) return <p className="yard-source-file-status" role="alert">Preview unavailable.</p>;
  if (result === undefined) return <p className="yard-source-file-status" role="status">Loading…</p>;
  if (preview === 'image') return <img className="yard-source-file-image" src={result} alt={file.name} onError={() => setFailed(true)} />;
  return !source && /\.(md|markdown)$/i.test(file.name)
    ? <div className="yard-source-file-markdown"><Suspense fallback={<p role="status">Loading…</p>}>
      <MarkdownDocument text={result} />
    </Suspense></div>
    : <pre className="yard-source-file-text">{result}</pre>;
}

type FilePreviewProps = { file: OutputFile; hostId: string; openFile?(file: OutputFile): void; openPage?(url: string): void };

export function OutputPreview(props: FilePreviewProps) {
  return <FilePreview key={props.hostId + ':' + props.file.path} {...props} />;
}

function FilePreview({ file, hostId, openFile, openPage }: FilePreviewProps) {
  const links = useContext(WorkspaceOutputLinks);
  const [source, setSource] = useState(false);
  const [sourceVisited, setSourceVisited] = useState(false);
  const rich = file.preview === 'html' || /\.(md|markdown)$/i.test(file.name);
  if (!file.preview) return <p className="yard-source-file-status">Preview unavailable.</p>;
  if (file.preview === 'office' || file.preview === 'pdf') return <Suspense fallback={<p role="status">Loading…</p>}>
    <DocumentPreview file={file} hostId={hostId} />
  </Suspense>;
  if (!rich) return <InlineFile file={file} preview={file.preview as 'image' | 'text'} hostId={hostId} />;
  return <WorkspaceOutputLinks value={{ cwd: file.path.slice(0, file.path.lastIndexOf('/')), hostId, threadId: links?.threadId,
    open: openFile ?? links?.open ?? (() => {}), openPage: openPage ?? links?.openPage }}>
    <section className="yard-source-file-preview" aria-label="File preview">
      <div className="yard-source-file-modes" role="group" aria-label="文件显示方式">
        <button type="button" aria-pressed={!source} onClick={() => setSource(false)}>预览</button>
        <button type="button" aria-pressed={source} onClick={() => { setSourceVisited(true); setSource(true); }}>源码</button>
      </div>
      <div className="yard-source-file-mode" hidden={source} inert={source}>
        {file.preview === 'html' ? <iframe className="yard-source-file-frame" title={file.name}
          sandbox="allow-scripts" referrerPolicy="no-referrer" src={outputFileUrl(file, 'html-preview', hostId)} /> :
          <InlineFile file={file} preview="text" hostId={hostId} />}
      </div>
      {sourceVisited && <div className="yard-source-file-mode" hidden={!source} inert={!source}>
        <InlineFile file={file} preview="text" hostId={hostId} source />
      </div>}
    </section>
  </WorkspaceOutputLinks>;
}
