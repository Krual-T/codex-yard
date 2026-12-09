import assert from 'node:assert/strict';
import test from 'node:test';
import type { ThreadItemSummary, TurnSummary } from '../lib/codex-protocol.ts';
import { ConversationAssets } from '../src/workspace/conversation-assets.ts';
import { linkedWorkspaceOutputs } from '../src/workspace/output-files.ts';
import { composerInput } from '../src/workspace/composer-input.ts';

const turn = (id: string, items: ThreadItemSummary[] = [], itemsView = 'summary'): TurnSummary => ({ id, status: 'completed', items, itemsView });
const answer = (name: string): ThreadItemSummary => ({ id: 'answer-' + name, type: 'agentMessage', text: `[${name}](./${name})` });
const outputs = async (turns: readonly TurnSummary[], cwd: string) => linkedWorkspaceOutputs(turns, cwd);

test('Summary completes old files and tool sources independently of the recent transcript window', async () => {
  const assets = new ConversationAssets('/project');
  const calls: Array<string | null> = [];
  const recent = turn('recent', [answer('recent.txt')]);
  const oldest = turn('oldest', [answer('report.docx'), { id: 'user', type: 'userMessage', content: composerInput('Read', [
    { path: '/uploads/reference.pdf', name: 'reference.pdf', image: false },
  ]) }]);
  assets.observe([recent]);
  const reader = {
    list: async (cursor: string | null) => {
      calls.push(cursor);
      return cursor ? { data: [oldest], nextCursor: null } : { data: [recent], nextCursor: 'older' };
    },
    activity: async (id: string) => id === 'oldest' ? [...oldest.items,
      { id: 'search', type: 'webSearch', action: { type: 'search', query: 'reference' } },
      { id: 'tool', type: 'mcpToolCall', server: 'fixture', tool: 'inspect' }] : recent.items,
    outputs, exists: async () => true,
  };
  await assets.load(reader);
  assert.deepEqual(calls, [null, 'older']);
  assert.deepEqual(new Set(assets.read().files.map(file => file.name)), new Set(['recent.txt', 'report.docx']));
  assert.equal(assets.read().sources.files[0]?.name, 'reference.pdf');
  assert.equal(assets.read().sources.integrations[0]?.name, 'Fixture');
  assert.equal(assets.read().sources.web.searchCount, 1);
  assert.equal(assets.read().complete, true);
  assets.observe([recent]);
  await assets.load(reader);
  assert.equal(assets.read().files.length, 2, 'changing transcript windows preserves the conversation collection');
  assert.equal(calls.length, 2, 'reopening an already completed Summary reuses its projection');
  const reloaded = new ConversationAssets('/project');
  reloaded.observe([recent]);
  await reloaded.load(reader);
  assert.equal(reloaded.read().files.length, 2, 'a fresh page rediscovers old outputs from the daemon');
});

test('A temporary file or history failure preserves successful entries, exposes the error and retries', async () => {
  const assets = new ConversationAssets('/project');
  const saved = turn('saved', [answer('report.pdf')]);
  let fails = false;
  const reader = { list: async () => ({ data: [saved], nextCursor: null }), activity: async () => saved.items, outputs,
    exists: async () => { if (fails) throw new Error('SSH temporarily unreachable'); return true; } };
  assets.observe([saved]);
  await assets.load(reader);
  fails = true;
  await assets.load(reader, true);
  assert.equal(assets.read().files[0]?.name, 'report.pdf');
  assert.match(assets.read().error ?? '', /could not be checked/);
  assert.equal(assets.read().loading, false);
  fails = false;
  await assets.load(reader, true);
  assert.equal(assets.read().error, undefined);
  await assets.load({ ...reader, list: async () => { throw new Error('history unavailable'); } }, true);
  assert.equal(assets.read().files[0]?.name, 'report.pdf');
  assert.equal(assets.read().error, 'history unavailable');
});

