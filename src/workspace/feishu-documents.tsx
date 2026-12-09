import { ArrowLeft, ArrowRight, ExternalLink, FileText, Link, Search, UserRound } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { feishuDocumentUrl, feishuSearchQueryLimit, type FeishuDocumentPreview, type FeishuDocumentSearch } from '../../lib/feishu.ts';
import { FeishuRequestError, feishuSettingsRoute, readFeishu, useFeishu } from './feishu-connection.tsx';
import type { FeishuPickedDocument } from './feishu-web-dialog.tsx';
import { failureText, PageError, usePageData } from './page-controls.tsx';

const FeishuWebDialog = lazy(() => import('./feishu-web-dialog.tsx'));

function DocumentFrame({ preview, fail }: { preview: FeishuDocumentPreview; fail(error: string): void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const origin = new URL(preview.auth.url).origin;
  useEffect(() => {
    const timer = window.setTimeout(() => fail('Feishu did not finish loading this document.'), 30_000);
    const update = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== origin || event.data?.type !== 'yard-feishu-document-state') return;
      if (event.data.state !== 'ready' && event.data.state !== 'auth-error' && event.data.state !== 'error') return;
      window.clearTimeout(timer);
      if (event.data.state === 'ready') setReady(true);
      else if (event.data.state === 'auth-error') fail('Feishu could not authorize the preview. Check document access in Settings.');
      else fail('Feishu could not open this document here. Check the link and your document access.');
    };
    window.addEventListener('message', update);
    return () => { window.clearTimeout(timer); window.removeEventListener('message', update); };
  }, [origin, fail]);
  return <>
    {!ready && <p className="yard-page-muted" role="status">Loading Feishu document…</p>}
    <iframe ref={frame} className="yard-feishu-document-frame" data-ready={ready} src={preview.auth.url}
      title="Feishu document preview" referrerPolicy="no-referrer" sandbox="allow-scripts allow-same-origin"
      onLoad={event => event.currentTarget.contentWindow?.postMessage({
        type: 'yard-feishu-document', preview, dark: document.documentElement.dataset.theme === 'dark',
      }, origin)} />
  </>;
}

function DocumentPreview({ src, retry }: { src: string; retry(): void }) {
  const { reload } = useFeishu();
  const [preview, setPreview] = useState<FeishuDocumentPreview>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void readFeishu<FeishuDocumentPreview>('document-preview', {
      method: 'POST', headers: { 'X-Yard-Feishu-Document': src }, signal: controller.signal,
    }).then(result => {
      if (!controller.signal.aborted) setPreview(result);
    }, cause => {
      if (controller.signal.aborted) return;
      if (cause instanceof FeishuRequestError && (cause.kind === 'not-connected' || cause.kind === 'reconnect')) void reload();
      setError(failureText(cause));
    });
    return () => controller.abort();
  }, [src, reload]);
  return error ? <PageError error={error} retry={retry} /> : <div className="yard-feishu-preview">
    {preview ? <DocumentFrame preview={preview} fail={setError} /> : <p className="yard-page-muted" role="status">Opening Feishu document…</p>}
  </div>;
}

