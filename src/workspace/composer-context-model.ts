import { referenceFromPath, type ComposerReference } from './composer-references.ts';

/** Internal references are distinct from files dragged in from the desktop. */
export const composerReferenceMime = 'application/x-codex-yard-reference+json';

export function droppedComposerReference(reference: ComposerReference, hostId: string) {
  return JSON.stringify({ hostId, reference });
}

export function readDroppedComposerReference(serialized: string, hostId: string): ComposerReference | undefined {
  try {
    const value: unknown = JSON.parse(serialized);
    if (!value || typeof value !== 'object' || !('hostId' in value) || value.hostId !== hostId || !('reference' in value)) return;
    const reference = value.reference;
    if (!reference || typeof reference !== 'object' || !('kind' in reference) ||
        reference.kind !== 'file' && reference.kind !== 'directory' ||
        !('label' in reference) || typeof reference.label !== 'string' ||
        !('path' in reference) || typeof reference.path !== 'string' ||
        'hostId' in reference && reference.hostId !== hostId) return;
    const parsed = referenceFromPath(reference.label, reference.path);
    if (parsed?.kind === reference.kind) return { ...parsed, hostId };
  } catch { /* Other drag sources are not composer references. */ }
}

export type FileSelection = { text: string; startLine: number; endLine: number };

export function quoteFileSelection(selection: FileSelection) {
  const lines = selection.startLine === selection.endLine ? 'Line ' + selection.startLine
    : 'Lines ' + selection.startLine + '–' + selection.endLine;
  return lines + ':\n\n' + selection.text.split(/\r?\n/).map(line => '> ' + line).join('\n');
}

const emptyReferences: readonly ComposerReference[] = [];
type WebReferences = { owners: Map<string, ComposerReference>; snapshot: readonly ComposerReference[]; listeners: Set<() => void> };
const webReferences = new Map<string, WebReferences>();
const scopeKey = (hostId: string, threadId: string) => JSON.stringify([hostId, threadId]);

function referencesFor(hostId: string, threadId: string) {
  const key = scopeKey(hostId, threadId);
  let entry = webReferences.get(key);
  if (!entry) {
    entry = { owners: new Map(), snapshot: emptyReferences, listeners: new Set() };
    webReferences.set(key, entry);
  }
  return entry;
}

function publish(entry: WebReferences) {
  const snapshot = [...new Map([...entry.owners.values()].map(reference => [reference.path, reference])).values()];
  if (snapshot.length === entry.snapshot.length && snapshot.every((reference, index) => {
    const previous = entry.snapshot[index];
    return reference.path === previous?.path && reference.label === previous.label;
  })) return;
  entry.snapshot = snapshot.length ? snapshot : emptyReferences;
  for (const listener of entry.listeners) listener();
}

export function registerComposerWebReference(hostId: string, threadId: string, owner: string, reference: ComposerReference) {
  const entry = referencesFor(hostId, threadId);
  entry.owners.set(owner, reference);
  publish(entry);
  return () => {
    if (entry.owners.get(owner) !== reference) return;
    entry.owners.delete(owner);
    publish(entry);
    if (!entry.owners.size && !entry.listeners.size) webReferences.delete(scopeKey(hostId, threadId));
  };
}

export function readComposerWebReferences(hostId: string, threadId?: string) {
  return threadId ? webReferences.get(scopeKey(hostId, threadId))?.snapshot ?? emptyReferences : emptyReferences;
}

export function subscribeComposerWebReferences(hostId: string, threadId: string | undefined, listener: () => void) {
  if (!threadId) return () => {};
  const entry = referencesFor(hostId, threadId);
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
    if (!entry.owners.size && !entry.listeners.size) webReferences.delete(scopeKey(hostId, threadId));
  };
}
