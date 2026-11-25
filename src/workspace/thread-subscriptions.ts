import { record, writeMethods } from '../native/protocol.ts';

// Match the pinned App's ordinary inactive-thread cache, per client and host.
const idleLimit = 10;
const idleTtl = 3 * 60 * 60 * 1000;
const retryDelay = 15_000;
interface Entry {
  id: string;
  status: string;
  provisional: boolean;
  requests: Set<string | number>;
  revision: number;
  idleSince?: number;
  retryAt?: number;
  releasing?: boolean;
}
interface Options {
  read(id: string): Promise<unknown>;
  unsubscribe(id: string): Promise<unknown>;
  now?: () => number;
  schedule?: (run: () => void, delay: number) => () => void;
  hasUnsentInput?: (id: string) => boolean;
  onError?: (error: unknown) => void;
}

/** Owns only this client's subscriptions. The daemon owns tasks and unloading. */
export class ThreadSubscriptions {
  private readonly entries = new Map<string, Entry>();
  private readonly views = new Map<string, number>();
  private readonly pending = new Map<string, number>();
  private readonly options: Options;
  private readonly now: () => number;
  private readonly schedule: NonNullable<Options['schedule']>;
  private cancel?: () => void;
  private generation = 0;
  private flushing = false;
  private disposed = false;
  constructor(options: Options) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.schedule = options.schedule ?? ((run, delay) => {
      const timer = setTimeout(run, delay);
      return () => clearTimeout(timer);
    });
  }

  retain(id: string) {
    this.views.set(id, (this.views.get(id) ?? 0) + 1);
    this.changed(id);
    let retained = true;
    return () => {
      if (!retained) return;
      retained = false;
      const count = (this.views.get(id) ?? 1) - 1;
      if (count) this.views.set(id, count); else this.views.delete(id);
      this.changed(id);
    };
  }

  async request<T>(method: string, params: Record<string, unknown>, run: () => Promise<T>): Promise<T> {
    const generation = this.generation;
    const id = typeof params.threadId === 'string' && writeMethods.has(method) ? params.threadId : undefined;
    if (id) {
      this.pending.set(id, (this.pending.get(id) ?? 0) + 1);
      this.changed(id);
    }
    try {
      const result = await run();
      if (generation !== this.generation || this.disposed) return result;
      if (['thread/start', 'thread/fork', 'thread/resume'].includes(method)) {
        const thread = record(record(result).thread);
        if (typeof thread.id === 'string') {
          const previous = this.entries.get(thread.id);
          this.entries.set(thread.id, { id: thread.id, status: String(record(thread.status).type ?? 'unknown'),
            provisional: !thread.path && !thread.preview && (!Array.isArray(thread.turns) || thread.turns.length === 0),
            requests: previous?.requests ?? new Set(), revision: (previous?.revision ?? 0) + 1 });
          this.changed(thread.id);
        }
      } else if (id && ['thread/unsubscribe', 'thread/archive', 'thread/delete'].includes(method)) {
        this.entries.delete(id);
        this.reschedule();
      }
      return result;
    } finally {
      if (id && generation === this.generation && !this.disposed) {
        const count = (this.pending.get(id) ?? 1) - 1;
        if (count) this.pending.set(id, count); else this.pending.delete(id);
        this.changed(id);
      }
    }
  }

  observe(message: { method?: unknown; params?: unknown; id?: unknown }) {
    const params = record(message.params), id = typeof params.threadId === 'string' ? params.threadId : record(params.thread).id;
    if (typeof id !== 'string') return;
    const entry = this.entries.get(id);
    if (!entry) return; // A global notification doesn't subscribe this client.
    if (message.method === 'thread/closed' || message.method === 'thread/deleted') {
      this.entries.delete(id);
    } else {
      if (message.method === 'thread/status/changed') entry.status = String(record(params.status).type ?? 'unknown');
      if (message.method === 'turn/started' || message.method === 'turn/completed') {
        entry.status = message.method === 'turn/started' ? 'active' : 'idle';
        entry.provisional = false;
        if (message.method === 'turn/completed') entry.requests.clear();
      }
      if (typeof message.id === 'string' || typeof message.id === 'number') entry.requests.add(message.id);
      if (message.method === 'serverRequest/resolved' && (typeof params.requestId === 'string' || typeof params.requestId === 'number')) {
        entry.requests.delete(params.requestId);
      }
    }
    this.changed(id);
  }

  // A new transport has no subscriptions. Keep mounted view interests so its
  // reconnecting resume cannot enter the inactive cache while still on screen.
  reset() {
    this.generation++;
    this.cancel?.(); this.cancel = undefined;
    this.entries.clear(); this.pending.clear();
  }
  dispose() { this.reset(); this.views.clear(); this.disposed = true; }

  refresh() { for (const id of this.entries.keys()) this.changed(id); }

  private eligible(entry: Entry) {
    return !this.views.has(entry.id) && !this.pending.has(entry.id) && !entry.provisional &&
      !entry.requests.size && !this.options.hasUnsentInput?.(entry.id) &&
      (entry.status === 'idle' || entry.status === 'systemError');
  }
  private changed(id: string) {
    const entry = this.entries.get(id);
    if (entry) {
      entry.revision++;
      if (!this.eligible(entry)) entry.idleSince = undefined;
      else entry.idleSince ??= this.now();
    }
    this.reschedule();
  }
  private candidates() {
    return [...this.entries.values()].filter(entry => entry.idleSince !== undefined && this.eligible(entry))
      .sort((a, b) => a.idleSince! - b.idleSince!);
  }
  private due(entry: Entry, candidates: Entry[], now: number) {
    const index = candidates.indexOf(entry);
    return index >= 0 && !entry.releasing && (entry.retryAt ?? 0) <= now &&
      (now - entry.idleSince! >= idleTtl || index < candidates.length - idleLimit);
  }
  private reschedule() {
    this.cancel?.(); this.cancel = undefined;
    if (this.disposed || this.flushing) return;
    const candidates = this.candidates(), now = this.now();
    let next = Infinity;
    for (const [index, entry] of candidates.entries()) {
      if (entry.releasing) continue;
      const due = index < candidates.length - idleLimit ? now : entry.idleSince! + idleTtl;
      next = Math.min(next, Math.max(due, entry.retryAt ?? 0));
    }
    if (next !== Infinity) this.cancel = this.schedule(() => {
      this.cancel = undefined;
      void this.releaseDue();
    }, Math.max(0, next - now));
  }
  private async releaseDue() {
    if (this.flushing) return;
    this.flushing = true;
    try {
      // Serial reads keep a large old cache from creating a new RPC burst.
      for (const entry of this.candidates()) {
        if (!this.due(entry, this.candidates(), this.now())) continue;
        entry.releasing = true;
        const revision = entry.revision;
        try {
          const { thread } = record(await this.options.read(entry.id));
          if (this.entries.get(entry.id) !== entry || revision !== entry.revision || !this.eligible(entry)) continue;
          const status = record(record(thread).status).type;
          if (status === 'notLoaded') { this.entries.delete(entry.id); continue; }
          if (status !== 'idle' && status !== 'systemError') {
            if (status === 'active') { entry.status = status; entry.idleSince = undefined; }
            else throw new Error('Cannot confirm that the inactive thread is idle.');
            continue;
          }
          // A reopened view resumes behind unsubscribe on the same transport.
          // Its newer entry must survive a late unsubscribe response.
          const reply = record(await this.options.unsubscribe(entry.id));
          if (!['unsubscribed', 'notSubscribed', 'notLoaded'].includes(String(reply.status))) throw new Error('Thread unsubscribe was not confirmed.');
          if (this.entries.get(entry.id) === entry && revision === entry.revision) this.entries.delete(entry.id);
        } catch (error) {
          if (this.entries.get(entry.id) === entry) entry.retryAt = this.now() + retryDelay;
          this.options.onError?.(error);
        } finally { entry.releasing = false; }
      }
    } finally { this.flushing = false; this.reschedule(); }
  }
}
