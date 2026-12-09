import { ArrowRight, ChevronRight, ExternalLink, Folder, FolderOpen, GitPullRequest, Link, RefreshCw, Search, UserRound } from 'lucide-react';
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { CodeupAuthor, CodeupChange, CodeupChanges, CodeupStateFilter, CodeupView } from '../../lib/codeup.ts';
import { CodeupRequestError, codeupSettingsRoute, readCodeup, useCodeup } from './codeup-connection.tsx';
import ChangeReview from './codeup-review.tsx';
import { failureText, PageDialog, PageError, usePageData } from './page-controls.tsx';

const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const states: ReadonlyMap<string, string> = new Map([
  ['UNDER_DEV', 'Draft'], ['UNDER_REVIEW', 'In review'], ['TO_BE_MERGED', 'Ready to merge'], ['CLOSED', 'Closed'], ['MERGED', 'Merged'],
]);

function ChangeBranches({ change: { source, target } }: { change: CodeupChange }) {
  return (source || target) && <div className="yard-codeup-branches">
    <code>{source}</code>{source && target && <ArrowRight size={12} aria-label="into" />}<code>{target}</code>
  </div>;
}

function ChangeByline({ change }: { change: CodeupChange }) {
  const updated = Date.parse(change.updatedAt);
  return <div className="yard-codeup-change-meta">{change.author && <span>{change.author}</span>}
    {Number.isFinite(updated) && <time dateTime={change.updatedAt}>{dateFormat.format(updated)}</time>}</div>;
}

function ChangeRow({ change, showState, open }: { change: CodeupChange; showState: boolean; open(button: HTMLButtonElement): void }) {
  const state = change.draft ? 'Draft' : showState ? states.get(change.state) : undefined;
  return <li className="yard-codeup-change">
    <div className="yard-codeup-change-details">
      <div className="yard-codeup-change-title">
        <button type="button" onClick={event => open(event.currentTarget)}>
          <ChevronRight size={14} aria-hidden="true" /><span>{change.title}</span>
        </button>
        {state && <span className="yard-codeup-draft">{state}</span>}
      </div>
      <ChangeBranches change={change} />
    </div>
    <ChangeByline change={change} />
    {change.url && <a href={change.url} target="_blank" rel="noreferrer" aria-label={'Open in Codeup: ' + change.title} title="Open in Codeup">
      <ExternalLink size={15} aria-hidden="true" />
    </a>}
  </li>;
}

function ChooseAuthor({ changes, choose, close }: {
  changes?: CodeupChange[];
  choose(author?: CodeupAuthor): void;
  close(): void;
}) {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const read = useCallback(() => query ? readCodeup<CodeupAuthor[]>('authors?' + new URLSearchParams({ q: query })) : Promise.resolve([]), [query]);
  const { value, error, refresh } = usePageData(read);
  const options = new Map<string, CodeupAuthor>();
  for (const change of changes ?? []) {
    if (change.authorId && change.author && (!query || change.author.toLowerCase().includes(query.toLowerCase()))) {
      options.set(change.authorId, { id: change.authorId, name: change.author });
    }
  }
  for (const author of value ?? []) options.set(author.id, author);
  return <PageDialog title="Merge request creator" close={close} className="yard-codeup-author-picker">
    <form onSubmit={event => {
      event.preventDefault();
      const next = input.trim();
      if (next === query) refresh();
      else setQuery(next);
    }}>
      <input type="search" aria-label="Creator name" placeholder="Search organization members" maxLength={180} value={input}
        autoFocus onChange={event => { setInput(event.target.value); if (!event.target.value.trim()) setQuery(''); }} />
      <button type="submit" aria-label="Search creators" title="Search creators" disabled={!input.trim()}><Search size={15} /></button>
    </form>
    <PageError error={error} />
    {query && !value && !error && <p role="status">Searching creators...</p>}
    {query && value && !options.size && <p role="status">No creators match this search.</p>}
    <ul aria-label="Creators">
      <li><button type="button" onClick={() => choose()}>All creators</button></li>
      {Array.from(options.values(), author => <li key={author.id}>
        <button type="button" onClick={() => choose(author)}>{author.name}
          <small>{author.id}</small>
        </button>
      </li>)}
    </ul>
  </PageDialog>;
}

