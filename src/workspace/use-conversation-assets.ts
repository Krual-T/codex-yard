import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Page, TurnSummary } from '../../lib/codex-protocol.ts';
import { ConversationAssets } from './conversation-assets.ts';
import { onConversationHistoryChanged, readTurnActivity, request } from './host.ts';
import { loadMessageReader } from './load-message-reader.ts';
import { outputFileUrl } from './output-types.ts';
import { mergeLiveTurns, type TurnStream } from './turn-stream.ts';
import type { SourceItemsByTurn } from './conversation-sources-model.ts';

export type ConversationAssetsScope = { hostId: string; threadId: string; cwd?: string; enabled?: boolean };
const caches = new Map<string, ConversationAssets>();
const emptyTurns: readonly TurnSummary[] = [];
const emptySources: SourceItemsByTurn = new Map();
const noSubscription = () => () => {};
const readEmptyTurns = () => emptyTurns;
const readEmptySources = () => emptySources;

export function useConversationAssets(turns: readonly TurnSummary[] | undefined, stream: TurnStream | undefined,
  scope: ConversationAssetsScope) {
  const { hostId, threadId, cwd, enabled = true } = scope;
  const cache = useMemo(() => {
    const key = hostId + '\0' + threadId;
    let value = caches.get(key);
    if (!value) { value = new ConversationAssets(cwd); caches.set(key, value); }
    return value;
  }, [hostId, threadId]);
  const live = useSyncExternalStore(stream?.subscribe ?? noSubscription, stream?.read ?? readEmptyTurns);
  const known = useSyncExternalStore(stream?.subscribe ?? noSubscription, stream?.readSources ?? readEmptySources);
  const snapshot = useSyncExternalStore(cache.subscribe, cache.read);
  const reader = useMemo(() => ({
    list: (cursor: string | null) => request<Page<TurnSummary>>('thread/turns/list', {
      threadId, cursor, limit: 50, sortDirection: 'desc', itemsView: 'summary',
    }, { hostId }),
    activity: (turnId: string) => stream ? stream.readActivity(turnId, readTurnActivity) : readTurnActivity(threadId, turnId, hostId),
    outputs: async (saved: readonly TurnSummary[], root: string) => (await loadMessageReader()).linkedWorkspaceOutputs(saved, root),
    exists: async (file: Parameters<typeof outputFileUrl>[0]) => {
      const response = await fetch(outputFileUrl(file, 'content', hostId), { method: 'HEAD', signal: AbortSignal.timeout(15_000) });
      if (response.status === 404 || response.status === 410) return false;
      if (!response.ok) throw new Error('Could not check this file.');
      return true;
    },
  }), [hostId, threadId, stream]);
  const retry = useCallback(() => { void cache.load(reader, true); }, [cache, reader]);
  useEffect(() => {
    cache.observe(mergeLiveTurns(turns ?? emptyTurns, live), known, cwd);
    if (enabled) void cache.load(reader);
  }, [cache, reader, turns, live, known, cwd, enabled]);
  useEffect(() => {
    // Reopening a cached conversation also checks changes made by other clients
    // while this projection had no visible consumer.
    if (enabled) void cache.load(reader, true);
  }, [cache, reader, enabled]);
  useEffect(() => {
    // A turn may finish while an older page is still being hydrated.
    if (enabled && !snapshot.loading && !snapshot.complete && !snapshot.error) void cache.load(reader);
  }, [cache, reader, enabled, snapshot.loading, snapshot.complete, snapshot.error]);
  useEffect(() => {
    if (!enabled) return;
    return onConversationHistoryChanged(threadId, reverted => {
      if (reverted) cache.invalidate();
      void cache.load(reader, true);
    }, hostId);
  }, [cache, reader, hostId, threadId, enabled]);
  return { ...snapshot, retry };
}
