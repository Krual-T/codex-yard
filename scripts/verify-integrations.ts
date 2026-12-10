import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Locator } from 'playwright-core';
import type { FeishuAuthorization } from '../lib/feishu.ts';
import { createNativeWorkbench } from '../src/native/server.ts';
import { webRendererPrefix } from '../src/native/visualizations.ts';
import { createFakeCodex } from '../test/fake-codex.ts';
import { createCliResponsesFixture } from './cli-responses-fixture.ts';

const root = await mkdtemp(join(tmpdir(), 'yard-integrations-ui-'));
const dataDir = join(root, 'data'), codexHome = join(root, 'codex');
await mkdir(codexHome);
async function standaloneCli() {
  const provider = await createCliResponsesFixture(() => ({ text: 'Integration fixture response' }));
  await writeFile(join(codexHome, 'config.toml'), `model = "gpt-5.2-codex"
model_provider = "fixture"
[model_providers.fixture]
name = "Integration fixture"
base_url = "http://127.0.0.1:${provider.port}/v1"
wire_api = "responses"
requires_openai_auth = false
`, { mode: 0o600 });
  const socketPath = join(root, 'backend.sock');
  const cli = spawn(process.env.AGENTS_TEST_CODEX_BIN ?? 'codex', ['app-server', '--listen', 'unix://' + socketPath], {
    cwd: root, env: { PATH: process.env.PATH, CODEX_HOME: codexHome, HOME: root, LANG: 'C.UTF-8' }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  let log = '', error: unknown;
  cli.stderr.on('data', chunk => { log = (log + chunk).slice(-16_000); });
  cli.on('error', cause => { error = cause; });
  const closed = once(cli, 'close').catch(() => {});
  const close = async () => {
    cli.kill();
    await closed;
    await new Promise<void>(resolve => provider.server.close(() => resolve()));
  };
  try {
    for (let i = 0; i < 200 && !error && cli.exitCode === null; i++) {
      if (await access(socketPath).then(() => true, () => false)) return { socketPath, close };
      await delay(100);
    }
    throw new Error('Could not start the isolated Codex CLI: ' + String(error ?? log));
  } catch (cause) {
    await close();
    throw cause;
  }
}
const useCli = process.argv.includes('--cli');
const preview = process.argv.includes('--preview');
const backend = useCli ? await standaloneCli() : await createFakeCodex(root);
if (process.env.AGENTS_TEST_MASKED_APP) assert.deepEqual(await readdir(process.env.AGENTS_TEST_MASKED_APP), []);
const startOfDay = (preview ? Math.floor(Date.now() / 86_400_000) * 86_400_000 : Date.UTC(2026, 11, 7)) / 1000;
const calendarScopes = 'calendar:calendar:read calendar:calendar.event:read offline_access';
const allScopes = 'calendar:calendar:read calendar:calendar.event:read task:task:read drive:drive search:docs:read component:selector component:user_profile offline_access';
const scopesWithoutSelector = allScopes.replace(' component:selector', '');
let granted = calendarScopes;
const docLink = 'https://example.feishu.cn/docx/SyntheticPreview';
let ticketReads = 0;
const reply = (data: object) => Response.json({ code: 0, data });
let revoked = false;
let deviceNumber = 0;
const decisions = new Map<string, 'pending' | 'denied' | 'approved'>();
const verificationUrl = 'https://accounts.feishu.cn/oauth/v1/device/verify';
const requests: { start: number; end: number }[] = [];
const taskPageToken = 'fixture+2/=';
let taskReads = 0;
let readDelayMs = 0;
const feishuFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.pathname === '/oauth/v1/device_authorization') {
    const body = new URLSearchParams(String(init?.body));
    assert.equal(body.get('scope'), allScopes);
    assert.equal(body.has('redirect_uri'), false);
    const id = 'fixture-device-' + ++deviceNumber;
    decisions.set(id, 'pending');
    return Response.json({ device_code: id, verification_uri_complete: verificationUrl + '?flow=' + id, expires_in: 240, interval: 1 });
  }
  if (url.pathname === '/oauth/v3/token') {
    if (revoked) return Response.json({ code: 20073 }, { status: 400 });
    assert.equal(new Headers(init?.headers).get('content-type'), 'application/x-www-form-urlencoded');
    const body = new URLSearchParams(String(init?.body));
    assert.equal(body.get('grant_type'), 'urn:ietf:params:oauth:grant-type:device_code');
    const id = body.get('device_code')!;
    const decision = decisions.get(id);
    assert.ok(decision);
    if (decision !== 'approved') return Response.json({ error: decision === 'pending' ? 'authorization_pending' : 'access_denied' }, { status: 400 });
    return Response.json({ code: 0, scope: granted, access_token: 'feishu-fixture-token', expires_in: 7200,
      refresh_token: 'feishu-fixture-refresh', refresh_token_expires_in: 86400 });
  }
  if (url.pathname.endsWith('/user_info')) return reply({ name: 'Lin Xiaoyu', open_id: 'ou_fixture_reader' });
  if (revoked) return Response.json({ code: 99991668 }, { status: 401 });
  if (url.pathname === '/open-apis/jssdk/ticket/get') {
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer feishu-fixture-token');
    ticketReads++;
    return reply({ ticket: 'not-sent-to-browser', expire_in: 7200 });
  }
  if (url.pathname === '/open-apis/search/v2/doc_wiki/search') {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.page_size, 20);
    if (body.query === '') {
      assert.equal(body.doc_filter.sort_type, 'OPEN_TIME');
      assert.equal(body.wiki_filter.open_time.end - body.wiki_filter.open_time.start, 30 * 86_400);
      return reply({ res_units: [
        { title: 'Workspace handoff', result_meta: { url: docLink } },
        { title: 'Team wiki', result_meta: { url: 'https://example.feishu.cn/wiki/RecentWiki' } },
      ] });
    }
    if (preview ? !/handoff|release|checklist|项目|交接/.test(body.query.toLowerCase()) : body.query === '找不到') return reply({ res_units: [], has_more: false });
    if (!preview) assert.equal(body.query, '项目交接');
    return body.page_token === 'doc-page-two' ? reply({ has_more: false, res_units: [
      { title: '项目交接（知识库）', result_meta: { url: 'https://example.feishu.cn/wiki/SyntheticSecondPage' } },
    ] }) : reply({ has_more: true, page_token: 'doc-page-two', res_units: [
      { title_highlighted: '<h>项目交接</h>清单', summary_highlighted: '包括<hb>上线验证</hb>和回退步骤。',
        result_meta: { url: docLink } },
    ] });
  }
  if (url.pathname === '/open-apis/task/v2/tasks') {
    taskReads++;
    if (readDelayMs) await delay(readDelayMs);
    assert.equal(url.searchParams.get('type'), 'my_tasks');
    assert.equal(url.searchParams.get('completed'), 'false');
    if (url.searchParams.has('page_token')) {
      assert.equal(url.searchParams.get('page_token'), taskPageToken);
      return reply({ items: [{ guid: 'task-three', summary: 'Send weekly handoff notes' }], has_more: false });
    }
    return reply({ items: [
      { guid: 'task-one', summary: 'Review the handoff checklist', description: 'Confirm the test results with the project owner.',
        due: { timestamp: String((startOfDay - 86400) * 1000), is_all_day: true } },
      { guid: 'task-two', summary: 'Read the design notes' },
      { guid: 'task-complete', summary: 'Already completed', status: 'done' },
    ], has_more: true, page_token: taskPageToken });
  }
  if (url.pathname.endsWith('/primary')) return reply({ calendars: [{ calendar: { calendar_id: 'feishu-fixture' } }] });
  assert.equal(url.pathname, '/open-apis/calendar/v4/calendars/feishu-fixture/events/instance_view');
  const start = Number(url.searchParams.get('start_time')), end = Number(url.searchParams.get('end_time'));
  requests.push({ start, end });
  if (readDelayMs) await delay(readDelayMs);
  const todayStart = start + Math.max(0, Math.min(6, Math.floor((startOfDay + 36_000 - start) / 86_400))) * 86_400;
  const timed = (id: string, title: string, time: number, duration = 2700) => ({ event_id: id, summary: title,
    start_time: { timestamp: String(time) }, end_time: { timestamp: String(time + duration) },
    app_link: 'https://applink.feishu.cn/client/calendar/event' });
  const date = (seconds: number) => new Date((seconds + 43_200) * 1000).toISOString().slice(0, 10);
  return reply({ items: [
    { event_id: 'day', summary: 'Design sprint', start_time: { date: date(todayStart) }, end_time: { date: date(todayStart + 86_400) } },
    { event_id: 'travel', summary: 'Partner workshop', start_time: { date: date(start) }, end_time: { date: date(start + 3 * 86_400) } },
    timed('one', 'Product standup', todayStart + 32_400),
    timed('two', 'Calendar design review', todayStart + 50_400),
    timed('overlap', 'Release sync', todayStart + 51_300, 1800),
    timed('three', 'Weekly planning', todayStart + 59_400),
    timed('week', 'Weekly handoff', (start < todayStart ? start : start + 86_400) + 36_000),
    timed('overnight', 'Overnight rollout', start + 86_400 + 82_800, 7200),
  ] });
};
const organizationId = 'example-workspace', token = 'pt-codeup-fixture', userId = 'codeup-fixture-user';
let codeupRevoked = false;
let treeUnavailable = false;
let patchReads = 0, codeupListReads = 0, compareReads = 0, checkReads = 0;
const baseCommit = 'a'.repeat(40), headCommit = 'b'.repeat(40);
const worktreeTest = 'test/repository/workspace/worktree-search-matches-renamed-projects.test.ts';
const worktreePatch = [
  '--- a/src/worktree/search.ts', '+++ b/src/worktree/search.ts',
  '@@ -17,5 +17,6 @@',
  ' const index = new Map<string, Entry[]>();',
  ' ', ' export function search(root: string, query: string) {',
  '-  const entries = scanWorktree(root);',
  '+  const entries = index.get(root) ?? scanWorktree(root);',
  '+  index.set(root, entries);',
  '   return rank(entries, query);',
  '@@ -28,3 +29,3 @@', ' export function invalidate(root: string) {',
  '-  scanWorktree(root);', '+  index.delete(root);', ' }', '',
].join('\n');
const codeupFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  assert.equal(url.origin, 'https://openapi-rdc.aliyuncs.com');
  if (new Headers(init?.headers).get('x-yunxiao-token') !== token || codeupRevoked) return new Response(null, { status: 403 });
  if (url.pathname === '/oapi/v1/platform/user') return Response.json({ id: userId, name: 'Lin Xiaoyu' });
  if (url.pathname === '/oapi/v1/platform/organizations') return Response.json([{ id: organizationId, name: 'Research Studio' }]);
  if (url.pathname === '/oapi/v1/platform/organizations/' + organizationId + '/members:search') {
    assert.equal(init?.method, 'POST');
    const { query } = JSON.parse(String(init?.body));
    if (!preview) assert.equal(query, 'Wei');
    return Response.json([
      { userId, name: 'Lin Xiaoyu' }, { userId: 'another-user', name: 'He Jun' },
      { userId: 'other-user', name: 'Chen Yun' }, { userId: 'wei-user', name: 'Wei Li' },
    ].filter(author => author.name.toLowerCase().includes(query.toLowerCase())));
  }
  const org = '/oapi/v1/codeup/organizations/' + organizationId;
  const detail = org + '/repositories/18/changeRequests/7';
  if (url.pathname === detail) return Response.json({ title: 'Make worktree search faster',
    description: '## Summary\n\nReuse the worktree index across searches.\n\n- Cache the entries for each worktree.\n- Clear the index when a project is renamed.\n\n## Test plan\n\nRun `npm test` and repeat a search after renaming a project.',
    status: 'UNDER_REVIEW', conflictCheckStatus: 'NO_CONFLICT', allRequirementsPass: true, totalCommentCount: 2, unResolvedCommentCount: 1,
    reviewers: [{ name: 'Lin Xiaoyu' }, { name: 'Chen Yun', reviewOpinionStatus: 'PASS' }] });
  if (url.pathname === detail + '/comments/list') {
    assert.equal(init?.method, 'POST');
    assert.deepEqual(JSON.parse(String(init?.body)), { state: 'OPENED' });
    return Response.json([
      { state: 'OPENED', comment_biz_id: '1', author: { name: 'Chen Yun' }, content: 'Could we cover **renamed projects** in this test?',
        comment_time: '2026-12-01T03:12:00Z', filePath: 'src/worktree/search.ts', line_number: 29 },
      { state: 'OPENED', comment_biz_id: '2', author: { name: 'He Jun' }, content: 'Added a regression test for the rename case.',
        comment_time: '2026-12-01T03:24:00Z' },
      { state: 'DRAFT', comment_biz_id: '3', content: 'Draft should not be published.' },
    ]);
  }
  if (url.pathname === org + '/repositories/18/changeRequests/4') return Response.json({
    title: 'Preview file attachments',
    description: 'Show attachments in the preview pane.\n\n[Unsafe link](javascript:alert(1))\n\n<img src="https://invalid.example/tracker" />\n\n![Remote image](https://invalid.example/tracker2)',
    status: 'UNDER_REVIEW', totalCommentCount: 0,
  });
  if (url.pathname === detail + '/diffs/patches') {
    patchReads++;
    return Response.json([
      { relatedMergeItemType: 'MERGE_SOURCE', patchSetBizId: 'right', versionNo: 2, commitId: headCommit },
      { relatedMergeItemType: 'MERGE_TARGET', patchSetBizId: 'left', versionNo: 1, commitId: baseCommit },
    ]);
  }
  if (url.pathname === detail + '/diffs/changeTree') {
    assert.deepEqual(Object.fromEntries(url.searchParams), { fromPatchSetId: 'left', toPatchSetId: 'right' });
    return treeUnavailable ? new Response(null, { status: 503 }) : Response.json({ count: 2, totalAddLines: 6, totalDelLines: 2, changedTreeItems: [
      { oldPath: 'src/worktree/search.ts', newPath: 'src/worktree/search.ts', addLines: 3, delLines: 2 },
      { oldPath: '/dev/null', newPath: worktreeTest, newFile: true, addLines: 3, delLines: 0 },
    ] });
  }
  if (url.pathname === org + '/repositories/18/compares') {
    compareReads++;
    assert.deepEqual(Object.fromEntries(url.searchParams), { from: baseCommit, to: headCommit, straight: 'false' });
    return Response.json({ commits: [
      { id: headCommit, title: 'Cache worktree search results', authorName: 'He Jun', authoredDate: '2026-12-01T03:00:00Z' },
      { id: 'c'.repeat(40), title: 'Cover renamed projects', authorName: 'He Jun', authoredDate: '2026-12-01T03:23:00Z' },
    ], diffs: [
      { oldPath: 'src/worktree/search.ts', newPath: 'src/worktree/search.ts', diff: worktreePatch },
      { oldPath: '/dev/null', newPath: worktreeTest,
        diff: '--- /dev/null\n+++ b/' + worktreeTest + '\n@@ -0,0 +1,3 @@\n+test("matches renamed projects", () => {\n+  assert.ok(searchProject("renamed"));\n+});\n' },
    ] });
  }
  if (url.pathname === detail + '/ciCheckList') {
    checkReads++;
    assert.equal(url.searchParams.get('patchSetBizId'), 'right');
    return Response.json({ item_count: 2, status: 'PASS',
      check_list: [{ task_name: 'Type check', state: 'PASS', required: true }, { task_name: 'Unit tests', state: 'PASS' }] });
  }
  if (url.pathname.startsWith(org + '/repositories/19/changeRequests/8')) return new Response(null, { status: 403 });
  assert.equal(url.pathname, org + '/changeRequests');
  codeupListReads++;
  if (readDelayMs) await delay(readDelayMs);
  const entry = (localId: number, repo: string, title: string, branch: string, author: { userId: string; name: string }) => ({
    localId, projectId: repo === 'yard' ? 18 : 19, title, author, sourceBranch: branch, targetBranch: 'main',
    updatedAt: new Date((startOfDay + 32400 - localId * 120) * 1000).toISOString(), createdAt: '2026-12-01T03:05:00Z',
    detailUrl: 'https://codeup.aliyun.com/' + organizationId + '/platform/' + repo + '/change/' + localId,
    state: 'UNDER_REVIEW', reviewers: [{ userId, hasReviewed: false }],
  });
  const lin = { userId, name: 'Lin Xiaoyu' }, he = { userId: 'another-user', name: 'He Jun' }, chen = { userId: 'other-user', name: 'Chen Yun' };
  const wei = { userId: 'wei-user', name: 'Wei Li' };
  if (url.searchParams.get('authorIds') === userId && url.searchParams.get('state') === 'opened') {
    return Response.json([
      entry(11, 'yard', 'Add workspace health check', 'feat/workspace-health', lin),
      { ...entry(12, 'yard', 'Draft: calendar preferences', 'draft/calendar-settings', lin), workInProgress: true },
    ]);
  }
  if (!url.searchParams.has('reviewerIds')) {
    const merged = { ...entry(13, 'tools', 'Ship the log viewer', 'feat/log-viewer', wei), state: 'MERGED', reviewers: [] };
    const closed = { ...entry(14, 'yard', 'Close the old sidebar experiment', 'exp/sidebar', he), state: 'CLOSED', reviewers: [] };
    const open = [
      entry(7, 'yard', 'Make worktree search faster', 'fix/worktree-search', he),
      { ...entry(8, 'tools', 'Keep sidebar sections in sync', 'user/chen/20261208_fix_keep_sidebar_sections_in_sync', chen), state: 'TO_BE_MERGED' },
      { ...entry(9, 'yard', 'Already reviewed', 'fix/keyboard-nav', he), reviewers: [{ userId, hasReviewed: true }] },
      entry(11, 'yard', 'Add workspace health check', 'feat/workspace-health', lin),
    ];
    if (url.searchParams.get('page') === '2') return Response.json([entry(4, 'yard', 'Preview file attachments', 'feat/file-preview', chen)]);
    const state = url.searchParams.get('state');
    const author = url.searchParams.get('authorIds');
    const items = state === 'merged' ? [merged] : state === 'closed' ? [closed] : state === 'opened' ? open : [...open, merged, closed];
    return Response.json(author ? items.filter(item => item.author.userId === author) : items,
      { headers: !author && (!state || state === 'opened') ? { 'x-next-page': '2' } : {} });
  }
  assert.equal(url.searchParams.get('reviewerIds'), userId);
  assert.equal(url.searchParams.get('state'), 'opened');
  if (url.searchParams.get('page') === '2') return Response.json([entry(4, 'yard', 'Preview file attachments', 'feat/file-preview', chen)]);
  return Response.json([
    entry(7, 'yard', 'Make worktree search faster', 'fix/worktree-search', he),
    entry(8, 'tools', 'Keep sidebar sections in sync', 'fix/sidebar-sync', chen),
    { ...entry(9, 'yard', 'Already reviewed', 'fix/keyboard-nav', he), reviewers: [{ userId, hasReviewed: true }] },
  ], { headers: { 'x-next-page': '2' } });
};
const app = await createNativeWorkbench({ port: 0, dataDir, codexHome, workspace: root, socketPath: backend.socketPath,
  sourceWorkspace: true, publicOrigin: '', hostCatalog: { hosts: [], projects: [], assignments: {} },
  feishu: { appId: 'cli_feishu_fixture', appSecret: 'feishu-fixture-secret', organization: 'Example workspace' },
  feishuFetch, codeupFetch, httpFetch: async () => new Response('Offline fixture', { status: 503 }) });

