import type { Page, ThreadItemSummary, TurnSummary } from '../../lib/codex-protocol.ts';
import { conversationSources, isSourceItem, type ConversationSources, type SourceItemsByTurn } from './conversation-sources-model.ts';
import type { OutputFile } from './output-types.ts';

export type ConversationAssetsSnapshot = {
  files: readonly OutputFile[];
  sources: ConversationSources;
  loading: boolean;
  initialLoading: boolean;
  complete: boolean;
  scannedTurns: number;
  totalTurns: number;
  error?: string;
};
type Reader = {
  list(cursor: string | null): Promise<Page<TurnSummary>>;
  activity(turnId: string): Promise<ThreadItemSummary[]>;
  outputs(turns: readonly TurnSummary[], cwd: string): Promise<OutputFile[]>;
  exists(file: OutputFile): Promise<boolean>;
};
const relevant = (item: ThreadItemSummary) => isSourceItem(item) || item.type === 'agentMessage' || item.type === 'imageGeneration';

/** A disposable client projection, rebuilt from the daemon after a page reload.
 * Transcript windows never own this collection or its activity hydration. */
export class ConversationAssets {
  private readonly turns = new Map<string, TurnSummary>();
  private order: string[] = [];
  private readonly full = new Set<string>();
  private readonly dirty = new Set<string>();
  private readonly outputs = new Map<string, OutputFile[]>();
  private readonly present = new Map<string, OutputFile>();
  private readonly checked = new Set<string>();
  private readonly failedChecks = new Set<string>();
  private readonly errors = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private pending?: Promise<void>;
  private discovery = Promise.resolve();
  private revision = 0;
  private listed = false;
  private loading = false;
  private initialScanSettled = false;
  private cwd: string;
  private snapshot: ConversationAssetsSnapshot = { files: [], sources: conversationSources([], new Map()),
    loading: false, initialLoading: true, complete: false, scannedTurns: 0, totalTurns: 0 };

  constructor(cwd = '') { this.cwd = cwd; }
  readonly read = () => this.snapshot;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  observe(incoming: readonly TurnSummary[], known?: SourceItemsByTurn, cwd = this.cwd) {
    let changed = false;
    if (cwd !== this.cwd) {
      this.cwd = cwd;
      for (const id of this.turns.keys()) this.dirty.add(id);
      changed = true;
    }
    for (const turn of incoming) {
      const previous = this.turns.get(turn.id);
      const authoritative = turn.itemsView === 'full' && turn.status !== 'inProgress';
      const items = authoritative ? new Map<string, ThreadItemSummary>() : new Map(previous?.items.map(item => [item.id, item]));
      for (const item of turn.items) if (relevant(item)) items.set(item.id, item);
      if (!authoritative) for (const item of known?.get(turn.id) ?? []) if (isSourceItem(item)) items.set(item.id, item);
      const next = [...items.values()];
      if (previous?.status === turn.status && previous.items.length === next.length &&
          previous.items.every((item, index) => item === next[index]) && (!authoritative || this.full.has(turn.id))) continue;
      if (!previous) this.order.push(turn.id);
      this.turns.set(turn.id, { ...turn, items: next, itemsView: authoritative || this.full.has(turn.id) ? 'full' : turn.itemsView });
      if (authoritative) this.full.add(turn.id);
      else if (turn.status === 'inProgress' || previous?.status === 'inProgress') this.full.delete(turn.id);
      this.dirty.add(turn.id);
      changed = true;
    }
    for (const [id, items] of known ?? []) {
      if (incoming.some(turn => turn.id === id) || this.full.has(id)) continue;
      const previous = this.turns.get(id);
      const merged = new Map(previous?.items.map(item => [item.id, item]));
      for (const item of items) if (isSourceItem(item)) merged.set(item.id, item);
      if (previous && merged.size === previous.items.length && previous.items.every(item => merged.get(item.id) === item)) continue;
      if (!previous) this.order.push(id);
      this.turns.set(id, { ...previous, id, status: previous?.status ?? 'completed', items: [...merged.values()] });
      changed = true;
    }
    if (changed) this.publish();
  }

  /** A real revert invalidates the projection; navigation and collapse do not. */
  invalidate() {
    this.revision++;
    this.pending = undefined;
    this.discovery = Promise.resolve();
    this.turns.clear(); this.order = []; this.full.clear(); this.dirty.clear(); this.outputs.clear();
    this.present.clear(); this.checked.clear(); this.failedChecks.clear(); this.errors.clear();
    this.listed = false; this.loading = false; this.initialScanSettled = false;
    this.publish();
  }

