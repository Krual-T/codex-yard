import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createCodeup } from '../src/native/codeup.ts';

test('Codeup validates and privately persists a read-only PAT, filters changes and recovers from revocation', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yard-codeup-test-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const stored = join(dataDir, 'codeup-connection.json');
  let calls = 0, now = 0, holdList = false;
  let resultStatus = 200;
  let authorSearchStatus = 200;
  let organizationStatus = 200;
  let changeStatus = 200, compareStatus = 200, withTarget = true, bigComparison = false;
  const baseCommit = 'a'.repeat(40), headCommit = 'b'.repeat(40);
  const oldBlob = 'c'.repeat(40), newBlob = 'd'.repeat(40);
  const patch = '--- a/old.ts\n+++ b/new.ts\n@@ -1 +1 @@\n-old\n+new\n';
  const provider: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const token = new Headers(init?.headers).get('x-yunxiao-token');
    calls++;
    assert.equal(url.origin, 'https://openapi-rdc.aliyuncs.com');
    assert.equal(init?.redirect, 'error');
    if (token !== 'pt-fixture') return Response.json({ error: token }, { status: 401 });
    if (url.pathname === '/oapi/v1/platform/user') return Response.json({ id: 'codeup-test-user', name: 'Test Account', email: 'private@example.com' });
    if (url.pathname === '/oapi/v1/platform/organizations') {
      if (organizationStatus !== 200) return new Response(null, { status: organizationStatus });
      return url.searchParams.get('page') === '1'
        ? Response.json([{ id: 'other-organization', name: 'Other Organization' }], { headers: { 'x-next-page': '2' } })
        : Response.json([{ id: 'test-organization', name: 'Research Studio', description: 'Private metadata' }]);
    }
    if (url.pathname === '/oapi/v1/platform/organizations/test-organization/members:search') {
      assert.equal(init?.method, 'POST');
      assert.deepEqual(JSON.parse(String(init?.body)), { query: 'colleague', perPage: 20, statuses: ['UNDELETED'] });
      if (authorSearchStatus !== 200) return new Response(null, { status: authorSearchStatus });
      return Response.json([{ id: 'member-id', userId: 'someone-else', name: 'Reviewer colleague', email: 'private@example.com' }]);
    }
    const detail = '/oapi/v1/codeup/organizations/test-organization/repositories/3/changeRequests/37';
    assert.equal(init?.method ?? 'GET', url.pathname === detail + '/comments/list' ? 'POST' : 'GET');
    if (url.pathname.endsWith('/3/compares')) {
      assert.deepEqual(Object.fromEntries(url.searchParams), { from: baseCommit, to: headCommit, straight: 'false' });
      if (compareStatus !== 200) return new Response(null, { status: compareStatus });
      if (bigComparison) return new Response('z'.repeat(4 * 1024 * 1024 + 1));
      return Response.json({ commits: [
        { id: headCommit, title: 'Fix shortcuts', authorName: 'Anna', authoredDate: '2026-12-04T08:01:00Z',
          webUrl: 'https://codeup.aliyun.com/test-organization/yard/commit/' + headCommit, authorEmail: 'private@example.com' },
      ], diffs: [
        { oldPath: 'old.ts', newPath: 'new.ts', oldId: oldBlob, newId: newBlob, diff: patch },
        { oldPath: 'src/conflict.ts', newPath: 'src/conflict.ts', oldId: oldBlob, newId: 'e'.repeat(40), diff: patch },
        { oldPath: 'image.png', newPath: '/dev/null', isBinary: true, diff: patch },
      ] });
    }
    if (url.pathname.startsWith(detail)) {
      if (changeStatus !== 200) return new Response(null, { status: changeStatus });
      if (url.pathname === detail) return Response.json({ title: 'Improve keyboard shortcuts', description: 'Explain what changed.',
        status: 'UNDER_REVIEW', conflictCheckStatus: 'NO_CONFLICT', allRequirementsPass: false, totalCommentCount: 3, unResolvedCommentCount: 1,
        reviewers: [{ name: 'Anna', reviewOpinionStatus: 'PASS', email: 'private@example.com' }, { name: 'Sean', hasReviewed: false }] });
      if (url.pathname === detail + '/comments/list') {
        assert.deepEqual(JSON.parse(String(init?.body)), { state: 'OPENED' });
        return Response.json([
          { comment_biz_id: '1', state: 'OPENED', content: 'Nice change.', author: { name: 'Anna', email: 'private@example.com' },
            comment_time: '2026-12-04T09:01:00Z', filePath: 'new.ts', line_number: 4, child_comments_list: [
              { comment_biz_id: '2', state: 'OPENED', content: 'Thanks!', author: { name: 'Sean' }, comment_time: '2026-12-04T09:05:00Z' },
            ] },
          { comment_biz_id: '3', state: 'DRAFT', content: 'Unpublished.' },
          { comment_biz_id: '4', state: 'OPENED', content: 'Deleted.', is_deleted: true },
        ]);
      }
      if (url.pathname === detail + '/diffs/patches') return Response.json([
        { relatedMergeItemType: 'MERGE_SOURCE', versionNo: 3, patchSetBizId: 'source-3', commitId: headCommit },
        { relatedMergeItemType: 'MERGE_SOURCE', versionNo: 2, patchSetBizId: 'source-2', commitId: '0'.repeat(40) },
        ...(withTarget ? [{ relatedMergeItemType: 'MERGE_TARGET', versionNo: 1, patchSetBizId: 'target-1', commitId: baseCommit }] : []),
      ]);
      if (url.pathname === detail + '/ciCheckList') {
        assert.deepEqual(Object.fromEntries(url.searchParams), { patchSetBizId: 'source-3' });
        return Response.json({ status: 'PASS', item_count: 2, check_list: [
          { task_name: 'Unit tests', state: 'PASS', required: true, build_url: 'https://flow.aliyun.com/build/42' },
        ], commit_statuses: [{ context: 'lint', state: 'success', target_url: 'javascript:alert(1)' }] });
      }
      assert.equal(url.pathname, detail + '/diffs/changeTree');
      assert.deepEqual(Object.fromEntries(url.searchParams), { fromPatchSetId: 'target-1', toPatchSetId: 'source-3' });
      return Response.json({ count: 3, totalAddLines: 2, totalDelLines: 2, changedTreeItems: [
        { oldPath: 'old.ts', newPath: 'new.ts', oldObjectId: oldBlob, newObjectId: newBlob, renamedFile: 'true', addLines: 1, delLines: 1 },
        { oldPath: 'image.png', newPath: '/dev/null', deletedFile: 'true', isBinary: true },
        { oldPath: 'src/conflict.ts', newPath: 'src/conflict.ts', oldObjectId: oldBlob, newObjectId: newBlob, addLines: 1, delLines: 1 },
      ] });
    }
    assert.equal(url.pathname, '/oapi/v1/codeup/organizations/test-organization/changeRequests');
    if (holdList) await delay(80);
    if (resultStatus !== 200) return new Response('temporary provider response', { status: resultStatus });
    assert.equal(url.searchParams.get('perPage'), '20');
    assert.equal(url.searchParams.get('orderBy'), 'updated_at');
    assert.equal(url.searchParams.get('sort'), 'desc');
    const base = { localId: 37, projectId: 3, title: 'Improve keyboard shortcuts', author: { name: 'Reviewer colleague', userId: 'someone-else' },
      sourceBranch: 'work/shortcuts', targetBranch: 'main', updatedAt: '2026-12-04T08:00:00Z',
      detailUrl: 'https://codeup.aliyun.com/test-organization/yard/change/37', state: 'UNDER_REVIEW',
      reviewers: [{ userId: 'codeup-test-user', hasReviewed: false, hasCommented: true }] };
    if (url.searchParams.get('authorIds')) {
      if (url.searchParams.get('authorIds') === 'someone-else') {
        assert.equal(url.searchParams.get('state'), 'merged');
        return Response.json([{ ...base, localId: 52, state: 'MERGED' }]);
      }
      assert.equal(url.searchParams.get('state'), 'opened');
      assert.equal(url.searchParams.get('authorIds'), 'codeup-test-user');
      assert.equal(url.searchParams.has('reviewerIds'), false);
      return Response.json([{ ...base, localId: 38, author: { userId: 'codeup-test-user', name: 'Test Account' },
        detailUrl: 'javascript:alert(1)', webUrl: 'https://codeup.aliyun.com.other.example/change/38', workInProgress: true }, base]);
    }
    if (!url.searchParams.has('reviewerIds')) {
      assert.deepEqual([...url.searchParams.keys()].sort(), [
        'orderBy', 'page', 'perPage', 'sort', ...(url.searchParams.has('state') ? ['state'] : []),
      ]);
      const merged = { ...base, projectId: 4, title: 'A colleague merged a fix', state: 'MERGED', reviewers: [] };
      const closed = { ...base, projectId: 5, title: 'A colleague closed a draft', state: 'CLOSED', workInProgress: true, reviewers: [] };
      const state = url.searchParams.get('state');
      if (!state) return url.searchParams.get('page') === '1'
        ? Response.json([base, merged, closed], { headers: { 'x-total-pages': '2' } })
        : Response.json([{ ...closed, localId: 39 }]);
      assert.ok(['opened', 'merged', 'closed'].includes(state));
      return Response.json([state === 'merged' ? merged : state === 'closed' ? closed : base]);
    }
    assert.equal(url.searchParams.get('state'), 'opened');
    assert.equal(url.searchParams.get('reviewerIds'), 'codeup-test-user');
    const items = [
      { ...base, localId: 1, reviewers: [{ userId: 'codeup-test-user', reviewOpinionStatus: 'NOT_PASS' }] },
      { ...base, localId: 2, reviewers: [{ userId: 'codeup-test-user', hasReviewed: true }] },
      { ...base, localId: 3, reviewers: [{ userId: 'someone-else' }] },
      { ...base, localId: 4, workInProgress: true },
    ];
    return url.searchParams.get('page') === '1' ? Response.json(items, { headers: { 'x-next-page': '2' } }) : Response.json([base]);
  };
  let handle = await createCodeup({ dataDir, fetch: provider, now: () => now });
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    void handle(request, response, url, url.pathname);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const api = 'http://127.0.0.1:' + address.port + '/api/codeup/';
  const request = (path: string, init?: RequestInit) => fetch(api + path, init);
  const bind = (organizationId: string, token: string) => request('connection', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ organizationId, token }) });
  const disconnected = { state: 'disconnected' };
  const account = { organizationId: 'test-organization', name: 'Test Account' };
  const connected = { state: 'connected', account };

  assert.deepEqual(await (await request('status')).json(), disconnected);
  assert.equal((await request('changes')).status, 409);
  assert.equal((await request('change?id=3:37')).status, 409);
  assert.equal((await bind('../other-path', 'pt-fixture')).status, 400);
  assert.equal((await bind('test-organization', 'z'.repeat(8192))).status, 400);
  assert.equal(calls, 0);
  assert.equal((await bind('test-organization', 'invalid-fixture')).status, 403);
  await assert.rejects(stat(stored), { code: 'ENOENT' });
  assert.deepEqual(await (await bind('test-organization', 'pt-fixture')).json(), connected);
  assert.equal((await stat(stored)).mode & 0o777, 0o600);

  handle = await createCodeup({ dataDir, fetch: provider, now: () => now });
  assert.deepEqual(await (await request('status')).json(), connected);
  const beforeOrganization = calls;
  assert.deepEqual(await (await request('organization')).json(), { name: 'Research Studio' });
  assert.deepEqual(await (await request('organization')).json(), { name: 'Research Studio' });
  assert.equal(calls, beforeOrganization + 2);
  const all = await (await request('changes')).json();
  assert.equal(all.nextPage, 2);
  assert.deepEqual(all.items.map(({ id, state, draft }: { id: string; state: string; draft: boolean }) => [id, state, draft]),
    [['3:37', 'UNDER_REVIEW', false], ['4:37', 'MERGED', false], ['5:37', 'CLOSED', false]]);
  const beforeCache = calls;
  now += 19_999;
  const hit = await request('changes?view=all&page=1');
  assert.equal(hit.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await hit.json(), all);
  assert.equal(calls, beforeCache);
  now++;
  assert.deepEqual(await (await request('changes')).json(), all);
  assert.equal(calls, beforeCache + 1);
  holdList = true;
  const [fresh, joined] = await Promise.all([request('changes?fresh=1'), request('changes?view=all&page=1&fresh=1')]);
  holdList = false;
  assert.deepEqual(await fresh.json(), all);
  assert.deepEqual(await joined.json(), all);
  assert.equal(calls, beforeCache + 2);
  assert.equal((await (await request('changes?view=all&page=2')).json()).items[0].id, '5:39');
  for (const [filter, state] of [['opened', 'UNDER_REVIEW'], ['merged', 'MERGED'], ['closed', 'CLOSED']]) {
    const result = await (await request('changes?view=all&state=' + filter)).json();
    assert.deepEqual(result.items.map((item: { state: string }) => item.state), [state]);
  }
  const authored = await (await request('changes?state=merged&author=someone-else')).json();
  assert.deepEqual(authored.items.map(({ id, authorId }: { id: string; authorId: string }) => [id, authorId]), [['3:52', 'someone-else']]);
  assert.equal((await (await request('changes?state=merged')).json()).items[0].id, '4:37');
  assert.equal((await request('changes?author=someone-else,codeup-test-user')).status, 400);
  assert.equal((await request('changes?view=opened&author=someone-else')).status, 400);
  assert.deepEqual(await (await request('authors?q=colleague')).json(), [{ id: 'someone-else', name: 'Reviewer colleague' }]);
  authorSearchStatus = 403;
  assert.deepEqual(await (await request('authors?q=colleague')).json(), { error: 'author-search-denied' });
  assert.deepEqual(await (await request('status')).json(), connected);
  assert.deepEqual(await (await request('changes?view=review')).json(), { items: [], nextPage: 2 });
  assert.deepEqual(await (await request('changes?view=review&page=2')).json(), { items: [{
    id: '3:37', title: 'Improve keyboard shortcuts', repository: 'yard',
    source: 'work/shortcuts', target: 'main', author: 'Reviewer colleague', authorId: 'someone-else', updatedAt: '2026-12-04T08:00:00Z', draft: false,
    url: 'https://codeup.aliyun.com/test-organization/yard/change/37', state: 'UNDER_REVIEW',
  }] });
  const opened = await (await request('changes?view=opened')).json();
  assert.equal(opened.items.length, 1);
  assert.equal(opened.items[0].draft, true);
  assert.equal(opened.items[0].url, undefined);
  assert.equal(opened.items[0].repository, 'Repository #3');
  assert.equal((await request('changes?view=review&page=-1')).status, 400);
  assert.equal((await request('changes?view=unknown')).status, 400);
  const beforeInvalid = calls;
  assert.equal((await request('changes?view=all&state=other')).status, 400);
  assert.equal((await request('changes?view=review&state=merged')).status, 400);
  assert.equal((await request('change?id=3:../37')).status, 400);
  assert.equal((await request('change/files?id=9007199254740992:37')).status, 400);
  assert.equal((await request('change?id=3:37', { method: 'POST' })).status, 404);
  assert.equal(calls, beforeInvalid);
  const detail = await request('change?id=3:37');
  assert.equal(detail.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await detail.json(), { description: 'Explain what changed.', status: 'UNDER_REVIEW',
    conflictStatus: 'NO_CONFLICT', requirementsPass: false, reviewers: [{ name: 'Anna', status: 'approved' }, { name: 'Sean', status: 'pending' }],
    totalComments: 3, unresolvedComments: 1, comments: [
      { id: '1', author: 'Anna', date: '2026-12-04T09:01:00Z', content: 'Nice change.', location: 'new.ts:4' },
      { id: '2', author: 'Sean', date: '2026-12-04T09:05:00Z', content: 'Thanks!' },
    ] });
  const compared = await (await request('change/files?id=3:37')).json();
  assert.deepEqual(compared, { comparison: { total: 3, additions: 2, deletions: 2, files: [
    { path: 'new.ts', previousPath: 'old.ts', kind: 'renamed', binary: false, additions: 1, deletions: 1, patch },
    { path: 'image.png', kind: 'deleted', binary: true },
    { path: 'src/conflict.ts', kind: 'modified', binary: false, additions: 1, deletions: 1 },
  ] }, commits: [{ id: headCommit, title: 'Fix shortcuts', author: 'Anna', date: '2026-12-04T08:01:00Z',
    url: 'https://codeup.aliyun.com/test-organization/yard/commit/' + headCommit }], commitCount: 1 });
  assert.deepEqual(await (await request('change/checks?id=3:37')).json(), { total: 2, status: 'PASS', items: [
    { name: 'Unit tests', status: 'PASS', required: true, url: 'https://flow.aliyun.com/build/42' },
    { name: 'lint', status: 'success', required: false },
  ] });
  compareStatus = 403;
  const denied = await (await request('change/files?id=3:37')).json();
  assert.equal(denied.compareError, 'permission');
  assert.equal(denied.comparison.files.length, 3);
  assert.equal(denied.comparison.files[0].patch, undefined);
  assert.deepEqual(await (await request('status')).json(), connected);
  compareStatus = 200;
  bigComparison = true;
  assert.equal((await (await request('change/files?id=3:37')).json()).compareError, 'unavailable');
  bigComparison = false;
  withTarget = false;
  assert.deepEqual(await (await request('change/files?id=3:37')).json(), { comparison: null });
  changeStatus = 403;
  assert.deepEqual(await (await request('change?id=3:37')).json(), { error: 'change-unavailable' });
  assert.deepEqual(await (await request('status')).json(), connected);
  changeStatus = 404;
  assert.equal((await request('change/files?id=3:37')).status, 404);
  assert.deepEqual(await (await request('status')).json(), connected);

  resultStatus = 503;
  assert.equal((await request('changes?fresh=1')).status, 502);
  assert.deepEqual(await (await request('status')).json(), connected);
  resultStatus = 403;
  assert.deepEqual(await (await request('changes?fresh=1')).json(), { error: 'reconnect' });
  assert.equal((await request('changes?view=review')).status, 403);
  assert.deepEqual(await (await request('status')).json(), { state: 'reconnect', account });
  assert.equal(JSON.parse(await readFile(stored, 'utf8')).token, null);
  resultStatus = 200;
  assert.deepEqual(await (await bind('test-organization', 'pt-fixture')).json(), connected);
  organizationStatus = 403;
  assert.deepEqual(await (await request('organization')).json(), { name: null });
  assert.deepEqual(await (await request('status')).json(), connected);
  assert.equal((await request('changes')).status, 200);
  assert.equal(JSON.parse(await readFile(stored, 'utf8')).token, 'pt-fixture');
  assert.deepEqual(await (await request('connection', { method: 'DELETE' })).json(), disconnected);
  await assert.rejects(stat(stored), { code: 'ENOENT' });
});
