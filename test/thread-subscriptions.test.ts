import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { ThreadSubscriptions } from '../src/workspace/thread-subscriptions.ts';

const ttl = 3 * 60 * 60 * 1000;
function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const unsubscribed: string[] = [], reads: string[] = [], errors: unknown[] = [];
  const threads = new Map<string, { id: string; path: string | null; preview?: string; status: { type: string } }>();
  const drafts = new Set<string>();
  let read = async (id: string): Promise<unknown> => { reads.push(id); return { thread: threads.get(id) }; };
  let unsubscribe = async (id: string): Promise<unknown> => { unsubscribed.push(id); return { status: 'unsubscribed' }; };
  const cache = new ThreadSubscriptions({ read: id => read(id), unsubscribe: id => unsubscribe(id),
    hasUnsentInput: id => drafts.has(id), onError: error => errors.push(error) });
  t.after(() => cache.dispose());
  async function resume(id: string, status = 'idle', path: string | null = '/fixture/thread') {
    threads.set(id, { id, path, status: { type: status } });
    await cache.request('thread/resume', { threadId: id }, async () => ({ thread: threads.get(id) }));
  }
  async function advance(ms = 0) { t.mock.timers.tick(ms); await setImmediate(); t.mock.timers.tick(0); await setImmediate(); }
  function status(id: string, type: string) {
    threads.get(id)!.status = { type };
    cache.observe({ method: 'thread/status/changed', params: { threadId: id, status: { type } } });
  }
  return { cache, threads, drafts, resume, advance, status, reads, unsubscribed, errors,
    readWith(value: typeof read) { read = value; }, unsubscribeWith(value: typeof unsubscribe) { unsubscribe = value; } };
}

test('keeps ten idle subscriptions and releases the oldest excess, without interrupting tasks', async t => {
  const h = fixture(t);
  for (let i = 0; i < 13; i++) { await h.resume(String(i)); await h.advance(1); }
  assert.deepEqual(h.unsubscribed, ['0', '1', '2']);
  await h.advance(ttl - 13);
  assert.deepEqual(h.unsubscribed, ['0', '1', '2']);
  await h.advance(13);
  assert.equal(h.unsubscribed.length, 13);
});

test('view reference counts protect a conversation until its last mounted view leaves', async t => {
  const h = fixture(t), first = h.cache.retain('open'), second = h.cache.retain('open');
  await h.resume('open');
  await h.advance(ttl * 2);
  first(); first();
  await h.advance(ttl);
  assert.deepEqual(h.unsubscribed, []);
  second();
  await h.advance(ttl - 1);
  assert.deepEqual(h.unsubscribed, []);
  await h.advance(1);
  assert.deepEqual(h.unsubscribed, ['open']);
});

test('active work and unanswered server requests stay subscribed, with a fresh TTL after completion', async t => {
  const h = fixture(t);
  await h.resume('running', 'active'); await h.resume('approval');
  h.cache.observe({ id: 42, method: 'item/commandExecution/requestApproval', params: { threadId: 'approval' } });
  await h.advance(ttl * 2);
  assert.deepEqual(h.unsubscribed, []);
  h.status('running', 'idle');
  h.cache.observe({ method: 'serverRequest/resolved', params: { threadId: 'approval', requestId: 42 } });
  await h.advance(ttl - 1);
  assert.deepEqual(h.unsubscribed, []);
  await h.advance(1);
  assert.deepEqual(h.unsubscribed.sort(), ['approval', 'running']);
});

test('new unsaved drafts and pending writes are excluded from the idle cache', async t => {
  const h = fixture(t), send = gate<unknown>();
  await h.resume('draft', 'idle', null); await h.resume('sending');
  const pending = h.cache.request('turn/start', { threadId: 'sending' }, () => send.promise);
  await h.advance(ttl * 2);
  assert.deepEqual(h.unsubscribed, []);
  h.status('sending', 'active'); send.resolve({}); await pending;
  await h.advance(ttl);
  assert.deepEqual(h.unsubscribed, []);
  h.cache.observe({ method: 'turn/completed', params: { threadId: 'sending', turn: { id: 'turn', status: 'completed' } } });
  h.threads.get('sending')!.status = { type: 'idle' };
  await h.advance(ttl);
  assert.deepEqual(h.unsubscribed, ['sending']);
});

test('unsent input protects an existing conversation until it is cleared, then starts a fresh TTL', async t => {
  const h = fixture(t); await h.resume('draft');
  await h.advance(ttl / 2);
  h.drafts.add('draft'); h.cache.refresh();
  await h.advance(ttl * 2);
  assert.deepEqual(h.unsubscribed, []);
  h.drafts.clear(); h.cache.refresh();
  await h.advance(ttl - 1);
  assert.deepEqual(h.unsubscribed, []);
  await h.advance(1);
  assert.deepEqual(h.unsubscribed, ['draft']);
});

