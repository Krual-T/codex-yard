import type { Page, TurnSummary } from '../../lib/codex-protocol.ts';
import { record } from '../native/protocol.ts';
import { attachedPrompt } from './composer-input.ts';
import { questionReplies } from '../native/async-questions.ts';

export type MessageLocation = { turnId: string; pageCursor: string | null; offset: number };
export type MessageMarker = {
  id: string; turnId: string; itemId?: string; kind?: 'plan'; prompt: string; response: string; attachments: string[];
};
export type NavigationWindow = { turns: TurnSummary[]; before: boolean; after: boolean };
type TurnPage = Page<TurnSummary> & { backwardsCursor?: string | null };
export type FetchNavigationTurns = (params: Record<string, unknown>) => Promise<TurnPage>;
const directories = new Map<string, MessageNavigationHistory>();

/** Preserve the original rail's 30-second cache across same-page navigation. */
export function messageNavigationHistory(hostId: string, threadId: string, fetchTurns: FetchNavigationTurns) {
  const key = JSON.stringify([hostId, threadId]);
  const history = directories.get(key) ?? new MessageNavigationHistory(fetchTurns);
  directories.delete(key);
  directories.set(key, history);
  if (directories.size > 32) directories.delete(directories.keys().next().value!);
  return history;
}

export const messageNavigationId = (turnId: string, itemId?: string) => JSON.stringify([turnId, itemId ?? null]);
const clip = (text: string) => {
  const characters = Array.from(text.trim());
  return characters.length > 240 ? characters.slice(0, 239).join('') + '…' : text.trim();
};