function RepositoryFolders({ initial, readMore, open, view }: {
  initial: CodeupChanges;
  readMore(page: number): Promise<CodeupChanges>;
  open(change: CodeupChange, button: HTMLButtonElement): void;
  view: CodeupView;
}) {
  const [result, setResult] = useState(initial);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const { items, nextPage } = result;
  const loadMore = async () => {
    if (!nextPage || loading) return;
    setLoading(true);
    setError('');
    try {
      const next = await readMore(nextPage);
      setResult({ items: [...items, ...next.items], nextPage: next.nextPage });
    } catch (cause) {
      setError(failureText(cause));
    } finally {
      setLoading(false);
    }
  };
  const repositories = new Map<string, { label: string; items: CodeupChange[] }>();
  const seen = new Set<string>();
  for (const change of items) {
    if (seen.has(change.id)) continue;
    seen.add(change.id);
    // Codeup IDs are projectId:localId; the display path may be missing or change.
    const projectId = change.id.split(':', 1)[0];
    const repository = repositories.get(projectId);
    if (!repository) {
      repositories.set(projectId, { label: change.repository, items: [change] });
    } else {
      if (repository.label === 'Repository #' + projectId) repository.label = change.repository;
      repository.items.push(change);
    }
  }
  return <>
    {repositories.size > 0 ? <ul className="yard-codeup-repositories" aria-label="Merge requests">
      {Array.from(repositories, ([id, repository]) => <li key={id}>
        <details className="yard-codeup-repository" open>
          <summary>
            <ChevronRight className="yard-codeup-repository-chevron" size={14} aria-hidden="true" />
            <Folder className="yard-codeup-folder-closed" size={17} aria-hidden="true" />
            <FolderOpen className="yard-codeup-folder-open" size={17} aria-hidden="true" />
            <span>{repository.label}</span>
            <small aria-label={repository.items.length + ' loaded merge requests'}>{repository.items.length}</small>
          </summary>
          <ul className="yard-codeup-changes">
            {repository.items.map(change =>
              <ChangeRow key={change.id} change={change} showState={view === 'all'} open={button => open(change, button)} />)}
          </ul>
        </details>
      </li>)}
    </ul> : <p>{nextPage ? 'No matching merge requests loaded yet.'
      : view === 'review' ? 'No merge requests need your review.' : view === 'opened'
        ? 'You have no open merge requests.' : 'No merge requests match this filter.'}</p>}
    <PageError error={error} />
    {nextPage && <div className="yard-codeup-load-more">
      <button type="button" disabled={loading} onClick={() => { void loadMore(); }}>
        {loading ? 'Loading more...' : error ? 'Retry loading more' : 'Load more merge requests'}
      </button>
    </div>}
  </>;
}