test('completed turns clear obsolete approval requests even without a resolved notification', async t => {
  const h = fixture(t); await h.resume('finished', 'active');
  h.cache.observe({ id: 1, method: 'item/commandExecution/requestApproval', params: { threadId: 'finished' } });
  h.threads.get('finished')!.status = { type: 'idle' };
  h.cache.observe({ method: 'turn/completed', params: { threadId: 'finished' } });
  await h.advance(ttl);
  assert.deepEqual(h.unsubscribed, ['finished']);
});

test('a fresh backend read protects work whose active notification was missed', async t => {
  const h = fixture(t); await h.resume('background');
  h.threads.get('background')!.status = { type: 'active' };
  await h.advance(ttl);
  assert.deepEqual(h.reads, ['background']);
  assert.deepEqual(h.unsubscribed, []);
  h.status('background', 'idle'); await h.advance(ttl);
  assert.deepEqual(h.unsubscribed, ['background']);
});

test('reopening while the idle check is pending cancels its release', async t => {
  const h = fixture(t), read = gate<unknown>();
  await h.resume('returning'); h.readWith(() => read.promise);
  await h.advance(ttl);
  const release = h.cache.retain('returning');
  await h.resume('returning');
  read.resolve({ thread: h.threads.get('returning') }); await h.advance();
  assert.deepEqual(h.unsubscribed, []);
  release(); await h.advance(ttl);
  assert.deepEqual(h.unsubscribed, ['returning']);
});

test('a late unsubscribe response preserves a newer resume on the same connection', async t => {
  const h = fixture(t), reply = gate<unknown>();
  await h.resume('returning');
  h.unsubscribeWith(async id => { h.unsubscribed.push(id); return reply.promise; });
  await h.advance(ttl);
  const release = h.cache.retain('returning'); await h.resume('returning');
  reply.resolve({ status: 'unsubscribed' }); await h.advance();
  release(); await h.advance(ttl);
  assert.deepEqual(h.unsubscribed, ['returning', 'returning']);
});

test('cleanup failures retry after fifteen seconds and preserve the subscription', async t => {
  const h = fixture(t); await h.resume('retry');
  h.unsubscribeWith(async () => { throw new Error('offline'); });
  await h.advance(ttl);
  assert.equal(h.errors.length, 1);
  await h.advance(14_999); assert.equal(h.errors.length, 1);
  h.unsubscribeWith(async id => { h.unsubscribed.push(id); return { status: 'unsubscribed' }; });
  await h.advance(1);
  assert.deepEqual(h.unsubscribed, ['retry']);
});

test('read-only metadata refreshes do not keep extending an idle subscription', async t => {
  const h = fixture(t); await h.resume('idle');
  await h.advance(ttl / 2);
  await h.cache.request('thread/read', { threadId: 'idle' }, async () => ({ thread: h.threads.get('idle') }));
  await h.advance(ttl / 2);
  assert.deepEqual(h.unsubscribed, ['idle']);
});

test('disconnect drops old ownership and ignores stale replies, preserving mounted interests on reconnect', async t => {
  const h = fixture(t), reply = gate<unknown>();
  const release = h.cache.retain('reconnected');
  const pending = h.cache.request('thread/resume', { threadId: 'old' }, () => reply.promise);
  h.cache.reset();
  reply.resolve({ thread: { id: 'old', path: '/fixture', status: { type: 'idle' } } }); await pending;
  await h.resume('reconnected'); await h.advance(ttl);
  assert.deepEqual(h.unsubscribed, []);
  release(); await h.advance(ttl);
  assert.deepEqual(h.unsubscribed, ['reconnected']);
});

test('each client owns its own subscription and has its own ten-thread budget', async t => {
  const first = fixture(t), second = new ThreadSubscriptions({
    read: async id => ({ thread: { id, status: { type: 'idle' } } }),
    unsubscribe: async () => { throw new Error('the visible client must remain subscribed'); },
  });
  t.after(() => second.dispose());
  const release = second.retain('shared');
  await second.request('thread/resume', { threadId: 'shared' }, async () => ({ thread: { id: 'shared', path: '/fixture', status: { type: 'idle' } } }));
  await first.resume('shared');
  for (let i = 0; i < 10; i++) await first.resume('other-' + i);
  await first.advance();
  assert.deepEqual(first.unsubscribed, ['shared']);
  release();
});
