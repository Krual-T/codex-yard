import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { requestWorkspaceFetch } from '../native/browser-workspace-rpc.ts';
import { sendHostMessage } from './host.ts';
import './workspace-pages.css';

export const fetchHost = <T,>(endpoint: string, params: Record<string, unknown> = {}, hostId = 'local') =>
  requestWorkspaceFetch<T>(sendHostMessage, endpoint, params, hostId);
export const failureText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function usePageData<T>(read: (fresh: boolean) => Promise<T>, { freshOnRefresh = false } = {}) {
  const [revision, setRevision] = useState<{ read: typeof read }>();
  const [result, setResult] = useState<{ read: typeof read; revision: typeof revision; value: T }>();
  const [failure, setFailure] = useState<{ read: typeof read; revision: typeof revision; error: string }>();
  const refresh = useCallback(() => setRevision({ read }), [read]);
  useEffect(() => {
    let current = true;
    setFailure(undefined);
    void read(freshOnRefresh && revision?.read === read)
      .then(value => { if (current) setResult({ read, revision, value }); },
        error => { if (current) setFailure({ read, revision, error: failureText(error) }); });
    return () => { current = false; };
  }, [read, revision, freshOnRefresh]);
  return {
    value: result?.read === read && (!freshOnRefresh || result.revision === revision) ? result.value : undefined,
    error: failure?.read === read && failure.revision === revision ? failure.error : '',
    refresh,
  };
}

export function PageSection({ title, children }: { title: string; children: ReactNode }) {
  return <section className="yard-page-section"><h2>{title}</h2>{children}</section>;
}
export function SettingRow({ label, description, control }: { label: ReactNode; description?: ReactNode; control: ReactNode }) {
  return <div className="yard-setting-row"><div><div>{label}</div>{description && <p>{description}</p>}</div><div>{control}</div></div>;
}
export function Toggle({ checked, disabled = false, onChange, ariaLabel }: {
  checked: boolean; disabled?: boolean; onChange(value: boolean): void; ariaLabel: string;
}) {
  return <input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-label={ariaLabel}
    onChange={event => onChange(event.currentTarget.checked)} />;
}
export function PageError({ error, retry }: { error?: string; retry?(): void }) {
  return error ? <p role="alert" className="yard-page-error">{error}{retry && <> <button type="button" onClick={retry}>Retry</button></>}</p> : null;
}
export function PageDialog({ title, close, children, className }: { title: string; close(): void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className={['yard-page-dialog', className].filter(Boolean).join(' ')} aria-label={title}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><h2>{title}</h2><button type="button" onClick={close} aria-label="Close">×</button></header>{children}
  </dialog>;
}

export interface PageProject { id: string; label: string; hostId: string }
export interface WorkspacePageProps { route: string; navigate(route: string): void; projects: PageProject[]; hosts: { hostId: string; label: string }[] }