function ChangeRequests({ scrollRef }: { scrollRef: RefObject<HTMLElement | null> }) {
  const [view, setView] = useState<CodeupView>('all');
  const [state, setState] = useState<CodeupStateFilter | ''>('opened');
  const [author, setAuthor] = useState<CodeupAuthor>();
  const [choosingAuthor, setChoosingAuthor] = useState(false);
  const [selected, setSelected] = useState<CodeupChange>();
  const backRef = useRef<HTMLButtonElement>(null);
  const listPosition = useRef<{ button: HTMLButtonElement; top: number }>(null);
  const reading = Boolean(selected);
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (reading) {
      if (scroller) scroller.scrollTop = 0;
      backRef.current?.focus({ preventScroll: true });
    } else if (listPosition.current) {
      if (scroller) scroller.scrollTop = listPosition.current.top;
      listPosition.current.button.focus({ preventScroll: true });
      listPosition.current = null;
    }
  }, [reading, scrollRef]);
  const { reload } = useCodeup();
  const read = useCallback(async (page: number, fresh = false) => {
    const query = new URLSearchParams({ view, page: String(page) });
    if (view === 'all' && state) query.set('state', state);
    if (view === 'all' && author) query.set('author', author.id);
    if (fresh) query.set('fresh', '1');
    try { return await readCodeup<CodeupChanges>('changes?' + query); }
    catch (error) {
      if (error instanceof CodeupRequestError && (error.kind === 'reconnect' || error.kind === 'not-connected')) void reload();
      throw error;
    }
  }, [view, state, author, reload]);
  const readInitial = useCallback((fresh: boolean) => read(1, fresh), [read]);
  const { value, error, refresh } = usePageData(readInitial, { freshOnRefresh: true });
  const open = (change: CodeupChange, button: HTMLButtonElement) => {
    listPosition.current = { button, top: scrollRef.current?.scrollTop ?? 0 };
    setSelected(change);
  };
  return <>
    <div className="yard-integration-content" hidden={reading}>
      <div className="yard-integration-toolbar">
        <div className="yard-page-segments" role="group" aria-label="Merge request filter">
          <button type="button" aria-pressed={view === 'all'} onClick={() => setView('all')}>All</button>
          <button type="button" aria-pressed={view === 'review'} onClick={() => setView('review')}>Needs my review</button>
          <button type="button" aria-pressed={view === 'opened'} onClick={() => setView('opened')}>Opened by me</button>
        </div>
        {view === 'all' && <select className="yard-codeup-status-filter" aria-label="Merge request status" value={state}
          onChange={event => setState(event.target.value as CodeupStateFilter | '')}>
          <option value="">Any status</option>
          <option value="opened">Open</option>
          <option value="merged">Merged</option>
          <option value="closed">Closed</option>
        </select>}
        {view === 'all' && <button type="button" className="yard-codeup-author-filter" aria-haspopup="dialog"
          aria-label={'Merge request creator: ' + (author?.name ?? 'All creators')} onClick={() => setChoosingAuthor(true)}>
          <UserRound size={15} aria-hidden="true" /><span>{author?.name ?? 'All creators'}</span>
        </button>}
        <button type="button" className="yard-integration-refresh" onClick={refresh}
          aria-label="Refresh merge requests" title="Refresh merge requests">
          <RefreshCw size={15} aria-hidden="true" />
        </button>
      </div>
      <PageError error={error} retry={refresh} />
      {!value ? !error && <p role="status" className="yard-page-muted">Loading merge requests...</p>
        : <RepositoryFolders initial={value} readMore={read} open={open} view={view} />}
      {choosingAuthor && <ChooseAuthor changes={value?.items} close={() => setChoosingAuthor(false)}
        choose={next => { setAuthor(current => current?.id === next?.id ? current : next); setChoosingAuthor(false); }} />}
    </div>
    {selected && <ChangeReview change={selected} backRef={backRef} back={() => setSelected(undefined)} />}
  </>;
}

export default function CodeupPage({ navigate }: { navigate(route: string): void }) {
  const { status, error, reload } = useCodeup();
  const scrollRef = useRef<HTMLElement>(null);
  return <article ref={scrollRef} className="yard-workspace-page yard-integration-page" aria-label="Codeup merge requests">
    <header><h1><GitPullRequest size={21} aria-hidden="true" />Codeup merge requests</h1>
      {status && 'account' in status && <span className="yard-integration-context">{status.account.name}</span>}
    </header>
    {!status ? error ? <PageError error={error} retry={() => { void reload(); }} /> : <p role="status">Checking connection...</p>
      : status.state === 'connected' ? <ChangeRequests key={status.account.organizationId + ':' + status.account.name} scrollRef={scrollRef} />
      : <section className="yard-page-section yard-integration-content">
        <p>{status.state === 'reconnect' ? 'Codeup access was denied.' : 'No Codeup account is connected.'}</p>
        <button type="button" onClick={() => navigate(codeupSettingsRoute)}><Link size={14} />
          {status.state === 'reconnect' ? 'Reconnect Codeup' : 'Codeup settings'}</button>
      </section>}
  </article>;
}
