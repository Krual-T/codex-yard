import { record } from '../native/protocol.ts';
import type { ComposerReference } from './composer-references.ts';

type Rpc = (method: string, params: Record<string, unknown>) => Promise<unknown>;
export type ReferenceChoice = { reference: ComposerReference; description: string; matched?: boolean };

async function pages(read: (cursor: string | null) => Promise<unknown>) {
  const result: Record<string, unknown>[] = [], seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = record(await read(cursor));
    if (!Array.isArray(page.data)) throw new Error('The host returned an invalid resource list.');
    result.push(...page.data.map(record));
    cursor = typeof page.nextCursor === 'string' && page.nextCursor ? page.nextCursor : null;
    if (cursor && seen.has(cursor)) throw new Error('The host repeated a resource cursor.');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return result;
}

export async function composerAppChoices(rpc: Rpc, threadId?: string): Promise<ReferenceChoice[]> {
  const apps = await pages(cursor => rpc('app/list', { cursor, limit: 100, ...(threadId ? { threadId } : {}) }));
  return apps.flatMap(app => typeof app.id === 'string' && typeof app.name === 'string' && app.isEnabled !== false && app.isAccessible !== false
    ? [{ reference: { kind: 'app', label: app.name, path: 'app://' + app.id },
      description: typeof app.description === 'string' ? app.description : 'Use ' + app.name }] : []);
}

export async function composerResourceChoices(rpc: Rpc, threadId?: string): Promise<ReferenceChoice[]> {
  const servers = await pages(cursor => rpc('mcpServerStatus/list', { cursor, limit: 100, ...(threadId ? { threadId } : {}) }));
  return servers.flatMap(server => typeof server.name !== 'string' || !Array.isArray(server.resources) ? []
    : server.resources.map(record).flatMap(resource => typeof resource.uri !== 'string' || typeof resource.name !== 'string' ? []
      : [{ reference: { kind: 'resource' as const, label: typeof resource.title === 'string' ? resource.title : resource.name,
        path: 'mcp-resource://' + encodeURIComponent(server.name as string) + '/' + encodeURIComponent(resource.uri) },
      description: server.name + ' · ' + (typeof resource.description === 'string' ? resource.description : resource.uri) }]));
}

export async function composerThreadChoices(rpc: Rpc, hostId: string, query: string, threadId?: string): Promise<ReferenceChoice[]> {
  const result = record(await rpc('thread/list', { limit: 30, cursor: null, sortKey: 'updated_at', sortDirection: 'desc',
    modelProviders: [], ...(query ? { searchTerm: query, includeAttachedThreads: true } : {}) }));
  if (!Array.isArray(result.data)) throw new Error('The host returned an invalid chat list.');
  return result.data.map(record).flatMap(thread => typeof thread.id !== 'string' || thread.id === threadId || thread.ephemeral ? []
    : [{ reference: { kind: 'thread' as const, label: typeof thread.name === 'string' && thread.name.trim() ? thread.name
      : typeof thread.preview === 'string' && thread.preview.trim() ? thread.preview.trim().split('\n')[0]!.slice(0, 120) : 'Untitled chat',
    path: 'thread://' + thread.id + (hostId === 'local' ? '' : '?hostId=' + encodeURIComponent(hostId)), hostId },
    description: typeof thread.cwd === 'string' ? thread.cwd : 'Chat on ' + hostId, matched: true }]);
}

export async function composerFileChoices(rpc: Rpc, root: string, query: string, cancellationToken: string, hostId: string): Promise<ReferenceChoice[]> {
  const result = record(await rpc('fuzzyFileSearch', { roots: [root], query, cancellationToken }));
  if (!Array.isArray(result.files)) throw new Error('The host returned an invalid file list.');
  return result.files.map(record).flatMap(file => {
    if (typeof file.path !== 'string' || typeof file.root !== 'string') return [];
    const path = file.path.startsWith('/') ? file.path : file.root.replace(/\/$/, '') + '/' + file.path;
    const directory = file.match_type === 'directory';
    return [{ reference: { kind: directory ? 'directory' as const : 'file' as const, label: file.path,
      path: directory ? path.replace(/\/$/, '') + '/' : path, hostId }, description: file.root, matched: true }];
  });
}
