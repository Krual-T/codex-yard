import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composerAppChoices, composerFileChoices, composerResourceChoices, composerThreadChoices } from '../src/workspace/composer-catalog.ts';
import { messageLinkTarget } from '../src/workspace/message-link-target.ts';

test('reference discovery reads all app/resource pages on the selected thread and keeps URI encoding intact', async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const rpc = async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    if (method === 'app/list') return params.cursor ? { data: [{ id: 'second', name: 'Second app' }], nextCursor: null }
      : { data: [{ id: 'disabled', name: 'Disabled', isEnabled: false }, { id: 'private', name: 'Private', isAccessible: false }], nextCursor: 'apps-next' };
    return params.cursor ? { data: [{ name: '中文 server', resources: [{ name: 'Doc', title: '文档', uri: 'file:///中文%20doc.md?x=1' }] }], nextCursor: null }
      : { data: [], nextCursor: 'resources-next' };
  };
  const [apps, resources] = await Promise.all([composerAppChoices(rpc, 'thread'), composerResourceChoices(rpc, 'thread')]);
  assert.deepEqual(apps.map(row => row.reference.path), ['app://second']);
  assert.deepEqual(messageLinkTarget(resources[0]!.reference.path), { kind: 'mcp-resource', server: '中文 server', uri: 'file:///中文%20doc.md?x=1' });
  assert.equal(resources[0]!.reference.label, '文档');
  assert.equal(calls.length, 4);
  assert.ok(calls.every(call => call.params.threadId === 'thread'));
});

test('a repeated cursor or failed resource page is surfaced for retry instead of silently truncating', async () => {
  await assert.rejects(composerAppChoices(async () => ({ data: [], nextCursor: 'again' })), /repeated.*cursor/);
  await assert.rejects(composerResourceChoices(async (_method, params) => {
    if (params.cursor) throw new Error('resource disconnected');
    return { data: [], nextCursor: 'next' };
  }), /resource disconnected/);
});

test('file matches preserve host roots and directories while searching chat titles does not fetch transcripts', async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const rpc = async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    return method === 'fuzzyFileSearch' ? { files: [{ root: '/remote/project', path: 'src/main.ts', match_type: 'file' },
      { root: '/remote/project', path: 'src', match_type: 'directory' }] } : { data: [
      { id: 'current', name: 'Current' }, { id: 'temporary', ephemeral: true }, { id: 'other', name: 'Other chat', cwd: '/remote/project' },
    ] };
  };
  const files = await composerFileChoices(rpc, '/remote/project', 'smts', 'cancel', 'server');
  assert.deepEqual(files.map(row => row.reference), [
    { kind: 'file', label: 'src/main.ts', path: '/remote/project/src/main.ts', hostId: 'server' },
    { kind: 'directory', label: 'src', path: '/remote/project/src/', hostId: 'server' },
  ]);
  const chats = await composerThreadChoices(rpc, 'server', 'other', 'current');
  assert.deepEqual(chats.map(row => row.reference.path), ['thread://other?hostId=server']);
  assert.deepEqual(calls.map(call => call.method), ['fuzzyFileSearch', 'thread/list']);
  assert.deepEqual(calls[0]!.params, { roots: ['/remote/project'], query: 'smts', cancellationToken: 'cancel' });
  assert.equal(calls[1]!.params.searchTerm, 'other');
  assert.equal(calls[1]!.params.includeAttachedThreads, true);
  await composerThreadChoices(rpc, 'server', '', 'current');
  assert.equal(Object.hasOwn(calls[2]!.params, 'includeAttachedThreads'), false);
});
