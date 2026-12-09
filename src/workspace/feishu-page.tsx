import { ArrowLeft, ArrowRight, CalendarDays, ExternalLink, FileText, Link, ListTodo, RefreshCw } from 'lucide-react';
import { useCallback, useState } from 'react';
import type { FeishuTasks } from '../../lib/feishu.ts';
import { FeishuCalendar } from './feishu-calendar.tsx';
import { boundFeishu, feishuDocumentsRoute, feishuRoute, feishuSettingsRoute, feishuTasksRoute, FeishuRequestError, readFeishu, useFeishu } from './feishu-connection.tsx';
import { FeishuDocuments } from './feishu-documents.tsx';
import { PageError, usePageData } from './page-controls.tsx';

const calendarDate = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const calendarTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const pad = (value: number) => String(value).padStart(2, '0');
function dayKey(time: number | string) {
  if (typeof time === 'string') return time;
  const date = new Date(time);
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
}
const localDate = (value: string) => new Date(value + 'T00:00:00');
const sortTime = (value: number | string) => typeof value === 'number' ? value : +localDate(value);

function MyTasks({ navigate }: { navigate(route: string): void }) {
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const pageToken = pages.at(-1);
  const { reload } = useFeishu();
  const read = useCallback(async (fresh: boolean) => {
    const query = new URLSearchParams();
    if (pageToken) query.set('pageToken', pageToken);
    if (fresh) query.set('fresh', '1');
    const path = query.size ? 'tasks?' + query : 'tasks';
    try { return await readFeishu<FeishuTasks>(path); }
    catch (error) {
      if (error instanceof FeishuRequestError && (error.kind === 'not-connected' || error.kind === 'reconnect')) void reload();
      throw error;
    }
  }, [pageToken, reload]);
  const { value, error, refresh } = usePageData(read, { freshOnRefresh: true });
  const now = Date.now();
  const today = dayKey(now);
  const tasks = value && [...value.items].sort((a, b) =>
    (a.due === undefined ? Infinity : sortTime(a.due)) - (b.due === undefined ? Infinity : sortTime(b.due)));
  return <div className="yard-integration-content">
    <div className="yard-integration-toolbar">
      <h2>Assigned to me</h2>
      <button type="button" className="yard-integration-refresh" onClick={refresh} aria-label="Refresh tasks" title="Refresh tasks">
        <RefreshCw size={15} aria-hidden="true" />
      </button>
    </div>
    <PageError error={error} retry={refresh} />
    {error && <button type="button" onClick={() => navigate(feishuSettingsRoute)}>Feishu settings</button>}
    {!tasks ? !error && <p className="yard-page-muted" role="status">Loading tasks...</p>
      : !tasks.length ? <p>{pages.length > 1 || value?.nextPageToken ? 'No pending tasks on this page.' : 'No pending tasks assigned to you.'}</p>
      : <ul className="yard-feishu-tasks" aria-label="Pending Feishu tasks">{tasks.map(task => {
        const due = task.due;
        const overdue = typeof due === 'string' ? due < today : typeof due === 'number' && due < now;
        return <li key={task.id} className="yard-feishu-task">
          <div>
            <strong>{task.title}</strong>
            {task.description && <p>{task.description}</p>}
          </div>
          <div className="yard-feishu-task-due" data-overdue={overdue || undefined}>
            {overdue && <strong>Overdue</strong>}
            {typeof due === 'number' ? <time dateTime={new Date(due).toISOString()}>{calendarDate.format(due)}, {calendarTime.format(due)}</time>
              : due ? <time dateTime={due}>{calendarDate.format(localDate(due))}</time> : <span>No due date</span>}
          </div>
          <a href={task.url} target="_blank" rel="noreferrer" aria-label={'Open in Feishu: ' + task.title} title="Open in Feishu">
            <ExternalLink size={15} aria-hidden="true" />
          </a>
        </li>;
      })}</ul>}
    {(pages.length > 1 || value?.nextPageToken) && <nav className="yard-integration-pagination" aria-label="Task pages">
      <button type="button" disabled={pages.length <= 1} onClick={() => setPages(pages.slice(0, -1))}
        aria-label="Previous page" title="Previous page"><ArrowLeft size={15} aria-hidden="true" /></button>
      <span>Page {pages.length}</span>
      <button type="button" disabled={!value?.nextPageToken} onClick={() => {
        if (value?.nextPageToken) setPages([...pages, value.nextPageToken]);
      }} aria-label="Next page" title="Next page"><ArrowRight size={15} aria-hidden="true" /></button>
    </nav>}
  </div>;
}

export default function FeishuPage({ route, navigate }: { route: string; navigate(route: string): void }) {
  const { status, error, reload } = useFeishu();
  const connection = boundFeishu(status);
  const tasks = route === feishuTasksRoute;
  const documents = route === feishuDocumentsRoute;
  const title = documents ? 'Feishu documents' : tasks ? 'Feishu tasks' : 'Feishu calendar';
  return <article className="yard-workspace-page yard-integration-page yard-feishu-page" aria-label={title}>
    <header><h1>Feishu</h1>
      {connection?.account.organization && <span className="yard-integration-context">{connection.account.organization}</span>}
    </header>
    {!status ? error ? <PageError error={error} retry={() => { void reload(); }} /> : <p role="status">Checking connection...</p>
      : status.state === 'connected' ? <>
        <nav className="yard-integration-content yard-feishu-views" aria-label="Feishu views">
          <button type="button" aria-current={!tasks && !documents ? 'page' : undefined} onClick={() => navigate(feishuRoute)}><CalendarDays size={15} aria-hidden="true" />Calendar</button>
          <button type="button" aria-current={tasks ? 'page' : undefined} onClick={() => navigate(feishuTasksRoute)}><ListTodo size={15} aria-hidden="true" />My tasks</button>
          <button type="button" aria-current={documents ? 'page' : undefined} onClick={() => navigate(feishuDocumentsRoute)}><FileText size={15} aria-hidden="true" />Documents</button>
        </nav>
        {tasks ? status.account.taskAccess ? <MyTasks key={status.account.name} navigate={navigate} />
          : <section className="yard-page-section yard-integration-content">
            <p>Task access is not authorized.</p>
            <button type="button" onClick={() => navigate(feishuSettingsRoute)}><Link size={14} aria-hidden="true" />Feishu settings</button>
          </section> : documents ? <FeishuDocuments key={status.account.name} canPreview={status.account.documentAccess === true}
            canSearch={status.account.documentSearchAccess === true} canSelect={status.account.selectorAccess === true}
            canShowMember={status.account.memberProfileAccess === true} navigate={navigate} /> : <FeishuCalendar key={status.account.name} />}
      </>
      : <section className="yard-page-section yard-integration-content">
        <p>{status.state === 'reconnect' ? 'Feishu authorization has expired.' : status.state === 'unconfigured'
          ? 'Feishu is not enabled on this Yard server.' : 'No Feishu account is connected.'}</p>
        <button type="button" onClick={() => navigate(feishuSettingsRoute)}><Link size={14} />
          {status.state === 'reconnect' ? 'Reconnect Feishu' : 'Feishu settings'}</button>
      </section>}
  </article>;
}
