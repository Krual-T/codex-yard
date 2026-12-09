import { ExternalLink, LogIn, Unlink } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { FeishuAuthorization, FeishuAuthorizationResult } from '../../lib/feishu.ts';
import { boundFeishu, FeishuAvatar, FeishuRequestError, feishuRoute, readFeishu, useFeishu } from './feishu-connection.tsx';
import { failureText, PageDialog, PageError, PageSection, SettingRow } from './page-controls.tsx';

const attemptHeaders = (id: string) => ({ 'X-Yard-Feishu-Attempt': id });
export function FeishuSettings({ navigate }: { navigate(route: string): void }) {
  const { status, error: statusError, reload, disconnect } = useFeishu();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [authorization, setAuthorization] = useState<FeishuAuthorization>();
  const connection = boundFeishu(status);
  const needsSetup = status?.state === 'unconfigured';
  const available = connection?.state === 'connected' ? connection.account : undefined;
  const access = available ? [['Tasks', available.taskAccess], ['Document preview', available.documentAccess],
    ['Full search', available.documentSearchAccess], ['Search component', available.selectorAccess], ['Member cards', available.memberProfileAccess]] as const : [];
  const missing = access.filter(([, granted]) => !granted).map(([label]) => label);
  useEffect(() => {
    if (!authorization) return;
    const { id, retryAfterMs } = authorization;
    const controller = new AbortController();
    const headers = attemptHeaders(id);
    let timer = window.setTimeout(poll, retryAfterMs);
    async function poll() {
      try {
        const result = await readFeishu<FeishuAuthorizationResult>('authorize/poll', { method: 'POST', headers, signal: controller.signal });
        if (controller.signal.aborted) return;
        if (result.state === 'pending') {
          timer = window.setTimeout(poll, result.retryAfterMs);
          return;
        }
        await reload();
        if (controller.signal.aborted) return;
        setAuthorization(undefined);
        navigate(feishuRoute);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setAuthorization(undefined);
        setError(failureText(cause));
      }
    }
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [authorization, navigate, reload]);

  async function authorize() {
    setBusy(true); setError('');
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    try {
      const next = await readFeishu<FeishuAuthorization>('authorize', { method: 'POST' });
      if (new URL(next.url).origin !== 'https://accounts.feishu.cn') throw new FeishuRequestError('unavailable');
      setAuthorization(next);
      try { tab?.location.replace(next.url); } catch { /* The dialog still has the sign-in button. */ }
    } catch (cause) {
      tab?.close();
      setError(failureText(cause));
    } finally { setBusy(false); }
  }

  async function cancelAuthorization() {
    if (!authorization) return;
    setAuthorization(undefined);
    setBusy(true);
    try {
      await readFeishu('authorize', { method: 'DELETE', headers: attemptHeaders(authorization.id) });
      await reload();
    } catch (cause) { setError(failureText(cause)); }
    finally { setBusy(false); }
  }

  async function unlink() {
    setBusy(true); setError('');
    try { await disconnect(); }
    catch (cause) { setError(failureText(cause)); }
    finally { setConfirm(false); setBusy(false); }
  }

  return <PageSection title="Feishu account">
    <PageError error={statusError} retry={() => { void reload(); }} />
    <PageError error={error} />
    {!status ? !statusError && <p role="status">Checking connection...</p>
      : <SettingRow label={connection ? <div className="yard-feishu-identity">
        <FeishuAvatar key={connection.account.name} account={connection.account} />
        <div><strong>{connection.account.name}</strong><small>{[connection.account.organization,
          connection.state === 'reconnect' ? 'Reconnect required' : 'Connected'].filter(Boolean).join(' · ')}</small></div>
      </div> : needsSetup ? 'Feishu app setup required' : 'No Feishu account connected'}
        description={needsSetup ? 'App ID and App Secret are missing from the Yard server configuration.' : undefined}
        control={<button type="button" className="yard-page-primary" disabled={busy || needsSetup || !!authorization} onClick={() => void authorize()}>
          <LogIn size={14} aria-hidden="true" />{busy ? 'Opening Feishu...' : available ? 'Update Feishu access'
            : connection ? 'Reconnect Feishu' : 'Sign in with Feishu'}
        </button>} />}
    {available && <SettingRow label="Permissions"
      description={missing.length ? 'Missing: ' + missing.join(', ') : undefined}
      control={missing.length ? 'Partially authorized' : 'All features authorized'} />}
    {(needsSetup || missing.length > 0) &&
      <details className="yard-feishu-app-setup">
        <summary>Feishu app setup</summary>
        {needsSetup && <SettingRow label="Yard server environment" control={<>
          <code>AGENTS_FEISHU_APP_ID</code><br /><code>AGENTS_FEISHU_APP_SECRET</code>
        </>} />}
        <a href="https://open.feishu.cn/app" target="_blank" rel="noreferrer">
          Feishu Developer Console <ExternalLink size={13} aria-hidden="true" />
        </a>
      </details>}
    {connection && <SettingRow label="Remove this connection from Yard"
      control={<button type="button" disabled={busy || !!authorization} onClick={() => { setError(''); setConfirm(true); }}><Unlink size={14} />Disconnect</button>} />}
    {authorization && <PageDialog title="Sign in with Feishu" close={() => void cancelAuthorization()}>
      <p role="status">Waiting for Feishu authorization…</p>
      <footer><button type="button" onClick={() => void cancelAuthorization()}>Cancel</button>
        <button type="button" className="yard-page-primary" onClick={() => window.open(authorization.url, '_blank', 'noopener,noreferrer')}>
          <ExternalLink size={14} aria-hidden="true" />Open Feishu
        </button></footer>
    </PageDialog>}
    {confirm && <PageDialog title="Disconnect Feishu?" close={() => { if (!busy) setConfirm(false); }}>
      <p>The Feishu calendar, tasks, documents and account shortcut will be hidden in Yard.</p>
      <footer><button type="button" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
        <button type="button" disabled={busy} onClick={() => void unlink()}><Unlink size={14} />Disconnect</button></footer>
    </PageDialog>}
  </PageSection>;
}
