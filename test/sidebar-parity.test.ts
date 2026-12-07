import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { CodexConnection } from '../lib/codex.ts';
import { BrowserSidebarSections } from '../src/native/browser-sidebar-sections.ts';
import { createBackendSidebarState } from '../src/native/backend-sidebar-state.ts';
import { sidebarActivity, startupSidebar, visibleSidebarThreads } from '../src/native/startup-sidebar.ts';
import { chatItemKey, projectExpandedKey, reorderSidebarItems, sidebarPreferences, sortSidebarThreads } from '../src/workspace/sidebar-preferences.ts';
import { loadSidebarSectionThreads } from '../src/workspace/sidebar-section-threads.ts';
import { createFakeCodex, fixtureThread } from './fake-codex.ts';
import type { ThreadSummary } from '../lib/codex-protocol.ts';

function storage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); }, values };
}

test('sidebar errors survive metadata projection and blocking waits stop working while async input keeps working', () => {
  const result = startupSidebar([
    { id: 'system', status: { type: 'systemError' } },
    { id: 'failure', status: { type: 'idle' }, turns: [{ status: 'failed', error: { message: 'The host disconnected.' } }] },
    { id: 'blocking', status: { type: 'active', activeFlags: ['waitingOnUserInput'] } },
    { id: 'approval', status: { type: 'active', activeFlags: ['waitingOnApproval'] } },
    { id: 'async', status: { type: 'active', activeFlags: [] } },
  ], {});
  const thread = (id: string) => result.threads.find(thread => thread.id === id)!;
  assert.match(thread('system').error!, /system error/);
  assert.equal(thread('failure').error, 'The host disconnected.');
  assert.equal(thread('blocking').active, undefined);
  assert.equal(thread('blocking').attention, 'input');
  assert.equal(thread('approval').active, undefined);
  assert.equal(thread('async').active, true);
  assert.equal(visibleSidebarThreads(result.threads, 0).rows.length, 5);
  assert.equal(sidebarActivity([thread('system'), thread('failure'), thread('blocking'), thread('approval'), thread('async')]), '1 working · 4 need attention');
});

test('sidebar preferences use native keys and manual reordering preserves unloaded identities', () => {
  const atoms = { 'sidebar-organize-mode-v1': 'connection', 'thread-sort-key': 'created_at',
    'sidebar-project-list-expanded-v1': false, 'sidebar-collapsed-sections-v1': { threads: true },
    'sidebar-keep-projects-in-recent-v1': false, [projectExpandedKey('project')]: false };
  const preferences = sidebarPreferences(atoms);
  assert.equal(preferences.organize, 'connection');
  assert.equal(preferences.sort, 'created_at');
  assert.equal(preferences.projectsExpanded, false);
  assert.equal(preferences.collapsed.threads, true);
  assert.equal(preferences.keepProjectsInRecents, false);
  const threads = [
    { id: 'a', title: 'A', projectId: null, createdAt: 1, recencyAt: 3 },
    { id: 'b', title: 'B', projectId: null, createdAt: 3, recencyAt: 2 },
    { id: 'c', title: 'C', projectId: null, createdAt: 2, recencyAt: 1 },
  ];
  assert.deepEqual(sortSidebarThreads(threads, 'created_at').map(thread => thread.id), ['b', 'c', 'a']);
  assert.deepEqual(sortSidebarThreads(threads, 'updated_at').map(thread => thread.id), ['a', 'b', 'c']);
  assert.deepEqual(sortSidebarThreads(threads, 'manual', [chatItemKey('c'), chatItemKey('a')]).map(thread => thread.id), ['c', 'a', 'b']);
  const hosted = [{ ...threads[0]!, hostId: 'local' }, { ...threads[0]!, hostId: 'remote:fixture' }];
  assert.deepEqual(sortSidebarThreads(hosted, 'manual', [chatItemKey(hosted[1]!.id, hosted[1]!.hostId), chatItemKey(hosted[0]!.id)]), [hosted[1], hosted[0]]);
  assert.deepEqual(reorderSidebarItems(['a', 'unloaded', 'b', 'c'], ['a', 'b', 'c'], 'c', 'a'), ['c', 'unloaded', 'a', 'b']);
});