export function turnMessageMarkers(turn: TurnSummary): MessageMarker[] {
  const result: MessageMarker[] = [];
  let prompt: MessageMarker | undefined;
  for (const item of turn.items) {
    if (item.type === 'userMessage') {
      const attachments: string[] = [], text: string[] = [];
      const answers = questionReplies(item);
      if (answers.length) text.push(...answers.map(answer => answer.answer));
      else for (const part of Array.isArray(item.content) ? item.content.map(record) : []) {
        if (part.type === 'text' && typeof part.text === 'string') {
          const prompt = attachedPrompt(part.text);
          text.push(prompt.text);
          attachments.push(...prompt.attachments.map(file => file.name));
        } else if (part.type === 'localImage' || part.type === 'image') {
          attachments.push(typeof part.path === 'string' ? part.path.split(/[\\/]/).at(-1) || 'Image' : 'Image');
        }
      }
      prompt = { id: messageNavigationId(turn.id, prompt ? item.id : undefined), turnId: turn.id,
        itemId: item.id, prompt: clip(text.join('\n')), response: '', attachments: [...new Set(attachments)] };
      result.push(prompt);
    } else if (item.type === 'plan' && typeof item.text === 'string' && item.text.trim()) {
      const title = item.text.trim().split('\n')[0]!.replace(/^#{1,6}\s+/, '').trim();
      result.push({ id: messageNavigationId(turn.id, item.id), turnId: turn.id, itemId: item.id,
        kind: 'plan', prompt: clip(title) || 'Plan', response: clip(item.text), attachments: [] });
    } else if (item.type === 'agentMessage' && typeof item.text === 'string' && prompt) {
      prompt.response = clip(item.text);
    }
  }
  return result;
}

export function messageMarkers(locations: readonly MessageLocation[], known: readonly TurnSummary[],
  previews: ReadonlyMap<string, TurnSummary>): MessageMarker[] {
  const turns = new Map(known.filter(turn => !turn.id.startsWith('preparing:')).map(turn => [turn.id, turn]));
  const order = [...new Set([...locations.map(location => location.turnId), ...turns.keys()])];
  return order.flatMap(turnId => {
    const turn = turns.get(turnId) ?? previews.get(turnId);
    if (turn) return turnMessageMarkers(turn);
    return [{ id: messageNavigationId(turnId), turnId, prompt: '', response: '', attachments: [] }];
  });
}

export class NavigationTargetChanged extends Error {
  constructor() { super('The conversation changed while locating this message.'); }
}

/** The pinned rail's 10 × 100 metadata directory, using the existing host RPC.
 * Summaries already retain every user input and final reply, so previews and
 * distant navigation do not need to download tool output or resume a thread. */
export class MessageNavigationHistory {
  locations: MessageLocation[] = [];
  complete = false;
  readonly previews = new Map<string, TurnSummary>();
  private readonly fetchTurns: FetchNavigationTurns;
  private readonly cursors = new Map<string, string | null>();
  private readonly pending = new Map<string, Promise<TurnSummary>>();
  private indexing?: Promise<void>;
  private indexedAt?: number;
  private revision = 0;

  constructor(fetchTurns: FetchNavigationTurns) { this.fetchTurns = fetchTurns; }

  invalidate(reusePending = false) {
    if (reusePending && this.indexing) return;
    this.indexedAt = undefined; this.revision++;
  }

  async index(signal: AbortSignal) {
    signal.throwIfAborted();
    while (this.indexedAt === undefined || Date.now() - this.indexedAt >= 30_000) {
      // A leaving view aborts its own publication, not another view's shared read.
      this.indexing ??= this.readIndex().finally(() => { this.indexing = undefined; });
      await this.indexing;
      signal.throwIfAborted();
    }
    return { locations: this.locations, complete: this.complete };
  }

  private async readIndex() {
    const requested = this.revision;
    const locations: MessageLocation[] = [], seen = new Set<string>(), ids = new Set<string>();
    let cursor: string | null = null, complete = false;
    for (let page = 0; page < 10; page++) {
      const response = await this.fetchTurns({ cursor, limit: 100, sortDirection: 'desc', itemsView: 'notLoaded' });
      response.data.forEach((turn, offset) => {
        if (ids.has(turn.id)) return;
        ids.add(turn.id);
        locations.push({ turnId: turn.id, pageCursor: response.backwardsCursor ?? cursor, offset });
      });
      cursor = response.nextCursor;
      if (cursor === null) { complete = true; break; }
      if (seen.has(cursor)) throw new Error('The host returned a repeated navigation cursor.');
      seen.add(cursor);
    }
    if (requested !== this.revision) return;
    this.cursors.clear();
    this.locations = locations.reverse();
    this.complete = complete;
    this.indexedAt = Date.now();
  }

  private async cursor(location: MessageLocation, signal: AbortSignal) {
    const key = JSON.stringify(location);
    signal.throwIfAborted();
    if (this.cursors.has(key)) return this.cursors.get(key)!;
    if (!location.offset) return location.pageCursor;
    const page = await this.fetchTurns({ cursor: location.pageCursor, limit: location.offset,
      sortDirection: 'desc', itemsView: 'notLoaded' });
    signal.throwIfAborted();
    if (page.nextCursor === null) throw new NavigationTargetChanged();
    this.cursors.set(key, page.nextCursor);
    return page.nextCursor;
  }

  preview(turnId: string, signal: AbortSignal): Promise<TurnSummary> {
    const cached = this.previews.get(turnId);
    if (cached) return Promise.resolve(cached);
    const pending = this.pending.get(turnId);
    if (pending) return pending;
    const promise = (async () => {
      const location = this.locations.find(location => location.turnId === turnId);
      if (!location) throw new NavigationTargetChanged();
      const cursor = await this.cursor(location, signal);
      signal.throwIfAborted();
      const page = await this.fetchTurns({ cursor, limit: 1, sortDirection: 'desc', itemsView: 'summary' });
      signal.throwIfAborted();
      const turn = page.data[0];
      if (turn?.id !== turnId) throw new NavigationTargetChanged();
      this.previews.set(turnId, turn);
      return turn;
    })().finally(() => { if (this.pending.get(turnId) === promise) this.pending.delete(turnId); });
    this.pending.set(turnId, promise);
    return promise;
  }

  private async range(start: number, end: number, signal: AbortSignal): Promise<NavigationWindow> {
    const location = this.locations[end - 1];
    if (!location) throw new NavigationTargetChanged();
    const cursor = await this.cursor(location, signal);
    signal.throwIfAborted();
    const page = await this.fetchTurns({ cursor, limit: end - start, sortDirection: 'desc', itemsView: 'summary' });
    signal.throwIfAborted();
    const turns = page.data.slice().reverse();
    const expected = this.locations.slice(start, end);
    if (turns.length !== expected.length || turns.some((turn, index) => turn.id !== expected[index]?.turnId)) {
      throw new NavigationTargetChanged();
    }
    for (const turn of turns) this.previews.set(turn.id, turn);
    return { turns, before: start > 0, after: end < this.locations.length };
  }

  async around(turnId: string, signal: AbortSignal) {
    const position = this.locations.findIndex(location => location.turnId === turnId);
    if (position < 0) throw new NavigationTargetChanged();
    return this.range(Math.max(0, position - 4), Math.min(this.locations.length, position + 5), signal);
  }

  async extend(window: NavigationWindow, direction: 'before' | 'after', signal: AbortSignal) {
    const start = this.locations.findIndex(location => location.turnId === window.turns[0]?.id);
    const end = this.locations.findIndex(location => location.turnId === window.turns.at(-1)?.id) + 1;
    if (start < 0 || end === 0) throw new NavigationTargetChanged();
    const next = direction === 'before' ? await this.range(Math.max(0, start - 2), start, signal)
      : await this.range(end, Math.min(this.locations.length, end + 2), signal);
    return direction === 'before' ? { ...window, before: next.before, turns: [...next.turns, ...window.turns] }
      : { ...window, after: next.after, turns: [...window.turns, ...next.turns] };
  }
}
