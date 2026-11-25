import type { ThreadResponse } from '../../lib/codex-protocol.ts';
import { requestWorkspaceFetch } from '../native/browser-workspace-rpc.ts';
import { record } from '../native/protocol.ts';
import { request, sendHostMessage } from './host.ts';

const fetch = <T,>(method: string, params: Record<string, unknown>) =>
  requestWorkspaceFetch<T>(sendHostMessage, method, params, typeof params.hostId === 'string' ? params.hostId : 'local');

export async function markSidebarThread(threadId: string, hostId: string, unread: boolean) {
  const { thread, readState } = await request<ThreadResponse>('thread/read', { threadId, includeTurns: false }, { hostId });
  if (thread.id !== threadId || !readState) throw new Error('This host has not provided read receipts. Refresh the chat and try again.');
  if ((readState.firstUnread != null) === unread) return;
  await request('thread/readState/update', { threadId, expectedRevision: readState.revision,
    operation: { type: unread ? 'unread' : 'read' } }, { hostId });
}

export const moveSidebarThreadProject = (threadId: string, hostId: string, projectId: string | null) =>
  fetch('thread-projects', { operation: 'setMembership', value: { threadId, hostId, projectless: projectId === null,
    assignment: projectId === null ? null : hostId === 'local' ? { projectKind: 'local', projectId } : { projectKind: 'remote', projectId, hostId } } });

export const permanentlyDeleteSidebarThread = (threadId: string, hostId: string) =>
  request('thread/delete', { threadId, confirmedThreadId: threadId }, { hostId, type: 'thread-permanent-delete' });

export async function reorderSidebarProjectChats(projectId: string, ids: string[]) {
  // Read the canonical projection immediately before writing one project's metadata.
  const current = record(await fetch('get-global-state', { key: 'sidebar-project-thread-orders' }));
  await fetch('set-global-state', { key: 'sidebar-project-thread-orders', value: { ...record(current.value),
    [projectId]: { ...record(record(current.value)[projectId]), threadIds: ids } } });
}

export const reorderSidebarPins = (hostId: string, threadIds: string[]) => fetch('set-pinned-threads-order', { hostId, threadIds });

export async function reorderSidebarProjects(ids: string[]) {
  const current = record(await fetch('get-global-state', { key: 'project-order' }));
  const previous = Array.isArray(current.value) ? current.value.filter((id): id is string => typeof id === 'string') : [];
  await fetch('set-global-state', { key: 'project-order', value: [...new Set([...ids, ...previous])] });
}
