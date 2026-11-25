import { useEffect, useState } from 'react';
import type { ThreadListResponse } from '../../lib/codex-protocol.ts';
import type { ProjectSection } from '../native/browser-sidebar-sections.ts';
import { record } from '../native/protocol.ts';
import { startupSidebar, type StartupSidebar, type StartupThread } from '../native/startup-sidebar.ts';

type Source = { hostId: string; data: StartupSidebar };
type SectionQuery = { hostId: string; id: string; memberIds: string[] };
type List = (hostId: string, params: Record<string, unknown>) => Promise<ThreadListResponse>;

/** Explicit native membership is independent of the bounded Recents page.
 * Use the ordinary filtered list contract, never a transcript or identity read. */
export async function loadSidebarSectionThreads(queries: SectionQuery[], list: List) {
  const result = new Map<string, StartupThread>();
  for (const query of queries) {
    const members = new Set(query.memberIds), seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await list(query.hostId, { sectionId: query.id, archived: false, useStateDbOnly: true, sourceKinds: [],
        sortKey: 'section_position', sortDirection: 'asc', limit: 100, ...(cursor ? { cursor } : {}) });
      const raw = page.data.map(record);
      // Projection intentionally stays bounded; list pagination supplies chunks.
      for (let offset = 0; offset < raw.length; offset += 50) {
        const threads = startupSidebar(raw.slice(offset, offset + 50), {}, page.readStates ?? {}, query.hostId).threads;
        for (const thread of threads) if (members.has(thread.id)) {
          const projectId = raw.find(value => value.id === thread.id)?.projectId;
          result.set(query.hostId + ':' + thread.id, { ...thread, projectId: typeof projectId === 'string' ? projectId : null });
        }
      }
      cursor = typeof page.nextCursor === 'string' && page.nextCursor ? page.nextCursor : undefined;
      if (cursor && seen.has(cursor)) throw new Error('Chat section returned a repeated page cursor.');
      if (cursor) seen.add(cursor);
    } while (cursor);
  }
  return result;
}

export function useSidebarSectionThreads(sections: ProjectSection[], sources: Source[], transport: {
  list: List; subscribe(listener: (change: { disconnected?: boolean }) => void): () => void;
}) {
  const [threads, setThreads] = useState(() => new Map<string, StartupThread>());
  const [error, setError] = useState<string>();
  const [revision, retry] = useState(0);
  const queries = sections.flatMap(section => Object.entries(section.hostSectionIds ?? {}).flatMap(([hostId, id]) => {
    const source = sources.find(source => source.hostId === hostId);
    const memberIds = (section.threads ?? []).filter(thread => thread.hostId === hostId).map(thread => thread.id);
    return source && memberIds.some(id => !source.data.threads.some(thread => thread.id === id)) ? [{ hostId, id, memberIds }] : [];
  }));
  const queryKey = JSON.stringify(queries);
  useEffect(() => transport.subscribe(change => { if (!change.disconnected) retry(previous => previous + 1); }), []);
  useEffect(() => {
    let live = true;
    if (!queries.length) { setThreads(new Map()); setError(undefined); return; }
    void loadSidebarSectionThreads(queries, transport.list)
      .then(next => { if (live) { setThreads(next); setError(undefined); } }, failure => {
        if (live) setError(failure instanceof Error ? failure.message : String(failure));
      });
    return () => { live = false; };
  }, [queryKey, revision]);
  return { threads, error, retry: () => retry(previous => previous + 1) };
}
