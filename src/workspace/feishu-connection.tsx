import { CalendarDays, ContactRound, FileText, Link, Settings } from 'lucide-react';
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { FeishuAccount, FeishuStatus } from '../../lib/feishu.ts';

const FeishuWebDialog = lazy(() => import('./feishu-web-dialog.tsx'));

export const feishuRoute = '/feishu';
export const feishuTasksRoute = '/feishu/tasks';
export const feishuDocumentsRoute = '/feishu/documents';
export const feishuSettingsRoute = '/settings/feishu';

export class FeishuRequestError extends Error {
  readonly kind: string;
  constructor(kind: string) {
    super(kind === 'permissions' ? 'Feishu did not grant access. Check the user scopes in Feishu Developer Console and try again.'
      : kind === 'task-permissions' ? 'Feishu task access is missing. Check task:task:read in Feishu Developer Console and update access in Settings.'
      : kind === 'document-permissions' ? 'Feishu document access is missing. Check drive:drive in Feishu Developer Console and update access in Settings.'
      : kind === 'search-permissions' ? 'Feishu document search is missing. Check search:docs:read in Feishu Developer Console and update access in Settings.'
      : kind === 'selector-permissions' ? 'Check component:selector in Feishu Developer Console and update access in Settings.'
      : kind === 'profile-permissions' ? 'Check component:user_profile in Feishu Developer Console and update access in Settings.'
      : kind === 'invalid-search' ? 'Enter a search keyword of up to 30 characters.'
      : kind === 'document-preview-unconfigured' ? 'This Yard address does not have a Feishu component origin configured.'
      : kind === 'invalid-document' ? 'Enter a Feishu document or wiki link.'
      : kind === 'reconnect' ? 'Reconnect your Feishu account.'
      : kind === 'not-connected' ? 'No Feishu account is connected.'
      : kind === 'denied' ? 'Feishu authorization was canceled.'
      : kind === 'expired' ? 'Feishu sign-in expired. Start it again.'
      : 'Feishu is unavailable. Try again.');
    this.kind = kind;
  }
}

export async function readFeishu<T>(path: string, init?: RequestInit) {
  try {
    const response = await fetch('/api/feishu/' + path, init);
    if (response.ok) return await response.json() as T;
    const value = await response.json();
    if (typeof value.error === 'string') throw new FeishuRequestError(value.error);
  } catch (error) {
    if (error instanceof FeishuRequestError) throw error;
  }
  throw new FeishuRequestError('unavailable');
}

interface ConnectionView {
  status?: FeishuStatus;
  error: string;
  reload(): Promise<void>;
  disconnect(): Promise<void>;
}

const FeishuContext = createContext<ConnectionView | null>(null);

export function FeishuConnectionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<FeishuStatus>();
  const [error, setError] = useState('');
  const revision = useRef(0);
  const reload = useCallback(async () => {
    const request = ++revision.current;
    try {
      const next = await readFeishu<FeishuStatus>('status');
      if (request === revision.current) { setStatus(next); setError(''); }
    } catch {
      if (request === revision.current) setError('Could not check the Feishu connection.');
    }
  }, []);
  useEffect(() => {
    void reload();
    const focus = () => { void reload(); };
    window.addEventListener('focus', focus);
    return () => { window.removeEventListener('focus', focus); revision.current++; };
  }, [reload]);
  const disconnect = useCallback(async () => {
    const next = await readFeishu<FeishuStatus>('connection', { method: 'DELETE' });
    revision.current++;
    setStatus(next);
    setError('');
  }, []);
  const value = useMemo(() => ({ status, error, reload, disconnect }), [status, error, reload, disconnect]);
  return <FeishuContext.Provider value={value}>{children}</FeishuContext.Provider>;
}

export function useFeishu() {
  const value = useContext(FeishuContext);
  if (!value) throw new Error('Feishu connection provider is missing');
  return value;
}

export function boundFeishu(status: FeishuStatus | undefined) {
  return status?.state === 'connected' || status?.state === 'reconnect' ? status : undefined;
}

export function FeishuAvatar({ account }: { account: FeishuAccount }) {
  const [failed, setFailed] = useState(false);
  return <span className="yard-feishu-face" aria-hidden="true">
    {account.avatarUrl && !failed ? <img src={account.avatarUrl} alt="" onError={() => setFailed(true)} />
      : ([...account.name.trim()][0] ?? 'F').toLocaleUpperCase()}
  </span>;
}

export function FeishuSidebarAccount({ navigate }: { navigate(route: string): void }) {
  const connection = boundFeishu(useFeishu().status);
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const closeProfile = useCallback(() => setShowProfile(false), []);
  if (!connection) return null;
  const { account, state } = connection;
  const reconnect = state === 'reconnect';
  const label = 'Feishu account: ' + account.name + (reconnect ? ', reconnect required' : '');
  function go(route: string) {
    menu.current?.hidePopover();
    navigate(route);
  }
  return <>
    <button type="button" className="yard-feishu-avatar-button sidebar-item hover:bg-primary-ghost-hover"
      title={label} aria-label={label} aria-expanded={open} popoverTarget={id} data-feishu-reconnect={reconnect || undefined}
      onClick={event => {
        if (!menu.current) return;
        const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
        menu.current.style.left = bounds.left + 'px';
        menu.current.style.bottom = (innerHeight - bounds.top + 7) + 'px';
        menu.current.style.width = bounds.width + 'px';
      }}>
      <FeishuAvatar key={account.name} account={account} />
      <span className="yard-feishu-avatar-badge" aria-hidden="true"><Link size={8} /></span>
    </button>
    <div ref={menu} id={id} className="yard-source-profile-menu yard-feishu-account-popover bg-surface-elevated-secondary/90 backdrop-blur-sm"
      popover="auto" role="group" aria-label="Feishu account" onToggle={event => setOpen(event.newState === 'open')}>
      <div className="yard-feishu-identity">
        <FeishuAvatar account={account} />
        <div><strong>{account.name}</strong><small>{[account.organization, reconnect ? 'Reconnect required' : 'Feishu connected'].filter(Boolean).join(' · ')}</small></div>
      </div>
      {reconnect ? <button type="button" onClick={() => go(feishuSettingsRoute)}><Link size={14} />Reconnect Feishu</button>
        : <button type="button" onClick={() => go(feishuRoute)}><CalendarDays size={14} />Open Feishu calendar</button>}
      {!reconnect && <button type="button" onClick={() => go(feishuDocumentsRoute)}><FileText size={14} />Open Feishu documents</button>}
      {!reconnect && account.memberProfileAccess && <button type="button" onClick={() => {
        menu.current?.hidePopover();
        setShowProfile(true);
      }}><ContactRound size={14} />Member card</button>}
      <button type="button" onClick={() => go(feishuSettingsRoute)}><Settings size={14} />Manage connection</button>
    </div>
    {!reconnect && account.memberProfileAccess && showProfile && <Suspense fallback={null}>
      <FeishuWebDialog kind="profile" close={closeProfile} />
    </Suspense>}
  </>;
}