function SearchResults({ query, canPreview, select }: { query?: string; canPreview: boolean; select(document: FeishuPickedDocument): void }) {
  const [pages, setPages] = useState<string[]>([]);
  const pageToken = pages.at(-1);
  const recent = query === undefined;
  const { reload } = useFeishu();
  const read = useCallback(async () => {
    try {
      if (query === undefined) return await readFeishu<FeishuDocumentSearch>('document-recent');
      const params = new URLSearchParams({ q: query });
      if (pageToken) params.set('pageToken', pageToken);
      return await readFeishu<FeishuDocumentSearch>('document-search?' + params);
    }
    catch (error) {
      if (error instanceof FeishuRequestError && (error.kind === 'not-connected' || error.kind === 'reconnect')) void reload();
      throw error;
    }
  }, [pageToken, query, reload]);
  const { value, error, refresh } = usePageData(read);
  return <>
    <PageError error={error} retry={refresh} />
    {!value ? !error && <p className="yard-page-muted" role="status">{recent ? 'Loading recently opened documents…' : 'Searching Feishu…'}</p>
      : value.items.length ? <ul className="yard-feishu-search-results" aria-label={recent ? 'Recently opened documents' : 'Document results'}>{value.items.map(item => {
        const src = canPreview ? feishuDocumentUrl(item.url) : undefined;
        return <li key={item.url}>
          <div>
            {src ? <button type="button" className="yard-page-text-button" onClick={() => select({ url: src, title: item.title })}><FileText size={15} aria-hidden="true" />{item.title}</button>
              : <a href={item.url} target="_blank" rel="noreferrer"><FileText size={15} aria-hidden="true" />{item.title}</a>}
            {item.snippet && <p>{item.snippet}</p>}
          </div>
          {src && <a href={item.url} target="_blank" rel="noreferrer" aria-label={'Open in Feishu: ' + item.title} title="Open in Feishu">
            <ExternalLink size={15} aria-hidden="true" />
          </a>}
        </li>;
      })}</ul> : <p className="yard-page-muted" role="status">{recent ? 'No documents opened in the last 30 days.'
        : 'No matching documents' + (pages.length || value.nextPageToken ? ' on this page.' : '.')}</p>}
    {(pages.length > 0 || value?.nextPageToken) && <nav className="yard-integration-pagination" aria-label="Document result pages">
      <button type="button" disabled={!pages.length} onClick={() => setPages(pages.slice(0, -1))} aria-label="Previous page"><ArrowLeft size={15} aria-hidden="true" /></button>
      <span>Page {pages.length + 1}</span>
      <button type="button" disabled={!value?.nextPageToken} onClick={() => {
        if (value?.nextPageToken) setPages([...pages, value.nextPageToken]);
      }} aria-label="Next page"><ArrowRight size={15} aria-hidden="true" /></button>
    </nav>}
  </>;
}