  load(reader: Reader, refresh = false) {
    if (this.pending) return this.pending;
    if (!refresh && this.snapshot.complete) return Promise.resolve();
    const revision = this.revision;
    const current = () => revision === this.revision;
    this.loading = true;
    this.errors.clear();
    this.publish();
    const run = async () => {
      try {
        // Show already observed files before waiting for older history or tools.
        await this.discover(reader, current, refresh);
        if (!current()) return;
        if (!this.listed || refresh) {
          let cursor: string | null = null;
          const cursors = new Set<string>(), ids: string[] = [];
          const beforeList = new Set(this.turns.keys());
          const activeAtStart = new Set([...this.turns.values()].filter(turn => turn.status === 'inProgress').map(turn => turn.id));
          do {
            const page = await reader.list(cursor);
            if (!current()) return;
            ids.push(...page.data.map(turn => turn.id));
            this.observe([...page.data].reverse());
            await this.discover(reader, current);
            if (!current()) return;
            cursor = page.nextCursor;
            if (cursor && cursors.has(cursor)) throw new Error('The host returned a repeated conversation cursor.');
            if (cursor) cursors.add(cursor);
          } while (cursor);
          const retained = new Set(ids);
          // A live turn can both start and finish while older pages are in
          // flight. Those replies predate it and cannot authoritatively drop it.
          for (const turn of this.turns.values()) if (turn.status === 'inProgress' || activeAtStart.has(turn.id) || !beforeList.has(turn.id)) retained.add(turn.id);
          for (const id of this.turns.keys()) if (!retained.has(id)) {
            this.turns.delete(id); this.full.delete(id); this.outputs.delete(id); this.dirty.delete(id);
          }
          this.order = [...new Set([...ids].reverse().concat([...retained].filter(id => !ids.includes(id))))];
          this.listed = true;
          this.publish();
        }
        // Two bounded readers share TurnStream.readActivity with the Work view.
        // Full tool output is discarded after its Sources/Outputs projection.
        const remaining = this.order.filter(id => !this.full.has(id) && this.turns.get(id)?.status !== 'inProgress');
        let offset = 0;
        const worker = async () => {
          while (offset < remaining.length && current()) {
            const id = remaining[offset++]!;
            try {
              const activity = await reader.activity(id);
              if (!current()) return;
              const turn = this.turns.get(id);
              if (turn) this.observe([{ ...turn, items: activity, itemsView: 'full' }]);
              await this.discover(reader, current);
            } catch (error) {
              if (current()) { this.errors.add(error instanceof Error ? error.message : String(error)); this.publish(); }
            }
          }
        };
        await Promise.all([worker(), worker()]);
      } catch (error) {
        if (current()) this.errors.add(error instanceof Error ? error.message : String(error));
      } finally {
        if (current()) { this.pending = undefined; this.loading = false; this.initialScanSettled = true; this.publish(); }
      }
    };
    this.pending = run();
    return this.pending;
  }

  private discover(reader: Reader, current: () => boolean, recheck = false) {
    // Activity workers may finish together. Serialize projection updates so an
    // older parse cannot overwrite a newer live turn after it was projected.
    const next = this.discovery.then(() => this.discoverNext(reader, current, recheck));
    this.discovery = next.catch(() => {});
    return next;
  }

  private async discoverNext(reader: Reader, current: () => boolean, recheck = false) {
    if (!current()) return;
    const ids = [...this.dirty];
    this.dirty.clear();
    for (const id of ids) {
      const turn = this.turns.get(id);
      if (!turn) continue;
      const files = await reader.outputs([turn], this.cwd);
      if (!current()) return;
      this.outputs.set(id, files);
    }
    const candidates = new Map([...this.outputs.values()].flat().map(file => [file.path, file]));
    const pending = [...candidates.values()].filter(file => recheck || !this.checked.has(file.path) || this.failedChecks.has(file.path));
    let offset = 0;
    const worker = async () => {
      while (offset < pending.length && current()) {
        const file = pending[offset++]!;
        try {
          const exists = !!file.url || await reader.exists(file);
          if (!current()) return;
          this.checked.add(file.path); this.failedChecks.delete(file.path);
          if (exists) this.present.set(file.path, file);
          else this.present.delete(file.path);
        } catch {
          if (!current()) return;
          // A temporary SSH/HTTP error keeps the last successful entry visible.
          this.failedChecks.add(file.path);
        }
        this.publish();
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (current()) this.publish();
  }

  private publish() {
    const turns = this.order.flatMap(id => this.turns.get(id) ?? []);
    const candidates = new Map([...this.outputs.values()].flat().map(file => [file.path, file]));
    const files = [...candidates.values()].filter(file => this.present.has(file.path));
    const failed = this.errors.size > 0 || [...this.failedChecks].some(path => candidates.has(path));
    this.snapshot = { files, sources: conversationSources(turns, new Map()), loading: this.loading, initialLoading: !this.initialScanSettled,
      complete: this.listed && !this.dirty.size && turns.every(turn => turn.status === 'inProgress' || this.full.has(turn.id)) && !failed,
      scannedTurns: turns.filter(turn => this.full.has(turn.id)).length, totalTurns: turns.length,
      ...(failed ? { error: [...this.errors][0] ?? 'Some files could not be checked. Try again.' } : {}) };
    for (const listener of this.listeners) listener();
  }
}
