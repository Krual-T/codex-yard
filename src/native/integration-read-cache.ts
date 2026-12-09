interface Entry<T> {
  result: Promise<T>;
  settled?: { value: T; expiresAt: number };
}

// Each instance belongs to a single integration endpoint. Its caller checks
// the connection before use and clears it when access changes.
export class IntegrationReadCache<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private readonly capacity: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(capacity: number, ttlMs: number, now: () => number = Date.now) {
    this.capacity = capacity;
    this.ttlMs = ttlMs;
    this.now = now;
  }

  read(key: string, fresh: boolean, load: () => Promise<T>): Promise<T> {
    const entry = this.entries.get(key);
    if (entry && (!entry.settled || !fresh && entry.settled.expiresAt > this.now())) return entry.result;

    const next: Entry<T> = { result: Promise.resolve().then(load) };
    this.entries.delete(key);
    this.entries.set(key, next);
    next.result = next.result.then(value => {
      // A disconnect or permission failure can invalidate an in-flight read.
      if (this.entries.get(key) === next) {
        next.settled = { value, expiresAt: this.now() + this.ttlMs };
        const settled = [...this.entries].filter(([, candidate]) => candidate.settled);
        for (const [oldKey] of settled.slice(0, Math.max(0, settled.length - this.capacity))) this.entries.delete(oldKey);
      }
      return value;
    }, error => {
      if (this.entries.get(key) === next) this.entries.delete(key);
      throw error;
    });
    return next.result;
  }

  removeValue(key: string, value: T) {
    const settled = this.entries.get(key)?.settled;
    if (settled && settled.value === value) this.entries.delete(key);
  }

  clear() { this.entries.clear(); }
}