try {
  if (preview) {
    granted = scopesWithoutSelector;
    const authorization = await fetch(app.url + '/api/feishu/authorize', { method: 'POST', headers: { Origin: app.url } });
    assert.equal(authorization.status, 200);
    const attempt = await authorization.json() as FeishuAuthorization;
    decisions.set(new URL(attempt.url).searchParams.get('flow')!, 'approved');
    await delay(attempt.retryAfterMs);
    const result = await fetch(app.url + '/api/feishu/authorize/poll', { method: 'POST',
      headers: { Origin: app.url, 'X-Yard-Feishu-Attempt': attempt.id } });
    assert.deepEqual(await result.json(), { state: 'connected' });
    const codeup = await fetch(app.url + '/api/codeup/connection', { method: 'POST',
      headers: { Origin: app.url, 'Content-Type': 'application/json' }, body: JSON.stringify({ organizationId, token }) });
    assert.equal(codeup.status, 200);
    console.log(app.url + '/feishu');
    await new Promise<void>(resolve => { process.once('SIGTERM', () => resolve()); process.once('SIGINT', () => resolve()); });
  } else {
    const output = resolve(process.env.AGENTS_INTEGRATIONS_EVIDENCE ?? '.local/integrations');
    await mkdir(output, { recursive: true });
    const bundled = chromium.executablePath();
    const executablePath = process.env.AGENTS_TEST_CHROMIUM ?? (await access(bundled).then(() => true, () => false) ? bundled : '/usr/bin/google-chrome');
    const browser = await chromium.launch({ executablePath,
      headless: true, ignoreDefaultArgs: ['--hide-scrollbars'],
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-features=OverlayScrollbar'] });
    const desktop = { width: 1440, height: 824 };
    const page = await browser.newPage({ viewport: desktop, deviceScaleFactor: 2, locale: 'zh-CN', timezoneId: 'UTC' });
    await page.addInitScript(() => {
      if (location.hostname !== 'feishu-preview.localhost' || location.pathname !== '/preview') return;
      const mode = new URLSearchParams(location.search).get('component');
      if (mode === 'selector' || mode === 'profile') {
        interface Config { url: string; signature: string; openId: string; jsApiList: string[] }
        interface Options { openId: string; triggerWidth: number; searchEntityTypes: number[]; searchFilter: { docFilter: { onlyTitle: boolean } };
          onSelect(result: { type: string; title: string; entity: { url: string; ownerId?: string; ownerName?: string } }): void }
        Object.assign(window, { webComponent: {
          onError() {}, onAuthError() {},
          async config(auth: Config) {
            if (auth.url !== location.origin + location.pathname || auth.openId !== 'ou_fixture_reader' || !/^[a-f0-9]{40}$/.test(auth.signature) ||
              auth.jsApiList.join() !== (mode === 'selector' ? 'selector' : 'user_profile') ||
              Object.keys(auth).some(key => /ticket|token|secret/i.test(key))) throw new Error('Invalid web component signature');
          },
          render(name: string, options: Options, mount: HTMLElement) {
            mount.style.cssText = 'color:#263551;font:15px system-ui;padding:3px';
            if (name === 'Selector' && mode === 'selector') {
              if (options.searchEntityTypes.join() !== '7' || options.searchFilter.docFilter.onlyTitle !== false ||
                options.triggerWidth < 280 || options.triggerWidth > innerWidth) throw new Error('Invalid Selector filters or size');
              const input = document.createElement('input');
              input.type = 'search';
              input.setAttribute('aria-label', 'Search Feishu fixture');
              input.placeholder = 'Search documents and wiki';
              input.style.cssText = 'box-sizing:border-box;width:100%;padding:10px;border:1px solid #b0b9c5;border-radius:6px';
              const result = document.createElement('button');
              result.type = 'button';
              result.textContent = '项目交接（飞书组件）';
              result.style.cssText = 'margin-top:10px;background:#eef4ff;border:0;padding:8px;border-radius:6px';
              result.hidden = true;
              input.oninput = () => { result.hidden = !['项目交接', 'external'].includes(input.value); };
              result.onclick = () => options.onSelect({ type: 'wiki', title: '<h>项目交接</h>（飞书组件）',
                entity: { url: input.value === 'external' ? 'https://invalid.example/docx/NotFeishu' : 'https://example.feishu.cn/wiki/OfficialResult',
                  ownerId: 'ou_fixture_owner', ownerName: 'Gu Yu' } });
              mount.append(input, result);
            } else if (name === 'UserProfile' && mode === 'profile' && /^ou_fixture_(owner|reader)$/.test(options.openId)) {
              const card = document.createElement('h2');
              card.textContent = options.openId === 'ou_fixture_owner' ? 'Gu Yu' : 'Lin Xiaoyu';
              mount.append(card);
            } else throw new Error('Invalid web component');
            return { unmount() { mount.replaceChildren(); } };
          },
        } });
        return;
      }
      interface SdkOptions {
        src: string; auth: { signature: string; openId: string; url: string };
        mount: HTMLElement; config: { extensions: { content: { readonly: boolean } } };
        onMountSuccess(): void; onError(): void;
      }
      Object.assign(window, { DocComponentSdk: class {
        private options: SdkOptions;
        constructor(options: SdkOptions) { this.options = options; }
        start() {
          const { auth, src, mount, config, onError, onMountSuccess } = this.options;
          if (src.endsWith('/Denied')) { onError(); return; }
          if (auth.url !== location.href || !/^[a-f0-9]{40}$/.test(auth.signature) || auth.openId !== 'ou_fixture_reader' ||
            !config.extensions.content.readonly || Object.keys(auth).some(key => /ticket|token|secret/i.test(key))) throw new Error('Invalid SDK parameters');
          mount.style.cssText = 'box-sizing:border-box;padding:clamp(20px,5vw,48px);background:#fff;color:#192941;font:16px system-ui';
          const title = document.createElement('h2'), paragraph = document.createElement('p');
          title.textContent = 'Release notes';
          paragraph.textContent = 'Example cloud document rendered in the Feishu preview frame.';
          mount.append(title, paragraph);
          onMountSuccess();
        }
        destroy() { this.options.mount.replaceChildren(); }
      } });
    });
    const errors: string[] = [], checks: string[] = [], weekRequests: string[] = [];
    const revisits: Record<string, { samples: number; p95Ms: number; providerReads: number }> = {};
    let codeupListRequests = 0;
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (/\/source-chunks\/feishu-week-/.test(request.url())) weekRequests.push(request.url()); });
    page.on('request', request => { if (new URL(request.url()).pathname === '/api/codeup/changes') codeupListRequests++; });
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
    const link = sidebar.getByRole('link', { name: 'Feishu', exact: true });
    const feishuHeading = (view: string) => page.getByRole('article', { name: 'Feishu ' + view, exact: true }).getByRole('heading', { name: 'Feishu', exact: true });
    const heading = feishuHeading('calendar');
    const avatar = sidebar.getByRole('button', { name: /^Feishu account: Lin Xiaoyu/ });
    const codeupLink = sidebar.getByRole('link', { name: 'Codeup', exact: true });
    const codeupPage = page.getByRole('article', { name: 'Codeup merge requests', exact: true });
    const codeupHeading = codeupPage.getByRole('heading', { name: 'Codeup merge requests', exact: true });
    const mergeRequests = codeupPage.getByRole('list', { name: 'Merge requests', exact: true });
    const requestDetails = codeupPage.getByRole('region', { name: 'Merge request details', exact: true });
    const backToRequests = requestDetails.getByRole('button', { name: 'Back to merge requests', exact: true });
    const openReview = mergeRequests.getByRole('button', { name: 'Make worktree search faster', exact: true });
    const taskHeading = feishuHeading('tasks');
    const firstTask = page.getByText('Review the handoff checklist', { exact: true });
    await page.context().route(verificationUrl + '?**', route => {
      const flow = new URL(route.request().url()).searchParams.get('flow')!;
      assert.match(flow, /^fixture-device-\d+$/);
      return route.fulfill({ contentType: 'text/html', body: `<form action="/oauth/v1/device/fixture-consent">
        <input type="hidden" name="flow" value="${flow}">
        <button name="choice" value="approved">Allow</button>
        <button name="choice" value="denied">Decline</button></form>` });
    });
    await page.context().route('https://accounts.feishu.cn/oauth/v1/device/fixture-consent?**', route => {
      const url = new URL(route.request().url());
      const flow = url.searchParams.get('flow')!, choice = url.searchParams.get('choice');
      assert.ok(decisions.has(flow) && (choice === 'approved' || choice === 'denied'));
      decisions.set(flow, choice);
      return route.fulfill({ body: 'Authorization response received', contentType: 'text/plain' });
    });
    await page.route(app.url + webRendererPrefix + '/assets/**/*.js', route => route.abort());
    await page.clock.setFixedTime(new Date((startOfDay + 36_000) * 1000));
    try {
      assert.equal((await fetch(app.url + '/api/feishu/authorize', { method: 'POST', headers: { Origin: 'https://outside.example' } })).status, 403);
      assert.equal((await fetch(app.url + '/api/feishu/connection', { method: 'DELETE' })).status, 403);
      assert.equal((await fetch(app.url + '/api/codeup/connection', { method: 'POST', headers: { Origin: 'https://outside.example' } })).status, 403);
      assert.equal((await fetch(app.url + '/api/codeup/connection', { method: 'DELETE' })).status, 403);
      const connect = page.getByRole('button', { name: 'Sign in with Feishu', exact: true });
      const updateAccess = page.getByRole('button', { name: 'Update Feishu access', exact: true });
      const serverEnvironment = page.getByText('AGENTS_FEISHU_APP_ID', { exact: true });
      const signInDialog = page.getByRole('dialog', { name: 'Sign in with Feishu' });
      const signIn = async (button: typeof connect, choice: 'Allow' | 'Decline', leaveYard = false) => {
        const popupEvent = page.waitForEvent('popup');
        await button.click();
        const popup = await popupEvent;
        await signInDialog.getByRole('status').waitFor();
        if (leaveYard) await page.goto('about:blank');
        await popup.getByRole('button', { name: choice, exact: true }).click();
        await popup.getByText('Authorization response received').waitFor();
        await popup.close();
      };
      await page.route('**/api/feishu/status', route => route.fulfill({ json: { state: 'unconfigured' } }));
      await page.setViewportSize({ width: 390, height: 780 });
      await page.goto(app.url + '/settings/feishu');
      await connect.waitFor();
      assert.equal(await connect.isDisabled(), true);
      await page.getByText('Feishu app setup required', { exact: true }).waitFor();
      assert.equal(await serverEnvironment.isVisible(), false);
      await page.screenshot({ path: join(output, 'feishu-setup-mobile.png') });
      await page.getByText('Feishu app setup', { exact: true }).click();
      await serverEnvironment.waitFor();
      assert.equal(await serverEnvironment.evaluate(el => el.tagName), 'CODE');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.unroute('**/api/feishu/status');
      await page.setViewportSize(desktop);
      await page.reload();
      await connect.waitFor();
      assert.equal(await connect.isEnabled(), true);
      assert.equal(await serverEnvironment.isVisible(), false);
      await page.screenshot({ path: join(output, 'feishu-sign-in-desktop.png') });
      checks.push('Sign-in stays visible without app credentials; server environment is in the setup disclosure');
      assert.equal(await page.title(), 'Agent Yard');
      await sidebar.getByText('Agent Yard', { exact: true }).waitFor();
      const settings = page.getByRole('navigation', { name: 'Settings categories' });
      assert.equal(await settings.getByRole('link', { name: 'Feishu', exact: true }).count(), 1);
      assert.equal(await settings.getByRole('link', { name: 'Codeup', exact: true }).count(), 1);
      assert.equal(await page.getByRole('combobox', { name: 'Host' }).count(), 0);
      assert.equal(await link.count(), 0);
      assert.equal(await avatar.count(), 0);
      assert.equal(await codeupLink.count(), 0);
      await signIn(connect, 'Decline');
      await page.getByText('Feishu authorization was canceled.').waitFor();
      await signIn(connect, 'Allow');
      await heading.waitFor();
      await page.getByText('Calendar design review', { exact: true }).waitFor();
      assert.equal(await link.getAttribute('aria-current'), 'page');
      const grid = page.getByRole('region', { name: 'Calendar week', exact: true });
      assert.equal(await grid.locator('.fc-col-header-cell').count(), 7);
      assert.equal(await page.getByText('All day', { exact: true }).count(), 1);
      await page.getByText('Weekly handoff', { exact: true }).waitFor();
      assert.equal(requests.length, 1, 'The initial week view requires one instance request');
      assert.equal(requests.at(-1)!.end - requests.at(-1)!.start, 604_800);
      assert.equal(new Date(requests.at(-1)!.start * 1000).getUTCDay(), 1);
      assert.equal(weekRequests.length, 1);
      const dayCells = grid.locator('.fc-col-header-cell');
      assert.deepEqual(await dayCells.locator('.yard-feishu-day-number').allTextContents(), ['7', '8', '9', '10', '11', '12', '13']);
      assert.deepEqual(await dayCells.locator('.yard-feishu-weekday').first().textContent(), '周一');
      assert.deepEqual(await grid.locator('.fc-scroller').evaluateAll(scrollers => scrollers.map(scroller =>
        getComputedStyle(scroller).overflowY === 'hidden' ? 'fixed' : scroller.scrollHeight > scroller.clientHeight ? 'scrolling' : 'unneeded')),
      ['fixed', 'fixed', 'scrolling']);
      const dateColumn = await dayCells.last().boundingBox();
      const timeColumn = await grid.locator('.fc-timegrid-col').last().boundingBox();
      assert.ok(dateColumn && timeColumn && Math.abs(dateColumn.x - timeColumn.x) < 1, 'The date header aligns with the scrollable hours');
      const workshop = grid.getByTitle('Partner workshop', { exact: true });
      const dayWidth = (await dayCells.first().boundingBox())!.width;
      assert.ok(Math.abs((await workshop.boundingBox())!.width / dayWidth - 3) < 0.15, 'Three-day all-day block');
      const review = grid.getByRole('link', { name: 'Open in Feishu: Calendar design review', exact: true });
      const sync = grid.getByRole('link', { name: 'Open in Feishu: Release sync', exact: true });
      assert.equal(await review.getAttribute('href'), 'https://applink.feishu.cn/client/calendar/event');
      assert.equal(await review.getAttribute('target'), '_blank');
      const a = (await review.boundingBox())!, b = (await sync.boundingBox())!;
      assert.ok(await sync.evaluate(el => {
        const title = el.querySelector<HTMLElement>('.fc-event-title')!;
        const time = el.querySelector<HTMLElement>('.fc-event-time')!;
        const box = el.getBoundingClientRect();
        return getComputedStyle(title).whiteSpace === 'nowrap' && title.scrollHeight <= title.clientHeight + 1 &&
          time.getBoundingClientRect().top >= box.top && title.getBoundingClientRect().bottom <= box.bottom + 1;
      }), 'The narrow 30-minute event shows one complete line');
      assert.ok(a.y < b.y + b.height && b.y < a.y + a.height);
      assert.ok(a.x + a.width <= b.x + 1 || b.x + b.width <= a.x + 1, 'Simultaneous meetings should not cover each other');
      await grid.locator('.fc-timegrid-now-indicator-line').waitFor();
      const gridBox = (await grid.boundingBox())!;
      assert.ok(gridBox.y + gridBox.height <= (page.viewportSize()!.height), 'The week grid should fit the desktop pane');
      await page.screenshot({ path: join(output, 'calendar-desktop.png') });
      const modes = page.getByRole('group', { name: 'Calendar view' });
      await modes.getByRole('button', { name: 'Agenda', exact: true }).click();
      const dates = page.getByRole('group', { name: 'Choose a day' });
      assert.equal(await page.locator('.yard-feishu-event[data-next]').getByText('Calendar design review', { exact: true }).count(), 1);
      await dates.getByRole('button').nth(1).click();
      await page.getByText('Overnight rollout', { exact: true }).waitFor();
      await page.getByText('Continues', { exact: true }).waitFor();
      await dates.getByRole('button').nth(2).click();
      await page.getByText('Overnight rollout', { exact: true }).waitFor();
      await page.getByText('Ongoing', { exact: true }).waitFor();
      await page.getByText('Partner workshop', { exact: true }).waitFor();
      await dates.getByRole('button').nth(3).click();
      assert.equal(await page.getByText('Partner workshop', { exact: true }).count(), 0, 'All-day end date is exclusive');
      await modes.getByRole('button', { name: 'Week', exact: true }).click();
      await review.waitFor();
      assert.equal(requests.length, 1, 'Mode and day changes reuse the same week');
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.locator('html[data-theme="dark"]').waitFor({ state: 'attached' });
      await page.screenshot({ path: join(output, 'calendar-desktop-dark.png') });
      await page.emulateMedia({ colorScheme: 'light' });
      checks.push('Origin guard, separate device consent tab, canceled and successful sign-in; one shared week read, overlapping meetings and multi-day events');
      await avatar.click();
      await page.getByRole('button', { name: 'Manage connection' }).click();
      await updateAccess.waitFor();
      await page.getByText('Partially authorized', { exact: true }).waitFor();
      await page.screenshot({ path: join(output, 'settings-desktop.png') });
      await link.click();
      await page.getByText('Calendar design review', { exact: true }).waitFor();
      revoked = true;
      await page.getByRole('button', { name: 'Refresh calendar', exact: true }).click();
      const reconnect = page.getByRole('article', { name: 'Feishu calendar' }).getByRole('button', { name: 'Reconnect Feishu' });
      await reconnect.waitFor();
      await link.waitFor();
      await avatar.waitFor();
      await reconnect.click();
      revoked = false;
      await signIn(page.getByRole('article', { name: 'Settings' }).getByRole('button', { name: 'Reconnect Feishu' }), 'Allow');
      await heading.waitFor();
      checks.push('Sidebar avatar, manage connection, revoked token recovery without a disappearing sidebar');

      await page.getByRole('button', { name: 'My tasks', exact: true }).click();
      await taskHeading.waitFor();
      await page.getByText('Task access is not authorized.').waitFor();
      assert.equal(taskReads, 0);
      assert.equal(await link.getAttribute('aria-current'), 'page');
      await page.getByRole('button', { name: 'Feishu settings', exact: true }).click();
      await signIn(updateAccess, 'Decline');
      await page.getByText('Feishu authorization was canceled.').waitFor();
      await page.getByText('Partially authorized', { exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: /^(Enable|Renew) (task|document|components)/ }).count(), 0);
      const before = deviceNumber;
      granted = allScopes;
      await signIn(updateAccess, 'Allow');
      await heading.waitFor();
      assert.equal(deviceNumber, before + 1);
      await avatar.click();
      await page.getByRole('button', { name: 'Manage connection' }).click();
      await page.getByText('All features authorized', { exact: true }).waitFor();
      await page.screenshot({ path: join(output, 'feishu-authorization-desktop.png') });
      await link.click();
      await page.getByRole('button', { name: 'My tasks', exact: true }).click();
      await taskHeading.waitFor();
      await firstTask.waitFor();
      assert.equal(await page.getByText('Already completed', { exact: true }).count(), 0);
      assert.equal(await page.getByText('Overdue', { exact: true }).count(), 1);
      assert.equal(await page.getByRole('link', { name: 'Open in Feishu: Review the handoff checklist' }).getAttribute('href'),
        'https://applink.feishu.cn/client/todo/detail?guid=task-one');
      await page.screenshot({ path: join(output, 'feishu-tasks-desktop.png') });
      await page.getByRole('button', { name: 'Next page', exact: true }).click();
      await page.getByText('Send weekly handoff notes', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Previous page', exact: true }).click();
      await firstTask.waitFor();
      await page.getByRole('button', { name: 'Calendar', exact: true }).click();
      await page.getByText('Calendar design review', { exact: true }).waitFor();
      checks.push('One Feishu approval requests all features; cancellation preserves existing access and tasks support pagination');

      await page.getByRole('button', { name: 'Documents', exact: true }).click();
      const documentHeading = feishuHeading('documents');
      await documentHeading.waitFor();
      const officialSearch = page.getByRole('button', { name: 'Search documents and wiki', exact: true });
      const selectorDialog = page.getByRole('dialog', { name: 'Search Feishu documents', exact: true });
      const fullSearch = selectorDialog.getByRole('button', { name: 'Use full search', exact: true });
      const selectorFrame = selectorDialog.locator('iframe').contentFrame();
      const selectorInput = selectorFrame.getByRole('searchbox', { name: 'Search Feishu fixture' });
      const keyword = page.getByRole('searchbox', { name: 'Search documents and wiki', exact: true });
      const search = async (text: string) => { await keyword.fill(text); await keyword.press('Enter'); };
      await officialSearch.waitFor();
      const recents = page.getByRole('list', { name: 'Recently opened documents', exact: true });
      assert.deepEqual(await recents.getByRole('button').allTextContents(), ['Workspace handoff', 'Team wiki']);
      await page.screenshot({ path: join(output, 'feishu-recent-documents-desktop.png') });
      assert.equal(await keyword.count(), 0);
      assert.equal(await fullSearch.isVisible(), false);
      await officialSearch.click();
      await selectorInput.waitFor();
      await fullSearch.click();
      await recents.waitFor();
      await search('项目交接');
      await page.getByRole('button', { name: '项目交接清单' }).waitFor();
      assert.equal(await recents.count(), 0);
      await page.getByText('包括上线验证和回退步骤。').waitFor();
      await page.getByRole('button', { name: 'Next page', exact: true }).click();
      await page.getByRole('button', { name: '项目交接（知识库）' }).waitFor();
      await page.getByRole('button', { name: 'Previous page', exact: true }).click();
      await page.getByRole('button', { name: '项目交接清单' }).waitFor();
      await search('找不到');
      await page.getByText('No matching documents.', { exact: true }).waitFor();
      await keyword.fill('');
      await recents.waitFor();
      const documentInput = page.getByLabel('Document link', { exact: true });
      const previewDocument = async (url: string) => {
        if (!await documentInput.isVisible()) await page.getByText('Open a document link', { exact: true }).click();
        await documentInput.fill(url);
        await page.getByRole('button', { name: 'Preview', exact: true }).click();
      };
      const ticketsBeforePreview = ticketReads;
      await previewDocument('https://other.example/docx/SyntheticPreview');
      await page.getByText('Enter a Feishu document or wiki link.').waitFor();
      assert.equal(ticketReads, ticketsBeforePreview);
      await search('项目交接');
      await page.getByRole('button', { name: '项目交接清单' }).waitFor();
      await page.screenshot({ path: join(output, 'feishu-search-desktop.png') });
      await page.getByRole('button', { name: '项目交接清单' }).click();
      const embed = page.locator('iframe[title="Feishu document preview"]');
      await embed.contentFrame().getByRole('heading', { name: 'Release notes' }).waitFor();
      await page.getByText('Read only', { exact: true }).waitFor();
      assert.equal(await page.getByRole('link', { name: 'Open in Feishu', exact: true }).getAttribute('href'), docLink);
      assert.equal(await embed.getAttribute('src'), 'http://feishu-preview.localhost:' + new URL(app.url).port + '/preview');
      const isolated = await embed.contentFrame().locator('body').evaluate(() => {
        try { void parent.document; return false; } catch { return true; }
      });
      assert.equal(isolated, true);
      for (const path of ['/api/feishu/status', '/source-workspace.js', '/preview?component=invalid', '/']) {
        const status = await new Promise<number | undefined>((resolve, reject) => {
          get(app.url + path, { headers: { Host: 'feishu-preview.localhost:' + new URL(app.url).port } }, response => {
            response.resume(); resolve(response.statusCode);
          }).once('error', reject);
        });
        assert.equal(status, 404);
      }
      await page.screenshot({ path: join(output, 'feishu-documents-desktop.png') });
      await page.getByRole('button', { name: 'Back to results', exact: true }).click();
      await page.getByRole('button', { name: '项目交接清单' }).waitFor();
      assert.equal(await keyword.inputValue(), '项目交接');
      await previewDocument('https://example.feishu.cn/wiki/Denied');
      await page.getByText('Feishu could not open this document here.', { exact: false }).waitFor();
      assert.equal(await embed.count(), 0);
      assert.equal(ticketReads, ticketsBeforePreview + 2);
      await page.getByRole('button', { name: 'Retry', exact: true }).click();
      await page.getByText('Feishu could not open this document here.', { exact: false }).waitFor();
      assert.equal(ticketReads, ticketsBeforePreview + 3);
      await page.getByRole('button', { name: 'My tasks', exact: true }).click();
      await firstTask.waitFor();
      checks.push('Feishu documents retain task access, validate links, use a signed isolated read-only SDK frame, and handle per-document failures');
      checks.push('Recently opened documents appear before search and after clearing the keyword; full search paginates Chinese results');

      const selectorResult = selectorFrame.getByRole('button', { name: '项目交接（飞书组件）', exact: true });
      const cardDialog = page.getByRole('dialog', { name: 'Feishu member card', exact: true });
      const cardFrame = cardDialog.locator('iframe').contentFrame();
      await page.getByRole('button', { name: 'Documents', exact: true }).click();
      await officialSearch.click();
      await selectorInput.fill('external');
      await selectorResult.click();
      await selectorDialog.getByText('Feishu did not return a document link for this result.').waitFor();
      await selectorInput.fill('项目交接');
      await page.screenshot({ path: join(output, 'feishu-selector-desktop.png') });
      await selectorResult.click();
      await selectorDialog.waitFor({ state: 'hidden' });
      await embed.contentFrame().getByRole('heading', { name: 'Release notes' }).waitFor();
      await page.getByRole('heading', { name: '项目交接（飞书组件）', exact: true }).waitFor();
      assert.equal(await page.getByRole('link', { name: 'Open in Feishu', exact: true }).getAttribute('href'), 'https://example.feishu.cn/wiki/OfficialResult');
      await page.getByRole('button', { name: 'Gu Yu', exact: true }).click();
      await cardFrame.getByRole('heading', { name: 'Gu Yu', exact: true }).waitFor();
      await page.screenshot({ path: join(output, 'feishu-owner-desktop.png') });
      await cardDialog.getByRole('button', { name: 'Close', exact: true }).click();
      await avatar.click();
      await page.getByRole('button', { name: 'Member card', exact: true }).click();
      await cardFrame.getByRole('heading', { name: 'Lin Xiaoyu', exact: true }).waitFor();
      await cardDialog.getByRole('button', { name: 'Close', exact: true }).click();
      await page.getByRole('button', { name: 'Back to documents', exact: true }).click();
      await officialSearch.click();
      await selectorInput.press('Escape');
      await selectorDialog.waitFor({ state: 'hidden' });
      checks.push('Official Selector opens a Wiki in the read-only reader, rejects non-Feishu URLs, and opens the document owner and connected member cards');
      await page.route('**/api/feishu/web-component?kind=selector', route => route.fulfill({ status: 503, json: { error: 'unavailable' } }));
      await officialSearch.click();
      await selectorDialog.getByRole('alert').waitFor();
      await fullSearch.click();
      await search('项目交接');
      await page.getByRole('button', { name: '项目交接清单' }).waitFor();
      await page.unroute('**/api/feishu/web-component?kind=selector');
      checks.push('The single search entry can fall back to full search if the official picker fails');

      await avatar.click();
      await page.getByRole('button', { name: 'Manage connection' }).click();
      await settings.getByRole('link', { name: 'Codeup', exact: true }).click();
      const codeupConnect = page.getByRole('button', { name: 'Connect Codeup', exact: true });
      const orgField = page.getByLabel('Organization ID', { exact: true });
      const tokenField = page.getByLabel('Personal access token', { exact: true });
      await orgField.fill(organizationId);
      assert.equal(await tokenField.getAttribute('type'), 'password');
      await page.screenshot({ path: join(output, 'codeup-settings-desktop.png') });
      await tokenField.fill('pt-rejected');
      await codeupConnect.click();
      await page.getByText('Check the organization ID and token permissions.').waitFor();
      assert.equal(await codeupLink.count(), 0);
      await tokenField.fill(token);
      await codeupConnect.click();
      await codeupLink.waitFor();
      assert.deepEqual(await sidebar.locator('.yard-integration-sidebar-link').allTextContents(), ['Feishu', 'Codeup']);
      assert.equal(await tokenField.count(), 0);
      await codeupLink.click();
      await codeupHeading.waitFor();
      const needReview = page.getByText('Make worktree search faster', { exact: true });
      await needReview.waitFor();
      assert.equal(await codeupLink.getAttribute('aria-current'), 'page');
      assert.equal(await page.getByRole('button', { name: 'All', exact: true }).getAttribute('aria-pressed'), 'true');
      await page.getByText('Already reviewed', { exact: true }).waitFor();
      const statusFilter = codeupPage.getByRole('button', { name: /^Merge request status:/ });
      const statusMenu = codeupPage.getByRole('menu', { name: 'Merge request status', exact: true });
      const statusOption = (name: string) => statusMenu.getByRole('menuitemradio', { name, exact: true });
      const selectStatus = async (name: string) => {
        await statusFilter.click();
        await statusOption(name).click();
        await statusMenu.waitFor({ state: 'hidden' });
      };
      assert.equal(await statusFilter.getAttribute('aria-label'), 'Merge request status: Open');
      await statusFilter.press('Enter');
      await statusOption('Open').waitFor();
      assert.equal(await statusOption('Open').getAttribute('aria-checked'), 'true');
      await page.screenshot({ path: join(output, 'codeup-status-dropdown.png') });
      await statusOption('Open').press('ArrowDown');
      assert.equal(await statusOption('Merged').evaluate(el => el === document.activeElement), true);
      await statusOption('Merged').press('Escape');
      await statusMenu.waitFor({ state: 'hidden' });
      assert.equal(await statusFilter.evaluate(el => el === document.activeElement), true);
      assert.equal(await codeupPage.getByRole('button', { name: 'Merge request creator: All creators', exact: true }).count(), 1);
      assert.equal(await page.getByText('Ship the log viewer', { exact: true }).count(), 0);
      assert.equal(await page.getByText('Close the old sidebar experiment', { exact: true }).count(), 0);
      if (process.argv.includes('--measure')) {
        // Add deterministic upstream latency and use real sidebar clicks for the measurement.
        readDelayMs = 250;
        const calendar = page.getByText('Calendar design review', { exact: true });
        const groups = [
          { name: 'feishuCalendar', open: [link], result: calendar, refresh: 'Refresh calendar', reads: () => requests.length },
          { name: 'feishuTasks', open: [link, page.getByRole('button', { name: 'My tasks', exact: true })],
            result: firstTask, refresh: 'Refresh tasks', reads: () => taskReads },
          { name: 'codeupChanges', open: [codeupLink], result: needReview, refresh: 'Refresh merge requests', reads: () => codeupListReads },
        ];
        const clickAll = async (locators: Locator[]) => { for (const locator of locators) await locator.click(); };
        for (const group of groups) {
          const times: number[] = [];
          let providerReads = 0;
          const leave = group.name === 'codeupChanges' ? link : codeupLink;
          for (let batch = 0; batch < 3; batch++) {
            await clickAll(group.open);
            await group.result.waitFor();
            const beforeRefresh = group.reads();
            await page.getByRole('button', { name: group.refresh, exact: true }).click();
            await group.result.waitFor({ state: 'hidden' });
            await group.result.waitFor();
            assert.equal(group.reads(), beforeRefresh + 1);
            for (let index = 0; index < 10; index++) {
              await leave.click();
              await group.result.waitFor({ state: 'hidden' });
              const start = performance.now();
              await clickAll(group.open);
              await group.result.waitFor();
              times.push(performance.now() - start);
            }
            providerReads += group.reads() - beforeRefresh - 1;
          }
          assert.equal(providerReads, 0, group.name + ' must reuse a warm result');
          times.sort((a, b) => a - b);
          revisits[group.name] = { samples: times.length, p95Ms: Math.round(times[Math.ceil(times.length * 0.95) - 1]), providerReads };
        }
        readDelayMs = 0;
      }
      const loadMore = codeupPage.getByRole('button', { name: 'Load more merge requests', exact: true });
      const platform = mergeRequests.locator('.yard-codeup-group').filter({ has: page.locator('summary').getByText('platform', { exact: true }) });
      const platformSummary = platform.locator(':scope > summary');
      const findRepository = (name: string) => platform.locator('.yard-codeup-repository').filter({ has: page.locator('summary').getByText(name, { exact: true }) });
      const yardFolder = findRepository('yard');
      const toolsFolder = findRepository('tools');
      await codeupPage.getByText('Research Studio', { exact: true }).waitFor();
      assert.ok(!(await mergeRequests.innerText()).includes(organizationId));
      assert.equal(await platform.locator('.yard-codeup-repository').count(), 2);
      assert.equal(await platformSummary.locator('small').innerText(), '4');
      await platformSummary.press('Space');
      await needReview.waitFor({ state: 'hidden' });
      await platformSummary.press('Enter');
      await needReview.waitFor();
      assert.equal(await yardFolder.getByRole('listitem').count(), 3);
      assert.equal(await toolsFolder.getByRole('listitem').count(), 1);
      await yardFolder.locator('summary').press('Space');
      await needReview.waitFor({ state: 'hidden' });
      await loadMore.click();
      await yardFolder.locator('summary').getByText('4', { exact: true }).waitFor();
      assert.equal(await platformSummary.locator('small').innerText(), '5');
      assert.equal(await yardFolder.getAttribute('open'), null);
      await yardFolder.locator('summary').press('Enter');
      await yardFolder.getByRole('button', { name: 'Preview file attachments', exact: true }).waitFor();
      await needReview.waitFor();
      await codeupPage.getByRole('button', { name: 'Merge request creator: All creators', exact: true }).click();
      const creatorPicker = codeupPage.getByRole('dialog', { name: 'Merge request creator', exact: true });
      const creatorSearch = creatorPicker.getByRole('searchbox', { name: 'Creator name' });
      await creatorPicker.getByRole('button', { name: 'All creators', pressed: true }).waitFor();
      assert.equal(await creatorSearch.evaluate(el => el === document.activeElement), true);
      await page.screenshot({ path: join(output, 'codeup-creator-dropdown.png') });
      await creatorSearch.fill('Wei');
      await creatorSearch.press('Enter');
      await creatorPicker.getByRole('button', { name: /Wei Li/ }).click();
      await codeupPage.getByText('No merge requests match this filter.', { exact: true }).waitFor();
      await selectStatus('Merged');
      await page.getByText('Ship the log viewer', { exact: true }).waitFor();
      assert.equal(await page.getByText('Close the old sidebar experiment', { exact: true }).count(), 0);
      await codeupPage.getByRole('button', { name: 'Merge request creator: Wei Li', exact: true }).click();
      await creatorPicker.getByRole('button', { name: 'All creators', exact: true }).click();
      await selectStatus('Closed');
      await page.getByText('Close the old sidebar experiment', { exact: true }).waitFor();
      assert.equal(await page.getByText('Ship the log viewer', { exact: true }).count(), 0);
      await selectStatus('Open');
      await openReview.click();
      await backToRequests.click();
      assert.equal(await statusFilter.getAttribute('aria-label'), 'Merge request status: Open');
      await selectStatus('Any status');
      await page.getByText('Already reviewed', { exact: true }).waitFor();
      const stateTag = (state: string) => mergeRequests.locator('.yard-codeup-state[data-state="' + state + '"]').first();
      const colors = [];
      for (const state of ['UNDER_REVIEW', 'TO_BE_MERGED', 'MERGED', 'CLOSED']) {
        await stateTag(state).waitFor();
        colors.push(await stateTag(state).evaluate(tag => getComputedStyle(tag).backgroundColor));
      }
      assert.equal(new Set(colors).size, 4, 'Statuses should have distinct backgrounds');
      assert.equal(await toolsFolder.locator('code[aria-label="Target branch: main"]').first().innerText(), 'main');
      const firstChange = openReview.locator('xpath=ancestor::li[contains(@class, "yard-codeup-change")][1]');
      assert.equal(await openReview.locator('.lucide-git-branch').count(), 1);
      assert.equal(await firstChange.getByRole('group', { name: 'Branches' }).locator('.lucide-git-branch').count(), 0);
      assert.equal(await firstChange.locator('.yard-codeup-change-byline > :first-child').innerText(), 'He Jun');
      const authorBox = await firstChange.getByText('He Jun', { exact: true }).boundingBox();
      const branchBox = await firstChange.getByRole('group', { name: 'Branches' }).boundingBox();
      const timeBox = await firstChange.locator('time').boundingBox();
      assert.ok(authorBox && branchBox && timeBox && authorBox.x < branchBox.x && branchBox.x < timeBox.x);
      await page.screenshot({ path: join(output, 'codeup-all-desktop.png') });
      await page.getByRole('button', { name: 'Needs my review', exact: true }).click();
      await needReview.waitFor();
      assert.equal(await page.getByText('Already reviewed', { exact: true }).count(), 0);
      checks.push('Codeup defaults to open requests by all authors, filters by organization member and status together, and appends later requests into collapsible repository folders');
      const providerUrl = 'https://codeup.aliyun.com/example-workspace/platform/yard/change/7';
      assert.equal(await mergeRequests.getByRole('link', { name: 'Open in Codeup: Make worktree search faster', exact: true }).getAttribute('href'), providerUrl);
      const changedFiles = requestDetails.getByRole('tab', { name: /^Files changed/ });
      const conversation = requestDetails.getByRole('tab', { name: /^Conversation/ });
      const commits = requestDetails.getByRole('tab', { name: /^Commits/ });
      const ci = requestDetails.getByRole('tab', { name: /^Checks/ });
      treeUnavailable = true;
      const readsBeforeDetail = patchReads;
      const comparesBeforeDetail = compareReads;
      const checksBeforeDetail = checkReads;
      const listRequestsBeforeDetail = codeupListRequests;
      await openReview.press('Enter');
      await requestDetails.getByRole('heading', { name: 'Make worktree search faster #7', exact: true }).waitFor();
      await codeupHeading.waitFor({ state: 'hidden' });
      await mergeRequests.waitFor({ state: 'hidden' });
      assert.equal(await page.getByRole('group', { name: 'Merge request filter', exact: true }).count(), 0);
      assert.equal(await codeupLink.getAttribute('aria-current'), 'page');
      assert.equal(await backToRequests.evaluate(el => document.activeElement === el), true);
      assert.equal(await requestDetails.getByRole('link', { name: 'Open in Codeup', exact: true }).getAttribute('href'), providerUrl);
      await requestDetails.getByRole('heading', { name: 'Summary', exact: true }).waitFor();
      await page.getByText('Reuse the worktree index across searches.').waitFor();
      await requestDetails.getByRole('img', { name: 'Approved', exact: true }).waitFor();
      await requestDetails.getByText('renamed projects', { exact: true }).waitFor();
      await requestDetails.getByText('src/worktree/search.ts:29', { exact: true }).waitFor();
      assert.equal(await requestDetails.getByText('Draft should not be published.').count(), 0);
      await page.getByText('1 unresolved', { exact: true }).waitFor();
      assert.equal(await conversation.getAttribute('aria-selected'), 'true');
      assert.equal(await changedFiles.getAttribute('aria-selected'), 'false');
      assert.equal(patchReads, readsBeforeDetail);
      assert.equal(compareReads, comparesBeforeDetail);
      assert.equal(checkReads, checksBeforeDetail);
      await page.screenshot({ path: join(output, 'codeup-conversation-desktop.png') });
      await changedFiles.click();
      const filesPanel = requestDetails.getByRole('tabpanel', { name: /^Files changed/ });
      await filesPanel.getByRole('alert').getByText('Could not reach Codeup. Try again.').waitFor();
      assert.equal(patchReads, readsBeforeDetail + 1);
      treeUnavailable = false;
      await filesPanel.getByRole('button', { name: 'Retry', exact: true }).click();
      const sourceFile = requestDetails.getByRole('region', { name: 'src/worktree/search.ts', exact: true });
      const addedLine = sourceFile.locator('[data-diff-line="added"]').getByText('const entries = index.get(root) ?? scanWorktree(root);', { exact: true });
      await addedLine.waitFor();
      await sourceFile.getByText('@@ -17,5 +17,6 @@', { exact: true }).waitFor();
      await requestDetails.getByText('2 files changed', { exact: true }).waitFor();
      assert.equal(patchReads, readsBeforeDetail + 2);
      assert.equal(compareReads, comparesBeforeDetail + 2);
      const changedTree = requestDetails.getByRole('navigation', { name: 'Changed files', exact: true });
      const treeFilter = changedTree.getByRole('searchbox', { name: 'Filter changed files' });
      const renamedPath = changedTree.getByRole('button', { name: worktreeTest, exact: true });
      const renamedFile = requestDetails.getByRole('region', { name: worktreeTest, exact: true });
      const diffHeader = renamedFile.getByRole('button');
      await page.screenshot({ path: join(output, 'codeup-diff-desktop.png') });
      await diffHeader.click();
      assert.equal(await diffHeader.getAttribute('aria-expanded'), 'false');
      await treeFilter.fill('renamed-projects');
      assert.equal(await changedTree.getByRole('button', { name: 'src/worktree/search.ts', exact: true }).count(), 0);
      await renamedPath.click();
      assert.equal(await diffHeader.getAttribute('aria-expanded'), 'true');
      assert.equal(await diffHeader.evaluate(el => document.activeElement === el), true);
      await requestDetails.getByRole('button', { name: 'Split', exact: true }).click();
      assert.equal(await sourceFile.locator('.yard-source-change-patch').getAttribute('data-split'), 'true');
      await treeFilter.fill('');
      await requestDetails.getByRole('button', { name: 'Unified', exact: true }).click();
      assert.deepEqual(await addedLine.locator('..').locator('.yard-source-diff-number').allTextContents(), ['', '20']);
      await changedFiles.press('Home');
      await addedLine.waitFor({ state: 'hidden' });
      assert.equal(await conversation.evaluate(el => document.activeElement === el), true);
      await conversation.press('ArrowRight');
      await requestDetails.getByText('Cache worktree search results', { exact: true }).waitFor();
      assert.equal(await commits.getAttribute('aria-selected'), 'true');
      await page.screenshot({ path: join(output, 'codeup-commits-desktop.png') });
      assert.equal(patchReads, readsBeforeDetail + 2);
      await ci.click();
      await requestDetails.getByText('Unit tests', { exact: true }).waitFor();
      assert.equal(checkReads, checksBeforeDetail + 1);
      await page.screenshot({ path: join(output, 'codeup-checks-desktop.png') });
      await changedFiles.click();
      await addedLine.waitFor();
      assert.equal(compareReads, comparesBeforeDetail + 2);
      await backToRequests.press('Enter');
      await openReview.waitFor();
      await requestDetails.waitFor({ state: 'hidden' });
      assert.equal(await openReview.evaluate(el => document.activeElement === el), true);
      assert.equal(await page.getByRole('button', { name: 'Needs my review', exact: true }).getAttribute('aria-pressed'), 'true');
      assert.equal(codeupListRequests, listRequestsBeforeDetail);
      await mergeRequests.getByRole('button', { name: 'Keep sidebar sections in sync', exact: true }).click();
      await requestDetails.getByText('This merge request is unavailable or your account cannot access it.').waitFor();
      assert.deepEqual((await (await fetch(app.url + '/api/codeup/status')).json()).state, 'connected');
      await backToRequests.click();
      checks.push('Codeup PR tabs render safe Markdown, published comments, commits, checks, and exact line diffs; comparison loads lazily with retry and file tree, line numbers and split mode work');
      await loadMore.click();
      const pageTwoRequest = mergeRequests.getByRole('button', { name: 'Preview file attachments', exact: true });
      await pageTwoRequest.click();
      await requestDetails.getByText('Show attachments in the preview pane.', { exact: true }).waitFor();
      await requestDetails.getByText('Remote image', { exact: true }).waitFor();
      assert.equal(await requestDetails.getByRole('link', { name: 'Unsafe link' }).count(), 0);
      assert.equal(await requestDetails.locator('img[src*="invalid.example"]').count(), 0);
      await backToRequests.click();
      await pageTwoRequest.waitFor();
      assert.equal(await pageTwoRequest.evaluate(el => document.activeElement === el), true);
      await needReview.waitFor();
      await page.getByRole('button', { name: 'Opened by me', exact: true }).click();
      await page.getByText('Add workspace health check', { exact: true }).waitFor();
      assert.equal(await needReview.count(), 0);
      checks.push('Codeup opens a dedicated request detail view and returns to the same filters, loaded results and focused row without a list request');
      checks.push('Codeup credential validation, sibling navigation, pending review and author filters, pagination and provider link');
      codeupRevoked = true;
      await page.getByRole('button', { name: 'Refresh merge requests', exact: true }).click();
      const codeupReconnect = page.getByRole('button', { name: 'Reconnect Codeup', exact: true });
      await codeupReconnect.click();
      await orgField.waitFor();
      assert.equal(await orgField.inputValue(), organizationId);
      codeupRevoked = false;
      await tokenField.fill(token);
      await codeupReconnect.click();
      await page.getByRole('button', { name: 'Open merge requests', exact: true }).click();
      await needReview.waitFor();

      await page.setViewportSize({ width: 390, height: 560 });
      await page.goto(app.url + '/codeup');
      await codeupHeading.waitFor();
      await needReview.waitFor();
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.locator('html[data-theme="dark"]').waitFor({ state: 'attached' });
      await codeupPage.getByRole('button', { name: 'Merge request creator: All creators', exact: true }).click();
      const mobilePicker = await creatorPicker.boundingBox();
      assert.ok(mobilePicker && mobilePicker.x >= 8 && mobilePicker.x + mobilePicker.width <= 382 && mobilePicker.y + mobilePicker.height <= 560);
      await page.screenshot({ path: join(output, 'codeup-creator-dropdown-mobile-dark.png') });
      await codeupHeading.click();
      await creatorPicker.waitFor({ state: 'hidden' });
      await page.emulateMedia({ colorScheme: 'light' });
      const narrowBranch = mergeRequests.getByText('user/chen/20261208_fix_keep_sidebar_sections_in_sync', { exact: true });
      await narrowBranch.waitFor();
      assert.equal(await narrowBranch.evaluate(el => el.scrollWidth > el.clientWidth), false);
      const narrowChange = narrowBranch.locator('xpath=ancestor::li[contains(@class, "yard-codeup-change")][1]');
      const narrowAuthor = await narrowChange.getByText('Chen Yun', { exact: true }).boundingBox();
      const narrowBranches = await narrowChange.getByRole('group', { name: 'Branches' }).boundingBox();
      assert.ok(narrowAuthor && narrowBranches && narrowBranches.y >= narrowAuthor.y + narrowAuthor.height);
      assert.equal(await codeupPage.evaluate(el => el.scrollWidth > el.clientWidth), false);
      await page.screenshot({ path: join(output, 'codeup-list-mobile.png') });
      await openReview.focus();
      const listTop = await codeupPage.evaluate(el => { el.scrollTop = 80; return el.scrollTop; });
      assert.ok(listTop > 0, 'Narrow fixture must scroll independently of the app shell');
      await openReview.press('Enter');
      await backToRequests.waitFor();
      assert.equal(await codeupPage.evaluate(el => el.scrollTop), 0);
      await changedFiles.click();
      await addedLine.waitFor();
      assert.equal(await codeupPage.evaluate(el => el.scrollWidth > el.clientWidth), false);
      await requestDetails.getByRole('button', { name: 'File tree', exact: true }).click();
      await changedTree.waitFor({ state: 'hidden' });
      await addedLine.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, 'codeup-diff-mobile.png') });
      await backToRequests.click();
      assert.equal(await codeupPage.evaluate(el => el.scrollTop), listTop);
      checks.push('Narrow Codeup details fit without horizontal scrolling and restore the list scroll position');
      await page.setViewportSize({ width: 390, height: 780 });
      await page.goto(app.url + '/feishu/tasks');
      await taskHeading.waitFor();
      await firstTask.waitFor();
      assert.equal(await page.getByRole('article', { name: 'Feishu tasks' }).evaluate(el => el.scrollWidth > el.clientWidth), false);
      await page.screenshot({ path: join(output, 'feishu-tasks-mobile.png') });
      await page.getByRole('button', { name: 'Documents', exact: true }).click();
      await officialSearch.click();
      await fullSearch.click();
      await search('项目交接');
      await page.getByRole('button', { name: '项目交接清单' }).waitFor();
      await page.screenshot({ path: join(output, 'feishu-search-mobile.png') });
      await previewDocument(docLink);
      await embed.contentFrame().getByRole('heading', { name: 'Release notes' }).waitFor();
      assert.equal(await page.getByRole('article', { name: 'Feishu documents' }).evaluate(el => el.scrollWidth > el.clientWidth), false);
      await page.screenshot({ path: join(output, 'feishu-documents-mobile.png') });
      await page.getByRole('button', { name: 'Back to results', exact: true }).click();
      await page.getByRole('button', { name: 'Use Feishu picker', exact: true }).click();
      await officialSearch.click();
      await selectorInput.fill('项目交接');
      await selectorResult.waitFor();
      assert.equal(await selectorDialog.evaluate(el => el.scrollWidth > el.clientWidth), false);
      assert.ok(await selectorDialog.evaluate(el => {
        const { left, right, top, bottom } = el.getBoundingClientRect();
        return Math.abs(left - (innerWidth - right)) < 2 && Math.abs(top - (innerHeight - bottom)) < 2;
      }));
      await page.screenshot({ path: join(output, 'feishu-selector-mobile.png') });
      await selectorResult.click();
      await embed.contentFrame().getByRole('heading', { name: 'Release notes' }).waitFor();
      checks.push('Official Selector and document body fit the mobile viewport');
      const beforeMobile = weekRequests.length;
      await page.goto(app.url + '/feishu');
      await heading.waitFor();
      await page.getByText('Calendar design review', { exact: true }).waitFor();
      assert.equal(await grid.count(), 0);
      assert.equal(weekRequests.length, beforeMobile, 'Narrow pages must not download the grid runtime');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.screenshot({ path: join(output, 'calendar-mobile.png') });
      await page.setViewportSize({ width: 320, height: 740 });
      assert.equal(await dates.evaluate(el => el.scrollWidth > el.clientWidth), false);
      assert.equal(await page.getByRole('article', { name: 'Feishu calendar' }).evaluate(el => el.scrollWidth > el.clientWidth), false);
      await page.setViewportSize({ width: 390, height: 780 });
      await page.getByRole('button', { name: 'Show sidebar', exact: true }).click();
      assert.equal(await page.title(), 'Agent Yard');
      await sidebar.getByText('Yard', { exact: true }).waitFor();
      await page.waitForFunction(() => Math.abs(document.querySelector('.yard-source-sidebar')?.getBoundingClientRect().left ?? 100) < 1);
      await page.screenshot({ path: join(output, 'sidebar-mobile.png') });
      await avatar.click();
      await page.getByRole('button', { name: 'Manage connection' }).click();
      const disconnect = page.getByRole('article', { name: 'Settings' }).getByRole('button', { name: 'Disconnect', exact: true });
      await disconnect.click();
      await page.getByRole('dialog', { name: 'Disconnect Feishu?' }).getByRole('button', { name: 'Disconnect' }).click();
      await connect.waitFor();
      await page.reload();
      await connect.waitFor();
      assert.equal(await link.count(), 0);
      assert.equal(await avatar.count(), 0);
      const codeupStatus = await (await fetch(app.url + '/api/codeup/status')).json();
      assert.equal(codeupStatus.state, 'connected');
      await page.setViewportSize(desktop);
      await page.goto(app.url + '/settings/codeup');
      await codeupLink.waitFor();
      await disconnect.click();
      await page.getByRole('dialog', { name: 'Disconnect Codeup?' }).getByRole('button', { name: 'Disconnect' }).click();
      await codeupConnect.waitFor();
      await page.reload();
      await codeupConnect.waitFor();
      assert.equal(await codeupLink.count(), 0);
      checks.push('Narrow calendars and review lists, reconnect and independent disconnect after reload');
      checks.push('Agent Yard desktop sidebar and page title, compact Yard label on mobile');
      await page.goto(app.url + '/settings/feishu');
      granted = scopesWithoutSelector;
      await signIn(connect, 'Allow', true);
      const deadline = Date.now() + 5000;
      let connected = false;
      while (!connected && Date.now() < deadline) {
        connected = (await (await fetch(app.url + '/api/feishu/status')).json()).state === 'connected';
        if (!connected) await delay(100);
      }
      assert.equal(connected, true, 'Feishu must connect without a Yard tab requesting results');
      await page.goto(app.url + '/settings/feishu');
      await updateAccess.waitFor();
      checks.push('Feishu completes on the server after the user leaves Yard and confirms in the verification tab');
      const beforeFallback = ticketReads;
      await page.goto(app.url + '/feishu/documents');
      await keyword.waitFor();
      assert.equal(await officialSearch.count(), 0);
      await search('项目交接');
      await page.getByRole('button', { name: '项目交接清单' }).waitFor();
      assert.equal(ticketReads, beforeFallback, 'No component authentication is needed for the ordinary search');
      await page.screenshot({ path: join(output, 'feishu-search-no-selector.png') });
      checks.push('Without Selector permission, the same Documents entry opens the API-backed search directly');
      assert.deepEqual(errors, []);
      const report = { ok: true, backend: useCli ? app.control.server?.userAgent : 'protocol fixture',
        desktopInstallMasked: Boolean(process.env.AGENTS_TEST_MASKED_APP), checks,
        ...(Object.keys(revisits).length ? { warmRevisits: revisits } : {}) };
      await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report));
    } catch (error) {
      await page.screenshot({ path: join(output, 'failure.png') });
      await writeFile(join(output, 'failure.txt'), await page.locator('body').ariaSnapshot());
      throw error;
    } finally { await browser.close(); }
  }
} finally {
  await app.close();
  await backend.close();
  await rm(root, { recursive: true, force: true });
}
