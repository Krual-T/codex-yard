export class WorkspaceFileSaveError extends Error {
  readonly conflict: boolean;
  constructor(message: string, conflict = false) { super(message); this.conflict = conflict; }
}

export function workspaceBytesBase64(bytes: Uint8Array) {
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 0x8000) parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)));
  return btoa(parts.join(''));
}

export async function saveWorkspaceFile(value: { hostId: string; path: string; base64: string; expectedRevision: string }): Promise<{ revision: string }> {
  const response = await fetch('/api/files/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  const result: unknown = await response.json().catch(() => null);
  const data = result && typeof result === 'object' ? result as Record<string, unknown> : {};
  if (!response.ok) throw new WorkspaceFileSaveError(typeof data.error === 'string' ? data.error : 'Couldn’t save this file. Try again.', response.status === 409);
  if (typeof data.revision !== 'string' || !data.revision) throw new WorkspaceFileSaveError('The host did not confirm that this file was saved.');
  return { revision: data.revision };
}

export function downloadWorkspaceBytes(bytes: Uint8Array, name: string) {
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>]));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