test('section commands preserve backend members, mixed projects and collapsed choices across browser reloads', async t => {
  const root = await mkdtemp('/tmp/yard-sidebar-parity-');
  const fake = await createFakeCodex(root), connection = new CodexConnection(fake.socketPath);
  await connection.connect();
  t.after(async () => { connection.close(); await fake.close(); await rm(root, { recursive: true, force: true }); });
  for (const id of ['one', 'two', 'unloaded']) fake.threads.set(id, fixtureThread(id, root));
  const backend = createBackendSidebarState({ globals: {}, persist: async () => {}, publish() {},
    request: (_host, method, params, mutating) => connection.request(method, params, { mutating }) });
  const local = storage();
  let fail = false;
  const request = async (params: Record<string, unknown>) => {
    if (params.operation === 'snapshot') return backend.sectionSnapshot(String(params.hostId));
    if (fail) throw new Error('Section service unavailable');
    return backend.setSections(String(params.hostId), params.sections as Parameters<typeof backend.setSections>[1], {
      mode: params.operation as 'replace' | 'merge', deleteSectionIds: params.deleteSectionIds as string[] | undefined });
  };
  const page = new BrowserSidebarSections(local, request, () => ['local']);
  let sections = await page.create('First');
  const first = sections.find(section => section.name === 'First')!;
  sections = await page.moveThread('one', 'local', { id: first.id });
  await page.moveThread('unloaded', 'local', { id: first.id });
  await page.moveProject('project', { id: first.id });
  sections = await page.moveThread('two', 'local', { id: first.id }, 'one');
  assert.deepEqual(sections.find(section => section.id === first.id)?.threads?.map(thread => thread.id), ['two', 'one', 'unloaded']);
  assert.deepEqual(sections.find(section => section.id === first.id)?.items, [
    { type: 'thread', id: 'two', hostId: 'local' }, { type: 'thread', id: 'one', hostId: 'local' },
    { type: 'project', id: 'project' }, { type: 'thread', id: 'unloaded', hostId: 'local' },
  ]);
  await page.collapse(first.id, true);
  sections = await page.rename(first.id, 'Renamed');
  assert.equal(sections.find(section => section.id === first.id)?.name, 'Renamed');
  assert.deepEqual(sections.find(section => section.id === first.id)?.projectIds, ['project']);
  const reloaded = new BrowserSidebarSections(local, request, () => ['local']);
  sections = (await reloaded.load(), reloaded.projectSections());
  assert.equal(sections.find(section => section.id === first.id)?.collapsed, true);
  assert.deepEqual(sections.find(section => section.id === first.id)?.threads, ['two', 'one', 'unloaded'].map(id => ({ id, hostId: 'local' })));
  assert.equal(local.getItem('yard-sidebar-section-preferences-v1')!.includes('codex:thread:'), false, 'native thread membership is never copied to browser storage');
  fail = true;
  await assert.rejects(reloaded.remove(first.id), /unavailable/);
  assert.equal(reloaded.projectSections().some(section => section.id === first.id), true);
  fail = false;
  await reloaded.moveThread('one', 'local', null);
  assert.equal(fake.threads.get('one')?.section, null);
  sections = await reloaded.remove(first.id);
  assert.equal(sections.some(section => section.id === first.id), false);
  assert.equal(fake.threads.size, 3, 'removing a section preserves all chats');
  assert.equal(fake.archived.size, 0);
  assert.equal(fake.calls('thread/delete').length, 0);
  assert.deepEqual((await new BrowserSidebarSections(local, request, () => ['local']).load())['yard-app-server']?.sections, []);
});

test('off-page section metadata uses filtered list pages, excludes ephemeral rows and never reads transcripts', async () => {
  const calls: Record<string, unknown>[] = [];
  const summary = (id: string, overrides: Partial<ThreadSummary> = {}): ThreadSummary => ({ id, name: id, cwd: '/tmp', turns: [], status: { type: 'idle' }, ...overrides });
  const threads = await loadSidebarSectionThreads([{ hostId: 'remote', id: 'section', memberIds: ['one', 'old', 'hidden'] }], async (_host, params) => {
    calls.push(params);
    return params.cursor ? { data: [summary('old', { name: 'Old section chat', projectId: 'project' }),
      summary('hidden', { ephemeral: true })], nextCursor: null }
      : { data: [summary('one', { name: 'First section chat' }), summary('other')], nextCursor: 'next',
        readStates: { one: { revision: 'r1', firstUnread: { type: 'threadStart' } } } };
  });
  assert.deepEqual([...threads.keys()], ['remote:one', 'remote:old']);
  assert.equal(threads.get('remote:one')?.unread, true);
  assert.equal(threads.get('remote:old')?.projectId, 'project');
  assert.equal(calls.length, 2);
  assert.ok(calls.every(params => params.sectionId === 'section' && params.archived === false && params.useStateDbOnly === true));
  assert.equal(calls[1]?.cursor, 'next');
});