export function FeishuDocuments({ canPreview, canSearch, canSelect, canShowMember, navigate }: {
  canPreview: boolean; canSearch: boolean; canSelect: boolean; canShowMember: boolean; navigate(route: string): void;
}) {
  const [keyword, setKeyword] = useState('');
  const [search, setSearch] = useState<{ query: string; version: number }>();
  const [searchError, setSearchError] = useState(false);
  const [link, setLink] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [request, setRequest] = useState<(FeishuPickedDocument & { version: number })>();
  const [dialog, setDialog] = useState<'selector' | 'profile'>();
  const [fullSearch, setFullSearch] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const selectorButton = useRef<HTMLButtonElement>(null);
  const readerBack = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const fullSearchVisible = canSearch && (!canSelect || fullSearch);
  const showDocument = canPreview || canSelect ? request : undefined;
  const reading = Boolean(showDocument);
  const previewUrl = showDocument && canPreview ? feishuDocumentUrl(showDocument.url) : undefined;
  const close = useCallback(() => setDialog(undefined), []);
  const select = useCallback((document: FeishuPickedDocument) => {
    opener.current = window.document.activeElement instanceof HTMLElement ? window.document.activeElement : null;
    setDialog(undefined);
    setRequest(previous => ({ ...document, version: (previous?.version ?? 0) + 1 }));
  }, []);
  useEffect(() => { if (reading) readerBack.current?.focus({ preventScroll: true }); }, [reading]);
  const openFullSearch = () => {
    close();
    setFullSearch(true);
    requestAnimationFrame(() => searchInput.current?.focus());
  };
  const back = () => {
    setRequest(undefined);
    requestAnimationFrame(() => {
      const target = opener.current?.isConnected ? opener.current : searchInput.current ?? selectorButton.current;
      target?.focus();
    });
  };
  return <section className="yard-integration-content yard-feishu-documents">
    {!showDocument && canSelect && !fullSearchVisible && <div className="yard-feishu-document-toolbar">
      <button ref={selectorButton} type="button" className="yard-feishu-search-entry" onClick={() => setDialog('selector')}>
        <Search size={17} aria-hidden="true" />Search documents and wiki
      </button>
    </div>}
    {!showDocument && (fullSearchVisible ? <>
      <form role="search" aria-label="Feishu documents" className="yard-feishu-document-form" onSubmit={event => {
        event.preventDefault();
        const query = keyword.trim();
        const valid = query.length > 0 && [...query].length <= feishuSearchQueryLimit;
        setSearchError(!valid);
        if (!valid) return;
        setRequest(undefined);
        setSearch(previous => ({ query, version: (previous?.version ?? 0) + 1 }));
      }}>
        <label htmlFor="yard-feishu-document-keyword">Search documents and wiki</label>
        <div className="yard-feishu-document-input">
          <Search size={17} aria-hidden="true" />
          <input ref={searchInput} id="yard-feishu-document-keyword" type="search" autoComplete="off" maxLength={2 * feishuSearchQueryLimit}
            value={keyword} placeholder="Title or content" aria-invalid={searchError || undefined}
            onChange={event => {
              const value = event.target.value;
              setKeyword(value);
              setSearchError(false);
              if (!value.trim()) setSearch(undefined);
            }} />
        </div>
        <button type="submit" className="yard-page-primary">Search</button>
      </form>
      <PageError error={searchError ? 'Enter a search keyword of up to 30 characters.' : undefined} />
    </> : !canSelect && <div className="yard-feishu-search-off">
      <p>Document search is not authorized.</p>
      <button type="button" onClick={() => navigate(feishuSettingsRoute)}><Link size={14} aria-hidden="true" />Feishu settings</button>
    </div>)}
    {search && canSearch && <div hidden={reading || !fullSearchVisible}><SearchResults key={search.version} query={search.query} canPreview={canPreview} select={select} /></div>}
    {canSearch && (!search || !fullSearchVisible) && <section hidden={reading} aria-labelledby="yard-feishu-recent-heading">
      <h2 id="yard-feishu-recent-heading" className="yard-feishu-recent-heading">Recently opened</h2>
      <SearchResults canPreview={canPreview} select={select} />
    </section>}
    {showDocument && <>
      <div className="yard-feishu-document-actions">
        <button ref={readerBack} type="button" onClick={back}>
          <ArrowLeft size={14} aria-hidden="true" />{search && fullSearchVisible ? 'Back to results' : 'Back to documents'}
        </button>
        {previewUrl && <span className="yard-feishu-read-only">Read only</span>}
        <a className="yard-feishu-document-link" href={showDocument.url} target="_blank" rel="noreferrer">Open in Feishu <ExternalLink size={13} aria-hidden="true" /></a>
      </div>
      {(showDocument.title || (showDocument.owner && canShowMember)) && <div className="yard-feishu-document-heading">
        {showDocument.title && <h2 className="yard-feishu-document-title">{showDocument.title}</h2>}
        {showDocument.owner && canShowMember && <button type="button" className="yard-feishu-owner" onClick={() => setDialog('profile')}>
          <UserRound size={14} aria-hidden="true" />{showDocument.owner.name}
        </button>}
      </div>}
      {previewUrl ? <DocumentPreview key={showDocument.version} src={previewUrl} retry={() =>
        setRequest(previous => previous && { ...previous, version: previous.version + 1 })} />
        : <p className="yard-page-muted">{canPreview ? 'Open this document type in Feishu.' : 'Enable Feishu document previews in Settings.'}</p>}
    </>}
    {!showDocument && <div className="yard-feishu-document-secondary">
      {canPreview && <details className="yard-feishu-link-entry">
        <summary>Open a document link</summary>
        <form className="yard-feishu-document-form" onSubmit={event => {
          event.preventDefault();
          const src = feishuDocumentUrl(link.trim());
          setInvalid(!src);
          if (src) select({ url: src });
        }}>
          <label htmlFor="yard-feishu-document-link">Document link</label>
          <input id="yard-feishu-document-link" type="text" inputMode="url" required maxLength={2048} autoComplete="off"
            placeholder="https://…feishu.cn/docx/…" value={link} aria-invalid={invalid || undefined}
            onChange={event => { setLink(event.target.value); setInvalid(false); }} />
          <button type="submit"><FileText size={14} aria-hidden="true" />Preview</button>
        </form>
        <PageError error={invalid ? 'Enter a Feishu document or wiki link.' : undefined} />
      </details>}
      {canSelect && fullSearchVisible && <button type="button" className="yard-page-text-button" onClick={() => {
        setFullSearch(false);
        requestAnimationFrame(() => selectorButton.current?.focus());
      }}>Use Feishu picker</button>}
    </div>}
    <Suspense fallback={<p className="yard-page-muted" role="status">Loading Feishu…</p>}>
      {dialog === 'selector' && canSelect && <FeishuWebDialog kind="selector" close={close} select={select}
        fullSearch={canSearch ? openFullSearch : undefined} />}
      {dialog === 'profile' && showDocument && showDocument.owner && canShowMember &&
        <FeishuWebDialog kind="profile" member={showDocument.owner.id} close={close} />}
    </Suspense>
  </section>;
}
