import { ExternalLink, GitPullRequest, KeyRound, Link, Unlink } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { codeupRoute, useCodeup } from './codeup-connection.tsx';
import { failureText, PageDialog, PageError, PageSection, SettingRow } from './page-controls.tsx';

const tokenGuide = 'https://help.aliyun.com/zh/yunxiao/user-guide/personal-access-token';

export function CodeupSettings({ navigate }: { navigate(route: string): void }) {
  const { status, error: statusError, reload, connect, disconnect } = useCodeup();
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const account = status && 'account' in status ? status.account : undefined;
  const connected = status?.state === 'connected';

  async function bind(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    setBusy(true); setError('');
    try {
      await connect(String(fields.get('organizationId') ?? ''), String(fields.get('token') ?? ''));
      form.reset();
      setEdit(false);
    } catch (cause) { setError(failureText(cause)); }
    finally { setBusy(false); }
  }

  async function unlink() {
    setBusy(true); setError('');
    try { await disconnect(); setEdit(false); }
    catch (cause) { setError(failureText(cause)); }
    finally { setBusy(false); setConfirm(false); }
  }

  return <PageSection title="Codeup account">
    <PageError error={statusError} retry={() => { void reload(); }} />
    <PageError error={error} />
    {!status ? !statusError && <p role="status">Checking connection...</p> : <>
      {account && <SettingRow label={<><strong>{account.name}</strong>
        <p>{account.organizationId} <span aria-hidden="true">/</span> {connected ? 'Connected' : 'Reconnect required'}</p></>}
        control={connected && <button type="button" onClick={() => navigate(codeupRoute)}><GitPullRequest size={14} />Open merge requests</button>} />}
      {(!connected || edit) && <form className="yard-codeup-connect" method="post" onSubmit={event => { void bind(event); }}>
        <label>Organization ID
          <input type="text" name="organizationId" defaultValue={account?.organizationId} required maxLength={128} autoComplete="off" spellCheck={false} disabled={busy} />
        </label>
        <label>Personal access token
          <input type="password" name="token" required maxLength={2048} autoComplete="off" spellCheck={false} disabled={busy} />
        </label>
        <a href={tokenGuide} target="_blank" rel="noreferrer">Token setup <ExternalLink size={13} aria-hidden="true" /></a>
        <div className="yard-page-inline">
          <button type="submit" className="yard-page-primary" disabled={busy}>
            <Link size={14} />{busy ? 'Checking access...' : connected ? 'Save token' : account ? 'Reconnect Codeup' : 'Connect Codeup'}
          </button>
          {edit && <button type="button" disabled={busy} onClick={() => { setEdit(false); setError(''); }}>Cancel</button>}
        </div>
      </form>}
      <SettingRow label="Required token permissions" control="Users and merge requests · Read only" />
      {account && <>
        {connected && !edit && <SettingRow label="Personal access token" control={<button type="button"
          onClick={() => { setEdit(true); setError(''); }}><KeyRound size={14} />Replace token</button>} />}
        <SettingRow label="Remove this connection from Yard" control={<button type="button" disabled={busy}
          onClick={() => { setError(''); setConfirm(true); }}><Unlink size={14} />Disconnect</button>} />
      </>}
    </>}
    {confirm && <PageDialog title="Disconnect Codeup?" close={() => { if (!busy) setConfirm(false); }}>
      <p>The Codeup entry and its saved token will be removed from Yard.</p>
      <footer><button type="button" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
        <button type="button" disabled={busy} onClick={() => { void unlink(); }}><Unlink size={14} />Disconnect</button></footer>
    </PageDialog>}
  </PageSection>;
}