test('Summary progress is initial-only across streamed updates, refresh and retry, and resets on revert', async () => {
  const assets = new ConversationAssets('/project');
  const saved = turn('saved', [answer('report.pdf')]);
  const reader = { list: async () => ({ data: [saved], nextCursor: null }), activity: async () => saved.items, outputs,
    exists: async () => true };
  assert.equal(assets.read().initialLoading, true);
  await assets.load(reader);
  assets.observe([{ ...turn('stream', [answer('partial.pdf')]), status: 'inProgress' }]);
  const update = assets.load(reader);
  assert.equal(assets.read().loading, true);
  assert.equal(assets.read().initialLoading, false);
  await update;
  const refresh = assets.load({ ...reader, list: async () => { throw new Error('offline'); } }, true);
  assert.equal(assets.read().initialLoading, false);
  assert.equal(assets.read().files.some(file => file.name === 'report.pdf'), true);
  await refresh;
  assert.equal(assets.read().error, 'offline');
  await assets.load(reader, true);
  assert.equal(assets.read().initialLoading, false);
  assert.equal(assets.read().error, undefined);
  assets.invalidate();
  assert.equal(assets.read().initialLoading, true);
});

test('Only a real revert or authoritative removed turn drops its discovered outputs', async () => {
  const assets = new ConversationAssets('/project');
  const old = turn('old', [answer('removed.pdf')]), kept = turn('kept', [answer('kept.pdf')]);
  let history = [kept, old];
  const reader = { list: async () => ({ data: history, nextCursor: null }),
    activity: async (id: string) => (id === 'old' ? old : kept).items, outputs, exists: async () => true };
  await assets.load(reader);
  history = [kept];
  await assets.load(reader, true);
  assert.deepEqual(assets.read().files.map(file => file.name), ['kept.pdf']);
  assets.invalidate();
  assert.equal(assets.read().files.length, 0);
  assert.equal(assets.read().sources.files.length, 0);
  await assets.load(reader);
  assert.equal(assets.read().files.length, 1);
});

test('History scans join concurrent consumers and ignore pre-revert replies', async () => {
  const assets = new ConversationAssets('/project');
  let resolve!: (value: { data: TurnSummary[]; nextCursor: null }) => void;
  let requests = 0;
  const reader = { list: () => { requests++; return new Promise<{ data: TurnSummary[]; nextCursor: null }>(done => { resolve = done; }); },
    activity: async () => [], outputs, exists: async () => true };
  const first = assets.load(reader), second = assets.load(reader);
  assert.equal(first, second);
  await new Promise(done => setImmediate(done));
  assert.equal(requests, 1);
  assets.invalidate();
  resolve({ data: [turn('stale', [answer('stale.pdf')])], nextCursor: null });
  await first;
  assert.deepEqual(assets.read().files, []);
  assert.equal(assets.read().totalTurns, 0);
});

test('Output discovery keeps all links beyond the old 16-file and 256 KiB ceilings, plus generated images', () => {
  const links = Array.from({ length: 70 }, (_, index) => `[file ${index}](./file-${index}.pdf)`).join('\n');
  const files = linkedWorkspaceOutputs([turn('many', [{ id: 'answer', type: 'agentMessage', text: 'x'.repeat(270_000) + '\n\n' + links },
    { id: 'image', type: 'imageGeneration', src: '/generated/figure.png' },
    { id: 'inline', type: 'imageGeneration', src: 'data:image/png;base64,aGVsbG8=' }])], '/project');
  assert.equal(files.length, 72);
  assert.equal(files.some(file => file.path === '/generated/figure.png'), true);
  assert.equal(files.some(file => file.url === 'data:image/png;base64,aGVsbG8='), true);
  assert.equal(linkedWorkspaceOutputs([turn('generated', [{ id: 'image', type: 'imageGeneration', src: '/generated/figure.png' }])], '').length, 1,
    'an explicit generated image does not require a workspace root');
});

test('A turn finishing during an older history read stays in the conversation collection', async () => {
  const assets = new ConversationAssets('/project');
  const active: TurnSummary = { ...turn('new'), status: 'inProgress' };
  const older = turn('old', [answer('old.pdf')]);
  assets.observe([active]);
  let release!: () => void;
  const listed = new Promise<void>(resolve => { release = resolve; });
  let began!: () => void;
  const started = new Promise<void>(resolve => { began = resolve; });
  const reader = { list: async () => { began(); await listed; return { data: [older], nextCursor: null }; },
    activity: async (id: string) => id === 'new' ? [answer('new.pdf')] : older.items, outputs, exists: async () => true };
  const pending = assets.load(reader);
  await started;
  assets.observe([turn('new', [answer('new.pdf')], 'full')]);
  release(); await pending;
  assert.deepEqual(new Set(assets.read().files.map(file => file.name)), new Set(['old.pdf', 'new.pdf']));
  assert.equal(assets.read().complete, true);
});
