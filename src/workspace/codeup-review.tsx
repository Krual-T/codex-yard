import { ArrowLeft, Check, CircleMinus, Clock3, ExternalLink, FileDiff, GitCommitHorizontal, GitMerge, GitPullRequest, ListChecks, MessagesSquare, X } from 'lucide-react';
import { useCallback, useId, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import type { CodeupChange, CodeupChangeDetail, CodeupChecks, CodeupComparison } from '../../lib/codeup.ts';
import { CodeupRequestError, readCodeup, useCodeup } from './codeup-connection.tsx';
import { ComparisonNotice, ReviewDiff } from './codeup-diff.tsx';
import { ExternalMarkdownBlocks } from './message-markdown.tsx';
import { PageError, usePageData } from './page-controls.tsx';
import './codeup-review.css';

const tabs = [
  { id: 'conversation', label: 'Conversation', Icon: MessagesSquare },
  { id: 'commits', label: 'Commits', Icon: GitCommitHorizontal },
  { id: 'checks', label: 'Checks', Icon: ListChecks },
  { id: 'files', label: 'Files changed', Icon: FileDiff },
] as const;
type ReviewTab = typeof tabs[number]['id'];
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

function useReviewData<T>(path: 'change' | 'change/files' | 'change/checks', id?: string) {
  const { reload } = useCodeup();
  const read = useCallback(async () => {
    if (!id) return;
    try { return await readCodeup<T>(path + '?' + new URLSearchParams({ id })); }
    catch (error) {
      if (error instanceof CodeupRequestError && (error.kind === 'reconnect' || error.kind === 'not-connected')) void reload();
      throw error;
    }
  }, [id, path, reload]);
  return usePageData(read);
}

function DateLabel({ date }: { date?: string }) {
  if (!date || !Number.isFinite(Date.parse(date))) return null;
  return <time dateTime={date}>{dateFormat.format(new Date(date))}</time>;
}

function StatusBadge({ state, draft }: { state: string; draft: boolean }) {
  const type = state === 'MERGED' ? 'merged' : state === 'CLOSED' ? 'closed' :
    draft || state === 'UNDER_DEV' ? 'draft' : state === 'UNDER_REVIEW' || state === 'TO_BE_MERGED' ? 'open' : 'unknown';
  const Icon = type === 'merged' ? GitMerge : type === 'closed' ? CircleMinus : GitPullRequest;
  return <span className="yard-codeup-pr-status" data-status={type}><Icon size={15} aria-hidden="true" />
    {{ merged: 'Merged', closed: 'Closed', draft: 'Draft', open: 'Open', unknown: 'Unknown' }[type]}</span>;
}

function Card({ name, date, body, location, outdated }: { name: string; date?: string; body: string; location?: string; outdated?: boolean }) {
  return <div className="yard-codeup-pr-comment">
    <span className="yard-codeup-pr-avatar" aria-hidden="true">{Array.from(name.trim())[0]?.toLocaleUpperCase() || '?'}</span>
    <article>
      <header><strong>{name || 'Unknown author'}</strong> commented <DateLabel date={date} /></header>
      {location && <div className="yard-codeup-pr-location"><code>{location}</code>{outdated && <span>Outdated</span>}</div>}
      <div className="yard-codeup-pr-markdown">{body ? <ExternalMarkdownBlocks text={body} /> : <p>No description.</p>}</div>
    </article>
  </div>;
}

function Conversation({ change, detail }: { change: CodeupChange; detail: CodeupChangeDetail }) {
  const opinions = { approved: 'Approved', 'not-approved': 'Changes requested', reviewed: 'Reviewed', pending: 'Review requested' };
  const conflict = ({ CHECKING: 'Checking for conflicts', HAS_CONFLICT: 'Merge conflict', NO_CONFLICT: 'No merge conflicts',
    FAILED: 'Conflict check failed' } as Record<string, string>)[detail.conflictStatus];
  return <div className="yard-codeup-pr-conversation">
    <div className="yard-codeup-pr-timeline">
      <Card name={change.author} date={change.createdAt} body={detail.description} />
      {detail.comments?.map(comment => <Card key={comment.id} name={comment.author} date={comment.date} body={comment.content}
        location={comment.location} outdated={comment.outdated} />)}
      {!!detail.totalComments && (detail.comments?.length ?? 0) < detail.totalComments && <p className="yard-page-muted">
        {detail.comments ? 'More comments are available in Codeup.' : 'Comments could not be loaded.'}
        {change.url && <> <a href={change.url} target="_blank" rel="noreferrer">Open in Codeup</a></>}
      </p>}
      {(conflict || detail.requirementsPass !== undefined) && <div className="yard-codeup-pr-requirements">
        <GitMerge size={17} aria-hidden="true" /><div>
          {conflict && <strong>{conflict}</strong>}
          {detail.requirementsPass !== undefined && <span>{detail.requirementsPass ? 'Merge requirements passed' : 'Merge requirements not met'}</span>}
        </div>
      </div>}
    </div>
    <aside className="yard-codeup-pr-reviewers" aria-label="Reviewers">
      <h2>Reviewers</h2>
      {detail.reviewers.length ? <ul>{detail.reviewers.map(({ name, status }, index) => {
        const Icon = status === 'approved' ? Check : status === 'not-approved' ? X : Clock3;
        return <li key={name + ':' + index}><span>{name}</span>
          <span data-review-status={status} title={opinions[status]}><Icon size={15} role="img" aria-label={opinions[status]} /></span>
        </li>;
      })}</ul> : <p className="yard-page-muted">No reviewers assigned.</p>}
      {!!detail.unresolvedComments && <p className="yard-page-muted">{detail.unresolvedComments} unresolved</p>}
    </aside>
  </div>;
}

function Commits({ data }: { data: CodeupComparison }) {
  return <>
    <ComparisonNotice error={data.compareError} />
    {data.commits?.length ? <>
      <ol className="yard-codeup-pr-rows" aria-label="Commits">{data.commits.map(commit =>
        <li key={commit.id}><GitCommitHorizontal size={17} aria-hidden="true" /><div>
          <strong>{commit.title || 'Commit'}</strong>
          <small>{commit.author} <DateLabel date={commit.date} /></small>
        </div>
          {commit.url ? <a href={commit.url} target="_blank" rel="noreferrer" title={commit.id}><code>{commit.id.slice(0, 8)}</code></a>
            : <code title={commit.id}>{commit.id.slice(0, 8)}</code>}
        </li>)}</ol>
      {(data.commitCount ?? 0) > data.commits.length && <p className="yard-page-muted">Showing {data.commits.length} of {data.commitCount} commits.</p>}
    </> : !data.compareError && <p className="yard-page-muted">{data.commits ? 'No commits to display.' : 'No comparison available for this request.'}</p>}
  </>;
}

function CheckResults({ checks }: { checks: CodeupChecks | null }) {
  if (!checks) return <p className="yard-page-muted">No check results for this request.</p>;
  if (!checks.total) return <p className="yard-page-muted">No checks were reported for this request.</p>;
  return <>
    <p className="yard-page-muted">{checks.total} {checks.total === 1 ? 'check' : 'checks'}{checks.status && ' · ' + checks.status}</p>
    {!!checks.items.length && <ul className="yard-codeup-pr-rows" aria-label="Checks">{checks.items.map((check, index) => {
      const state = check.status.toLowerCase();
      const tone = ['pass', 'success'].includes(state) ? 'approved' : ['fail', 'failed', 'failure', 'error'].includes(state) ? 'not-approved' : 'pending';
      const Icon = tone === 'approved' ? Check : tone === 'not-approved' ? X : Clock3;
      return <li key={check.name + ':' + index}><Icon size={17} data-review-status={tone} role="img" aria-label={check.status || 'Unknown status'} />
        <div><strong>{check.name}</strong>{check.required && <small>Required</small>}</div>
        {check.url && <a href={check.url} target="_blank" rel="noreferrer" aria-label={'Details: ' + check.name}>Details</a>}
      </li>;
    })}</ul>}
    {checks.total > checks.items.length && <p className="yard-page-muted">Showing {checks.items.length} of {checks.total} checks.</p>}
  </>;
}

function Loading({ error, retry, label, children }: { error: string; retry(): void; label: string; children: ReactNode }) {
  return <><PageError error={error} retry={retry} />{children ?? (!error && <p className="yard-page-muted" role="status">Loading {label}...</p>)}</>;
}

export default function ChangeReview({ change, backRef, back }: { change: CodeupChange; backRef: RefObject<HTMLButtonElement | null>; back(): void }) {
  const [active, setActive] = useState<ReviewTab>('conversation');
  const [visited, setVisited] = useState<ReadonlySet<ReviewTab>>(new Set(['conversation']));
  const compareOpened = visited.has('commits') || visited.has('files');
  const checksOpened = visited.has('checks');
  const id = useId();
  const detail = useReviewData<CodeupChangeDetail>('change', change.id);
  const compare = useReviewData<CodeupComparison>('change/files', compareOpened ? change.id : undefined);
  const checks = useReviewData<CodeupChecks | null>('change/checks', checksOpened ? change.id : undefined);
  const counts = { conversation: detail.value?.totalComments, commits: compare.value?.commitCount, checks: checks.value?.total, files: compare.value?.comparison?.total };
  function select(tab: ReviewTab) {
    setActive(tab);
    setVisited(previous => previous.has(tab) ? previous : new Set([...previous, tab]));
  }
  function tabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length :
      event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    const tab = tabs[next]!.id;
    select(tab);
    document.getElementById(id + '-' + tab)?.focus();
  }
  return <section className="yard-codeup-pr" aria-label="Merge request details">
    <nav className="yard-codeup-pr-actions" aria-label="Merge request navigation">
      <button ref={backRef} type="button" onClick={back}><ArrowLeft size={15} aria-hidden="true" /> Back to merge requests</button>
      {change.url && <a href={change.url} target="_blank" rel="noreferrer">Open in Codeup <ExternalLink size={14} aria-hidden="true" /></a>}
    </nav>
    <header className="yard-codeup-pr-heading">
      <div className="yard-codeup-pr-repository">{change.repository}</div>
      <h1><span>{change.title} <span className="yard-codeup-pr-number">#{change.id.split(':').at(-1)}</span></span></h1>
      <div className="yard-codeup-pr-meta">
        <StatusBadge state={detail.value?.status || change.state} draft={change.draft} />
        <div>
          {change.author && <strong>{change.author} </strong>}
          {change.target && change.source ? <>requested to merge into <code>{change.target}</code> from <code>{change.source}</code></> : 'opened this request'}
          {change.createdAt && <> on <DateLabel date={change.createdAt} /></>}
        </div>
      </div>
    </header>
    <div role="tablist" aria-label="Merge request views" className="yard-codeup-pr-tabs">
      {tabs.map(({ id: tab, label, Icon }, index) => <button type="button" key={tab} role="tab" id={id + '-' + tab}
        aria-selected={active === tab} aria-controls={id + '-panel-' + tab} tabIndex={active === tab ? 0 : -1}
        onClick={() => select(tab)} onKeyDown={event => tabKey(event, index)}>
        <Icon size={16} aria-hidden="true" />{label}{counts[tab] !== undefined && <span className="yard-codeup-pr-tab-count">{counts[tab]}</span>}
      </button>)}
    </div>
    {tabs.map(({ id: tab }) => <div key={tab} role="tabpanel" id={id + '-panel-' + tab} aria-labelledby={id + '-' + tab} hidden={active !== tab}
      className="yard-codeup-pr-panel" tabIndex={0}>
      {tab === 'conversation' && <Loading {...detail} retry={detail.refresh} label="conversation">
        {detail.value ? <Conversation change={change} detail={detail.value} /> : null}
      </Loading>}
      {tab === 'commits' && active === 'commits' && <Loading {...compare} retry={compare.refresh} label="commits">
        {compare.value ? <Commits data={compare.value} /> : null}
      </Loading>}
      {tab === 'checks' && checksOpened && <Loading {...checks} retry={checks.refresh} label="checks">
        {checks.value !== undefined ? <CheckResults checks={checks.value} /> : null}
      </Loading>}
      {tab === 'files' && visited.has('files') && <Loading error={active === 'files' ? compare.error : ''} retry={compare.refresh}
        label="changed files">{compare.value ? <ReviewDiff data={compare.value} /> : null}</Loading>}
    </div>)}
  </section>;
}
