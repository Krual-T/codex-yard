import { useEffect, useRef, useState } from 'react';
import { outputPreview, type OutputFile } from './output-types.ts';
import { failureText, PageDialog, PageError } from './page-controls.tsx';

export function canEditWorkspaceFile(file: OutputFile) {
  return !file.url && (file.preview === 'text' || file.preview === 'html' || file.preview === 'notebook'
    || /\.(?:csv|tsv|svg)$/i.test(file.name) || file.preview === null);
}

type FileEditTarget = { file: OutputFile; hostId: string; root: string; close(): void };
export type FileDraftStatus = 'clean' | 'dirty' | 'saving';
export type FileSave = () => Promise<boolean>;

export function WorkspaceFileRename({ file, hostId, root, close, onRename }: FileEditTarget & { onRename(value: OutputFile): void }) {
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(file.name), [saving, setSaving] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    const field = input.current!;
    field.focus({ preventScroll: true });
    const extension = file.name.lastIndexOf('.');
    field.setSelectionRange(0, extension > 0 ? extension : file.name.length);
  }, [file.name]);
  async function rename() {
    if (!name.trim() || name === file.name || saving) return;
    setSaving(true); setError('');
    try {
      const response = await fetch('/api/files/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hostId, path: file.path, workspaceRoot: root, name }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not rename this file.');
      if (typeof result.path !== 'string' || result.name !== name) throw new Error('The host did not confirm the new name.');
      onRename({ ...file, name, path: result.path, preview: outputPreview(name) });
    } catch (error) { setError(failureText(error)); }
    finally { setSaving(false); }
  }
  return <PageDialog title="Rename file" className="yard-file-rename-dialog" close={() => { if (!saving) close(); }}>
    <form onSubmit={event => { event.preventDefault(); void rename(); }}>
      <label>File name<input ref={input} value={name} onChange={event => setName(event.currentTarget.value)}
        type="text" required disabled={saving} maxLength={255} autoComplete="off" spellCheck={false} /></label>
      <PageError error={error} />
      <footer>
        <button type="button" onClick={close} disabled={saving}>Cancel</button>
        <button type="submit" className="yard-page-primary" disabled={!name.trim() || name === file.name || saving}>{saving ? 'Renaming…' : 'Rename'}</button>
      </footer>
    </form>
  </PageDialog>;
}
