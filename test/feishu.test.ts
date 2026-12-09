import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import type { FeishuAuthorization } from '../lib/feishu.ts';
import { createFeishu, type FeishuConfiguration } from '../src/native/feishu.ts';

const app: FeishuConfiguration = { appId: 'cli_fixture', appSecret: 'synthetic-secret', organization: 'Fixture work' };
const calendarScopes = 'calendar:calendar:read calendar:calendar.event:read offline_access';
const taskScopes = 'calendar:calendar:read calendar:calendar.event:read task:task:read offline_access';
const allScopes = 'calendar:calendar:read calendar:calendar.event:read task:task:read drive:drive search:docs:read component:selector component:user_profile offline_access';
const today = Date.parse('2026-12-04T00:00:00Z');
const respond = (data: object) => Response.json({ code: 0, data });
const authorizePath = '/api/feishu/authorize';
const devicePath = '/oauth/v1/device_authorization';
const signIn = 'https://accounts.feishu.cn/oauth/v1/device/verify?user_code=TEST-CODE';
const deviceResponse = () => Response.json({ device_code: 'private-device-code', verification_uri_complete: signIn, expires_in: 240, interval: 5 });

function gate() {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  return { pending, release };
}

async function savedConnection(dataDir: string) {
  await writeFile(join(dataDir, 'feishu-connection.json'), JSON.stringify({
    appId: app.appId, account: { name: 'Fixture' }, tasks: true,
    token: { access: 'fixture-old', expiresAt: today + 3_600_000, refresh: 'fixture-refresh' },
  }), { mode: 0o600 });
}

async function fixture(dataDir: string, configuration: FeishuConfiguration | undefined, fetch: typeof globalThis.fetch, now: () => number, frameUrl?: string) {
  const feishu = await createFeishu({ dataDir, configuration, fetch, now });
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://local');
    void feishu.handle(request, response, url, url.pathname, frameUrl);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const call = (path: string, init?: RequestInit) => globalThis.fetch(origin + path, { redirect: 'manual', ...init });
  const authorize = () => call(authorizePath, { method: 'POST', headers: { Origin: origin } });
  const poll = (id: string) => call(authorizePath + '/poll', { method: 'POST', headers: { Origin: origin, 'X-Yard-Feishu-Attempt': id } });
  const cancel = (id: string) => call(authorizePath, { method: 'DELETE', headers: { Origin: origin, 'X-Yard-Feishu-Attempt': id } });
  return { origin, call, authorize, poll, cancel, async close() {
    await feishu.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  } };
}

test('Feishu is disabled without deployment configuration and does not read the provider', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yard-feishu-unit-'));
  const yard = await fixture(dataDir, undefined, async () => { assert.fail('Unexpected provider request'); }, () => today);
  try {
    assert.deepEqual(await (await yard.call('/api/feishu/status')).json(), { state: 'unconfigured' });
    assert.equal((await yard.call('/api/feishu/authorize', { method: 'POST', headers: { Origin: yard.origin } })).status, 409);
  } finally { await yard.close(); await rm(dataDir, { recursive: true, force: true }); }
});

test('Feishu full search respects the granted user scopes and returns visible documents and wiki entries', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yard-feishu-search-test-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const searchScopes = 'calendar:calendar:read calendar:calendar.event:read search:docs:read offline_access';
  const token = 'private-search-token', cursor = 'page+2/=';
  let now = today, asked = '', approve = false, searchCalls = 0, recentCalls = 0, rejectSearch = false;
  const provider: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === devicePath) {
      asked = new URLSearchParams(String(init?.body)).get('scope')!;
      return deviceResponse();
    }
    if (url.pathname === '/oauth/v3/token') {
      return Response.json({ scope: approve ? searchScopes : calendarScopes, access_token: token, expires_in: 7200 });
    }
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + token);
    if (url.pathname.endsWith('/user_info')) return respond({ name: 'Search fixture' });
    assert.equal(url.href, 'https://open.feishu.cn/open-apis/search/v2/doc_wiki/search');
    assert.equal(init?.method, 'POST');
    const body = JSON.parse(String(init?.body));
    if (body.query === '') {
      recentCalls++;
      const end = now / 1000;
      const recent = { open_time: { start: end - 30 * 86_400, end }, sort_type: 'OPEN_TIME' };
      assert.deepEqual(body, { query: '', page_size: 20, doc_filter: { doc_types: ['DOCX', 'DOC'], ...recent },
        wiki_filter: { doc_types: ['DOCX', 'DOC', 'WIKI'], ...recent } });
      return respond({ res_units: [
        { title: 'Recently opened Wiki', result_meta: { url: 'https://example.feishu.cn/wiki/Recent' } },
        { title: 'Recently opened doc', result_meta: { url: 'https://example.feishu.cn/docx/Recent' } },
      ], has_more: true, page_token: cursor });
    }
    assert.deepEqual(body, { query: '周报', page_size: 20, doc_filter: { doc_types: ['DOCX', 'DOC'] },
      wiki_filter: { doc_types: ['DOCX', 'DOC', 'WIKI'] }, ...(searchCalls++ === 1 ? { page_token: cursor } : {}) });
    if (rejectSearch) return Response.json({ code: 99991672 }, { status: 403 });
    return body.page_token ? respond({ res_units: [{ title: 'Legacy doc', result_meta: { url: 'https://example.feishu.cn/docs/Old' } }], has_more: false })
      : respond({ res_units: [
        { title_highlighted: '<h>周报</h>模板', summary_highlighted: '<hb>内容</hb>示例', result_meta: { url: 'https://example.feishu.cn/docx/Example?data=ignored' } },
        { title: 'Wiki', result_meta: { url: 'https://example.feishu.cn/wiki/Wiki' } },
        { title: 'Duplicate', result_meta: { url: 'https://example.feishu.cn/docx/Example' } },
        { title: 'External', result_meta: { url: 'https://bad.example/docx/Example' } },
      ], has_more: true, page_token: cursor });
  };
  const yard = await fixture(dataDir, app, provider, () => now, 'http://feishu-preview.localhost:5432/preview');
  t.after(() => yard.close());
  const status = () => yard.call('/api/feishu/status').then(response => response.json());
  const find = (query: string, page?: string) => yard.call('/api/feishu/document-search?' + new URLSearchParams({ q: query, ...(page ? { pageToken: page } : {}) }));
  const recent = () => yard.call('/api/feishu/document-recent');
  async function authorize() {
    const { id } = await (await yard.authorize()).json() as FeishuAuthorization;
    now += 5000;
    return (await yard.poll(id)).json();
  }
  assert.deepEqual(await authorize(), { state: 'connected' });
  assert.deepEqual(await (await find('周报')).json(), { error: 'search-permissions' });
  assert.deepEqual(await (await recent()).json(), { error: 'search-permissions' });
  assert.equal(recentCalls, 0);
  assert.equal(asked, allScopes);
  assert.equal((await status()).state, 'connected');
  approve = true;
  assert.deepEqual(await authorize(), { state: 'connected' });
  assert.equal((await status()).account.documentSearchAccess, true);
  assert.equal((await status()).account.documentAccess, undefined);
  const opened = await recent();
  assert.equal(opened.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await opened.json(), { items: [
    { title: 'Recently opened Wiki', url: 'https://example.feishu.cn/wiki/Recent' },
    { title: 'Recently opened doc', url: 'https://example.feishu.cn/docx/Recent' },
  ] });
  assert.equal(recentCalls, 1);
  assert.equal((await find('文'.repeat(31))).status, 400);
  assert.equal((await find(' ')).status, 400);
  assert.equal((await find('周报', 'invalid cursor')).status, 400);
  assert.equal(searchCalls, 0);
  const first = await find(' 周报 ');
  assert.equal(first.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await first.json(), { items: [
    { title: '周报模板', snippet: '内容示例', url: 'https://example.feishu.cn/docx/Example' },
    { title: 'Wiki', url: 'https://example.feishu.cn/wiki/Wiki' },
  ], nextPageToken: cursor });
  const second = await (await find('周报', cursor)).json();
  assert.deepEqual(second, { items: [{ title: 'Legacy doc', url: 'https://example.feishu.cn/docs/Old' }] });
  rejectSearch = true;
  assert.deepEqual(await (await find('周报')).json(), { error: 'search-permissions' });
  assert.equal((await status()).state, 'connected');
});

test('A single Feishu approval grants all components and signs only the isolated preview URL', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yard-feishu-document-test-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const frameUrl = 'http://feishu-preview.localhost:5432/preview';
  let requested = '', granted = taskScopes, ticketCalls = 0, denyTicket = false, rejectScopes = false;
  let now = today, expectedAccess = '';
  const provider: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(init?.redirect, 'error');
    if (url.pathname === devicePath) {
      requested = new URLSearchParams(String(init?.body)).get('scope')!;
      if (rejectScopes) return Response.json({ error: 'invalid_scope' }, { status: 400 });
      return deviceResponse();
    }
    if (url.pathname === '/oauth/v3/token') {
      const body = new URLSearchParams(String(init?.body));
      if (body.get('grant_type') === 'refresh_token') {
        assert.equal(body.get('scope'), allScopes);
        assert.equal(body.get('refresh_token'), 'private-refresh');
        expectedAccess = 'narrow-access';
        return Response.json({ scope: allScopes, access_token: expectedAccess, expires_in: 120, refresh_token: 'private-refresh' });
      }
      expectedAccess = 'private-access';
      return Response.json({ scope: granted === allScopes ? granted + ' task:task:write' : granted,
        access_token: expectedAccess, expires_in: 120, refresh_token: 'private-refresh' });
    }
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + expectedAccess);
    if (url.pathname.endsWith('/user_info')) return respond({ name: 'Document reader', open_id: 'ou_test_user' });
    assert.equal(url.href, 'https://open.feishu.cn/open-apis/jssdk/ticket/get');
    assert.equal(init?.method, 'POST');
    ticketCalls++;
    return denyTicket ? Response.json({ code: 99991672 }, { status: 403 }) : respond({ ticket: 'secret-ticket', expire_in: 7200 });
  };
  const yard = await fixture(dataDir, app, provider, () => now, frameUrl);
  t.after(() => yard.close());
  const status = async () => (await yard.call('/api/feishu/status')).json();
  const authorize = async () => {
    const { id } = await (await yard.authorize()).json() as FeishuAuthorization;
    now += 5000;
    return (await yard.poll(id)).json();
  };
  const preview = (link: string, origin = yard.origin) => yard.call('/api/feishu/document-preview', {
    method: 'POST', headers: { Origin: origin, 'X-Yard-Feishu-Document': link, 'X-Yard-Feishu-Frame': 'https://example.com' },
  });
  const component = (kind: string, member?: string, origin = yard.origin) => yard.call('/api/feishu/web-component?kind=' + kind, {
    method: 'POST', headers: { Origin: origin, ...(member ? { 'X-Yard-Feishu-Member': member } : {}) },
  });
  assert.deepEqual(await authorize(), { state: 'connected' });
  assert.equal(requested, allScopes);
  const link = 'https://workspace.feishu.cn/docx/FakePreview/#anchor';
  assert.deepEqual(await (await preview(link)).json(), { error: 'document-permissions' });
  assert.deepEqual(await (await component('selector')).json(), { error: 'selector-permissions' });
  assert.deepEqual(await (await component('profile')).json(), { error: 'profile-permissions' });
  assert.equal((await component('profile', 'https://bad.example')).status, 400);
  assert.equal((await component('arbitrary')).status, 400);
  assert.equal((await component('selector', 'ou_someone')).status, 400);
  assert.equal((await component('selector', undefined, 'https://outside.example')).status, 403);
  rejectScopes = true;
  assert.deepEqual(await (await yard.authorize()).json(), { error: 'permissions' });
  rejectScopes = false;
  granted = calendarScopes;
  assert.deepEqual(await authorize(), { error: 'task-permissions' });
  assert.deepEqual(await status(), { state: 'connected', account: { name: 'Document reader', organization: 'Fixture work', taskAccess: true } });
  for (const invalid of ['https://feishu.cn.bad.test/docx/Test', 'http://workspace.feishu.cn/docx/Test',
    'https://user@workspace.feishu.cn/docx/Test', 'https://workspace.feishu.cn:8443/docx/Test', 'https://workspace.feishu.cn/sheets/Test',
    'https://workspace.feishu.cn/docx/%3Cscript%3E', 'https://workspace.feishu.cn/docx/Test/other']) {
    assert.equal((await preview(invalid)).status, 400);
  }
  assert.equal((await preview(link, 'https://untrusted.example')).status, 403);
  assert.equal(ticketCalls, 0);
  granted = allScopes;
  assert.deepEqual(await authorize(), { state: 'connected' });
  assert.deepEqual(await status(), { state: 'connected', account: { name: 'Document reader', organization: 'Fixture work',
    taskAccess: true, documentAccess: true, documentSearchAccess: true, selectorAccess: true, memberProfileAccess: true } });
  now += 90_000;
  const response = await preview(link);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const value = await response.json();
  const { nonceStr, timestamp } = value.auth;
  assert.match(nonceStr, /^[a-zA-Z0-9]+$/);
  assert.equal(timestamp, now);
  assert.deepEqual(value, { src: 'https://workspace.feishu.cn/docx/FakePreview', auth: { url: frameUrl, openId: 'ou_test_user',
    appId: app.appId, jsApiList: ['DocsComponent'], nonceStr, timestamp, signature: createHash('sha1')
      .update('jsapi_ticket=secret-ticket&noncestr=' + nonceStr + '&timestamp=' + timestamp + '&url=' + frameUrl).digest('hex') } });
  const reopened = await fixture(dataDir, app, provider, () => now, frameUrl);
  t.after(() => reopened.close());
  assert.equal((await (await reopened.call('/api/feishu/status')).json()).account.documentAccess, true);
  const second = await (await preview('https://workspace.feishu.cn/wiki/NodeToken')).json();
  assert.equal(second.src, 'https://workspace.feishu.cn/wiki/NodeToken');
  assert.notEqual(second.auth.signature, value.auth.signature);
  const selector = await (await component('selector')).json();
  assert.deepEqual(selector.auth.jsApiList, ['selector']);
  assert.equal(selector.auth.url, frameUrl);
  assert.equal(selector.auth.openId, 'ou_test_user');
  assert.equal(selector.member, undefined);
  assert.doesNotMatch(JSON.stringify(selector), /secret-ticket|narrow-access|private-refresh/);
  const profile = await (await component('profile')).json();
  assert.deepEqual(profile.auth.jsApiList, ['user_profile']);
  assert.equal(profile.member, 'ou_test_user');
  const owner = await (await component('profile', 'ou_document_owner')).json();
  assert.equal(owner.member, 'ou_document_owner');
  assert.equal(owner.auth.openId, 'ou_test_user');
  assert.notEqual(owner.auth.signature, profile.auth.signature);
  denyTicket = true;
  assert.deepEqual(await (await preview(link)).json(), { error: 'document-permissions' });
  assert.equal((await status()).state, 'connected');
});

test('Feishu device authorization logs only the failed stage and safe diagnostics', async t => {
  const token = () => Response.json({ scope: calendarScopes, access_token: 'fixture-access', expires_in: 120 });
  const profile = () => respond({ name: 'Private profile name' });
  const cases = [
    { label: 'device grant rejected', token: () => Response.json({ code: 20050, error: 'server_error',
      error_description: 'private provider response referencing fixture-code' }, { status: 500, headers: { 'X-Tt-Logid': 'fixture-trace-54321' } }),
      diagnostic: { stage: 'device-token', kind: 'unavailable', httpStatus: 500, providerCode: 20050, providerRequestId: 'fixture-trace-54321' } },
    { label: 'token request timed out', token: () => { throw new DOMException('private upstream error', 'TimeoutError'); },
      diagnostic: { stage: 'device-token', kind: 'unavailable', reason: 'timeout' } },
    { label: 'unreadable profile', profile: () => new Response('private upstream body', { status: 502 }),
      diagnostic: { stage: 'profile', kind: 'unavailable', httpStatus: 502, reason: 'unreadable-response' } },
    { label: 'missing profile name', profile: () => respond({ open_id: 'private-id' }),
      diagnostic: { stage: 'profile', kind: 'unavailable', reason: 'missing-profile-name' } },
    { label: 'storage failed', diagnostic: { stage: 'storage', kind: 'unavailable' } },
  ];
  for (const scenario of cases) await t.test(scenario.label, async subtest => {
    const warn = subtest.mock.method(console, 'warn', () => {});
    const dataDir = await mkdtemp(join(tmpdir(), 'yard-feishu-unit-'));
    const connection = join(dataDir, 'feishu-connection.json');
    if (scenario.diagnostic.stage === 'storage') await mkdir(connection);
    let now = today;
    const yard = await fixture(dataDir, app, async input => String(input).endsWith(devicePath) ? deviceResponse()
      : String(input).endsWith('/oauth/v3/token') ? (scenario.token ?? token)() : (scenario.profile ?? profile)(), () => now);
    try {
      const { id, retryAfterMs } = await (await yard.authorize()).json() as FeishuAuthorization;
      now += retryAfterMs;
      const failed = await yard.poll(id);
      assert.equal(failed.status, 502);
      assert.deepEqual(await failed.json(), { error: 'unavailable' });
      assert.deepEqual(warn.mock.calls.map(call => [call.arguments[0], JSON.parse(String(call.arguments[1]))]),
        [['[feishu] authorization failed', scenario.diagnostic]]);
      assert.deepEqual(await (await yard.call('/api/feishu/status')).json(), { state: 'disconnected' });
    } finally { await yard.close(); await rm(dataDir, { recursive: true, force: true }); }
  });
});

test('Feishu polls a separate verification tab, narrows grants, and keeps sensitive data server-side', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yard-feishu-unit-'));
  let now = today, polls = 0, refreshes = 0, narrowing = 0, starts = 0;
  let revoke = false;
  const provider: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    assert.equal(init?.redirect, 'error');
    if (url.href === 'https://accounts.feishu.cn' + devicePath) {
      starts++;
      assert.equal(headers.get('authorization'), 'Basic ' + Buffer.from(app.appId + ':' + app.appSecret).toString('base64'));
      assert.equal(headers.get('content-type'), 'application/x-www-form-urlencoded');
      assert.deepEqual(Object.fromEntries(new URLSearchParams(String(init?.body))), { client_id: app.appId, scope: allScopes });
      return deviceResponse();
    }
    if (url.href === 'https://accounts.feishu.cn/oauth/v3/token') {
      assert.equal(headers.get('content-type'), 'application/x-www-form-urlencoded');
      const body = new URLSearchParams(String(init?.body));
      assert.equal(body.get('client_secret'), app.appSecret);
      assert.equal(body.get('client_id'), app.appId);
      if (body.get('grant_type') === 'urn:ietf:params:oauth:grant-type:device_code') {
        assert.equal(body.get('device_code'), 'private-device-code');
        assert.equal(body.has('redirect_uri'), false);
        assert.equal(body.has('code_verifier'), false);
        assert.equal(body.has('scope'), false);
        if (++polls === 1) return Response.json({ error: 'authorization_pending', code: 20094 }, { status: 400 });
        if (polls === 2) return Response.json({ error: 'slow_down' }, { status: 400 });
        return Response.json({ code: 0, scope: calendarScopes + ' drive:drive:readonly', access_token: 'private-broad-access', expires_in: 120,
          refresh_token: 'private-broad-refresh' });
      }
      assert.equal(body.get('grant_type'), 'refresh_token');
      assert.equal(body.get('scope'), calendarScopes);
      if (body.get('refresh_token') === 'private-broad-refresh') {
        narrowing++;
        return Response.json({ code: 0, scope: calendarScopes, access_token: 'fixture-first', expires_in: 120,
          refresh_token: 'private-refresh-0', refresh_token_expires_in: 600 });
      }
      assert.equal(body.get('refresh_token'), 'private-refresh-' + refreshes++);
      if (revoke) return Response.json({ code: 20064, msg: 'Do not show provider contents' }, { status: 400 });
      return Response.json({ code: 0, scope: calendarScopes, access_token: 'fixture-second', expires_in: 120,
        refresh_token: 'private-refresh-1', refresh_token_expires_in: 600 });
    }
    if (url.pathname.endsWith('/user_info')) {
      assert.equal(headers.get('authorization'), 'Bearer fixture-first');
      return respond({ name: 'Fixture User', tenant_key: 'hidden', avatar_url: 'https://images.feishucdn.com/avatar.webp' });
    }
    if (url.hostname === 'images.feishucdn.com') {
      assert.equal(headers.has('authorization'), false);
      return new Response('synthetic-image', { headers: { 'Content-Type': 'image/webp' } });
    }
    assert.equal(headers.get('authorization'), 'Bearer fixture-second');
    if (url.pathname.endsWith('/primary')) {
      assert.equal(init?.method, 'POST');
      return respond({ calendars: [{ calendar: { calendar_id: 'fixture@calendar' } }] });
    }
    assert.equal(url.pathname, '/open-apis/calendar/v4/calendars/fixture%40calendar/events/instance_view');
    assert.equal(url.searchParams.get('start_time'), String(today / 1000));
    assert.equal(url.searchParams.get('end_time'), String(today / 1000 + 86_400));
    return respond({ items: [
      { event_id: 'one', summary: 'Review', start_time: { timestamp: String(today / 1000 + 3600) },
        end_time: { timestamp: String(today / 1000 + 7200) }, app_link: 'https://applink.feishu.cn/client/calendar/event' },
      { event_id: 'all-day', description: 'Private notes', start_time: { date: '2026-12-04' },
        end_time: { date: '2026-12-05' }, app_link: 'https://not-feishu.example/anything' },
      { event_id: 'canceled', status: 'cancelled', start_time: { date: '2026-12-04' }, end_time: { date: '2026-12-05' } },
    ] });
  };
  const yard = await fixture(dataDir, app, provider, () => now);
  const status = async () => (await yard.call('/api/feishu/status')).json();
  const agenda = '/api/feishu/agenda?start=' + today / 1000 + '&end=' + (today / 1000 + 86_400);
  const filename = join(dataDir, 'feishu-connection.json');
  try {
    assert.deepEqual(await status(), { state: 'disconnected' });
    assert.equal((await yard.call(authorizePath, { method: 'POST', headers: { Origin: 'https://outside.example' } })).status, 403);
    assert.equal(starts, 0);
    const auth = await yard.authorize();
    assert.equal(auth.status, 200);
    assert.equal(auth.headers.get('set-cookie'), null);
    assert.equal(auth.headers.get('cache-control'), 'no-store');
    const grant = await auth.json() as FeishuAuthorization;
    assert.deepEqual(grant, { id: grant.id, url: signIn, retryAfterMs: 5000 });
    assert.match(grant.id, /^[a-zA-Z0-9_-]{43}$/);
    assert.equal((await yard.poll('wrong-id')).status, 409);
    assert.equal((await yard.call(authorizePath + '/poll', { method: 'POST', headers: { 'X-Yard-Feishu-Attempt': grant.id } })).status, 403);
    assert.deepEqual(await (await yard.poll(grant.id)).json(), { state: 'pending', retryAfterMs: 5000 });
    assert.equal(polls, 0);
    now += 5000;
    assert.deepEqual(await (await yard.poll(grant.id)).json(), { state: 'pending', retryAfterMs: 5000 });
    now += 5000;
    assert.deepEqual(await (await yard.poll(grant.id)).json(), { state: 'pending', retryAfterMs: 10000 });
    now += 10000;
    const authorized = await yard.poll(grant.id);
    assert.equal(authorized.status, 200);
    assert.deepEqual(await authorized.json(), { state: 'connected' });
    assert.deepEqual(await (await yard.poll(grant.id)).json(), { state: 'connected' });
    assert.equal(polls, 3);
    assert.equal(narrowing, 1);
    const account = { name: 'Fixture User', organization: app.organization, avatarUrl: '/api/feishu/avatar' };
    assert.deepEqual(await status(), { state: 'connected', account });
    assert.equal((await stat(filename)).mode & 0o777, 0o600);
    assert.equal((await yard.call('/api/feishu/avatar')).headers.get('content-type'), 'image/webp');
    assert.equal((await yard.call('/api/feishu/agenda?start=1&end=4')).status, 400);
    now += 100_000;
    const [first, second] = await Promise.all([yard.call(agenda), yard.call(agenda)]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    const rows = await first.json();
    assert.deepEqual(rows, await second.json());
    assert.deepEqual(rows.events, [
      { id: 'one', title: 'Review', start: today + 3_600_000, end: today + 7_200_000, url: 'https://applink.feishu.cn/client/calendar/event' },
      { id: 'all-day', title: 'Busy', start: '2026-12-04', end: '2026-12-05' },
    ]);
    assert.equal(refreshes, 1);
    const persisted = await readFile(filename, 'utf8');
    assert.match(persisted, /private-refresh-1/);
    assert.doesNotMatch(persisted, /private-refresh-0|private-broad-|private-device-code|synthetic-secret|hidden/);
    const restarted = await fixture(dataDir, app, provider, () => now);
    try { assert.deepEqual(await (await restarted.call('/api/feishu/status')).json(), { state: 'connected', account }); }
    finally { await restarted.close(); }
    now += 110_000;
    revoke = true;
    const expired = await yard.call(agenda);
    assert.equal(expired.status, 409);
    assert.deepEqual(await expired.json(), { error: 'reconnect' });
    assert.deepEqual(await status(), { state: 'reconnect', account });
    assert.doesNotMatch(await readFile(filename, 'utf8'), /private-refresh|fixture-second/);
    const disconnected = await yard.call('/api/feishu/connection', { method: 'DELETE', headers: { Origin: yard.origin } });
    assert.deepEqual(await disconnected.json(), { state: 'disconnected' });
    await assert.rejects(stat(filename), { code: 'ENOENT' });
  } finally { await yard.close(); await rm(dataDir, { recursive: true, force: true }); }
});

test('Feishu authorization can be canceled, denied or expired without a connection', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yard-feishu-unit-'));
  let now = today;
  let polls = 0;
  const yard = await fixture(dataDir, app, async input => {
    if (String(input).endsWith(devicePath)) return deviceResponse();
    assert.equal(String(input), 'https://accounts.feishu.cn/oauth/v3/token');
    polls++;
    return Response.json({ error: 'access_denied' }, { status: 400 });
  }, () => now);
  try {
    const start = async () => (await (await yard.authorize()).json() as FeishuAuthorization).id;
    const canceled = await start();
    assert.equal((await yard.cancel(canceled)).status, 200);
    assert.deepEqual(await (await yard.poll(canceled)).json(), { error: 'expired' });
    const expired = await start();
    now += 240_000;
    assert.deepEqual(await (await yard.poll(expired)).json(), { error: 'expired' });
    assert.equal(polls, 0);
    const denied = await start();
    now += 5000;
    assert.deepEqual(await (await yard.poll(denied)).json(), { error: 'denied' });
    assert.equal(polls, 1);
    assert.deepEqual(await (await yard.call('/api/feishu/status')).json(), { state: 'disconnected' });
  } finally { await yard.close(); await rm(dataDir, { recursive: true, force: true }); }
});

test('Yard completes authorization without a settings page and still cancels scheduled polls', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yard-feishu-background-'));
  let polls = 0;
  const yard = await fixture(dataDir, app, async input => {
    const path = new URL(String(input)).pathname;
    if (path === devicePath) return Response.json({
      device_code: 'private-device-code', verification_uri_complete: signIn, expires_in: 240, interval: 1,
    });
    if (path === '/oauth/v3/token') {
      polls++;
      return Response.json({ scope: calendarScopes, access_token: 'background-access', expires_in: 7200 });
    }
    assert.equal(path, '/open-apis/authen/v1/user_info');
    return respond({ name: 'Background Fixture' });
  }, Date.now);
  try {
    const canceled = await (await yard.authorize()).json() as FeishuAuthorization;
    assert.equal((await yard.cancel(canceled.id)).status, 200);
    await delay(1100);
    assert.equal(polls, 0);

    const started = await (await yard.authorize()).json() as FeishuAuthorization;
    const deadline = Date.now() + 5000;
    let state: string | undefined;
    // Reopening Yard reads only the connection. No browser calls the poll endpoint.
    while (Date.now() < deadline) {
      state = (await (await yard.call('/api/feishu/status')).json()).state;
      if (state === 'connected') break;
      await delay(100);
    }
    assert.equal(state, 'connected');
    assert.equal(polls, 1);
    assert.deepEqual(await (await yard.poll(started.id)).json(), { state: 'connected' });
    assert.equal(polls, 1);
  } finally { await yard.close(); await rm(dataDir, { recursive: true, force: true }); }
});

test('Feishu task access follows the grant, survives refresh, and does not interrupt calendar access when denied', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yard-feishu-task-test-'));
  let now = today, allowTasks = false, denyList = false;
  let requestedScope = '', access = '', sequence = 0, taskCalls = 0;
  const refreshScopes: string[] = [];
  const cursor = 'page+2/=';
  const provider: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(init?.redirect, 'error');
    const token = (scope: string, usable = true) => {
      const value = 'fixture-access-' + ++sequence;
      if (usable) access = value;
      return Response.json({ scope, access_token: value, expires_in: 120,
        refresh_token: 'fixture-refresh-' + sequence, refresh_token_expires_in: 86400 });
    };
    if (url.pathname === devicePath) {
      requestedScope = new URLSearchParams(String(init?.body)).get('scope')!;
      return deviceResponse();
    }
    if (url.pathname === '/oauth/v3/token') {
      const body = new URLSearchParams(String(init?.body));
      if (body.get('grant_type') === 'refresh_token') {
        const scope = body.get('scope')!;
        refreshScopes.push(scope);
        return token(scope);
      }
      // The device grant can include access approved for this app in the past.
      assert.equal(requestedScope, allScopes);
      return allowTasks ? token(taskScopes + ' task:task:write', false) : token(calendarScopes + ' task:task:write', false);
    }
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + access);
    if (url.pathname.endsWith('/user_info')) return respond({ name: 'Task Fixture' });
    if (url.pathname.endsWith('/primary')) return respond({ calendars: [{ calendar: { calendar_id: 'calendar-fixture' } }] });
    if (url.pathname.endsWith('/instance_view')) return respond({ items: [] });
    assert.equal(url.pathname, '/open-apis/task/v2/tasks');
    assert.equal(url.searchParams.get('type'), 'my_tasks');
    assert.equal(url.searchParams.get('completed'), 'false');
    assert.equal(url.searchParams.get('page_size'), '50');
    taskCalls++;
    if (denyList) return Response.json({ code: 99991672 }, { status: 403 });
    if (url.searchParams.has('page_token')) {
      assert.equal(url.searchParams.get('page_token'), cursor);
      return respond({ items: [{ guid: 'second-page', summary: 'Read test notes' }], has_more: false });
    }
    return respond({ has_more: true, page_token: cursor, items: [
      { guid: 'first-task', summary: 'Review results', description: 'Check the fixture outputs.', due: { timestamp: String(today), is_all_day: true },
        url: 'https://example.feishu.cn/task/detail/example?guid=first-task', members: [{ id: 'not-exposed' }] },
      { guid: 'second-task', summary: 'Check the build', due: { timestamp: String(today + 3600000) }, url: 'https://feishu.cn.example.com/fake' },
      { guid: 'done-task', summary: 'Old task', completed_at: String(today) },
      { guid: 'first-task', summary: 'Duplicate' },
    ] });
  };
  const yard = await fixture(dataDir, app, provider, () => now);
  const agenda = '/api/feishu/agenda?start=' + today / 1000 + '&end=' + (today / 1000 + 86400);
  const tasks = '/api/feishu/tasks';
  async function authorize() {
    const { id } = await (await yard.authorize()).json() as FeishuAuthorization;
    now += 5000;
    return yard.poll(id);
  }
  try {
    assert.equal((await yard.call(tasks)).status, 409);
    assert.deepEqual(await (await authorize()).json(), { state: 'connected' });
    assert.deepEqual(refreshScopes, [calendarScopes]);
    assert.deepEqual(await (await yard.call(tasks)).json(), { error: 'task-permissions' });
    assert.equal(taskCalls, 0);
    assert.equal((await yard.call(agenda)).status, 200);
    assert.equal((await (await yard.call('/api/feishu/status')).json()).account.taskAccess, undefined);
    allowTasks = true;
    assert.deepEqual(await (await authorize()).json(), { state: 'connected' });
    assert.equal((await yard.call(tasks + '?pageToken=')).status, 400);
    now += 100_000;
    const [list, calendar] = await Promise.all([yard.call(tasks), yard.call(agenda)]);
    assert.deepEqual(await list.json(), { items: [
      { id: 'first-task', title: 'Review results', description: 'Check the fixture outputs.', due: '2026-12-04',
        url: 'https://example.feishu.cn/task/detail/example?guid=first-task' },
      { id: 'second-task', title: 'Check the build', description: '', due: today + 3600000, url: 'https://applink.feishu.cn/client/todo/detail?guid=second-task' },
    ], nextPageToken: cursor });
    assert.equal(list.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await calendar.json(), { events: [] });
    assert.deepEqual(refreshScopes, [calendarScopes, taskScopes, taskScopes]);
    const reopened = await fixture(dataDir, app, provider, () => now);
    try {
      assert.equal((await (await reopened.call('/api/feishu/status')).json()).account.taskAccess, true);
      const nextPage = await reopened.call(tasks + '?' + new URLSearchParams({ pageToken: cursor }));
      assert.equal((await nextPage.json()).items[0].id, 'second-page');
      denyList = true;
      assert.deepEqual(await (await reopened.call(tasks)).json(), { error: 'task-permissions' });
      assert.equal((await reopened.call(agenda)).status, 200);
    } finally { await reopened.close(); }
  } finally { await yard.close(); await rm(dataDir, { recursive: true, force: true }); }
});

test('Feishu reads run independently and cache only successful results for the current binding and query', { timeout: 8000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yard-feishu-reads-'));
  await savedConnection(dataDir);
  let now = today, primaryCalls = 0, eventCalls = 0, taskCalls = 0, invalidCalendar = false, denyTasks = false;
  const calendarEntered = gate(), calendarAnswer = gate(), lateTaskEntered = gate(), lateTaskAnswer = gate();
  const yard = await fixture(dataDir, app, async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/primary')) {
      if (++primaryCalls === 1) {
        calendarEntered.release();
        await calendarAnswer.pending;
      }
      return respond({ calendars: [{ calendar: { calendar_id: 'fixture-calendar-' + primaryCalls } }] });
    }
    if (url.pathname.endsWith('/instance_view')) {
      eventCalls++;
      if (invalidCalendar && url.pathname.includes('/fixture-calendar-1/')) return Response.json({ code: 191001 });
      return respond({ items: [] });
    }
    assert.equal(url.pathname, '/open-apis/task/v2/tasks');
    taskCalls++;
    if (denyTasks) return Response.json({ code: 99991672 }, { status: 403 });
    if (url.searchParams.get('page_token') === 'late-task') {
      lateTaskEntered.release();
      await lateTaskAnswer.pending;
    }
    return respond({ items: [] });
  }, () => now);
  t.after(async () => {
    calendarAnswer.release();
    lateTaskAnswer.release();
    await yard.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  const start = today / 1000;
  const agenda = '/api/feishu/agenda?start=' + start + '&end=' + (start + 3600);
  const tomorrow = '/api/feishu/agenda?start=' + (start + 86400) + '&end=' + (start + 90000);
  const tasks = '/api/feishu/tasks';
  const secondPage = tasks + '?pageToken=page%2B2';
  const firstCalendar = yard.call(agenda).then(response => response.status);
  await calendarEntered.pending;
  assert.equal((await yard.call(tasks, { signal: AbortSignal.timeout(1500) })).status, 200);
  assert.equal(eventCalls, 0);
  calendarAnswer.release();
  assert.equal(await firstCalendar, 200);
  now += 19_999;
  assert.equal((await yard.call(agenda)).headers.get('cache-control'), 'no-store');
  assert.equal((await yard.call(tasks)).status, 200);
  assert.deepEqual([primaryCalls, eventCalls, taskCalls], [1, 1, 1]);
  assert.equal((await yard.call(secondPage)).status, 200);
  assert.equal(taskCalls, 2);

  now++;
  assert.equal((await yard.call(tasks)).status, 200);
  assert.equal(taskCalls, 3);
  denyTasks = true;
  const denied = await yard.call(tasks + '?fresh=1');
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: 'task-permissions' });
  assert.equal((await yard.call(secondPage)).status, 403);
  assert.equal(taskCalls, 5);
  denyTasks = false;

  assert.equal((await yard.call(agenda)).status, 200);
  assert.deepEqual([primaryCalls, eventCalls], [1, 2]);
  assert.equal((await yard.call(tomorrow)).status, 200);
  assert.deepEqual([primaryCalls, eventCalls], [1, 3]);
  invalidCalendar = true;
  assert.equal((await yard.call(tomorrow + '&fresh=1')).status, 200);
  assert.deepEqual([primaryCalls, eventCalls], [2, 5]);
  now += 300_000;
  assert.equal((await yard.call(agenda)).status, 200);
  assert.deepEqual([primaryCalls, eventCalls], [3, 6]);

  const late = yard.call(tasks + '?pageToken=late-task').then(response => response.json());
  await lateTaskEntered.pending;
  const disconnected = await yard.call('/api/feishu/connection', { method: 'DELETE', headers: { Origin: yard.origin } });
  assert.deepEqual(await disconnected.json(), { state: 'disconnected' });
  lateTaskAnswer.release();
  assert.deepEqual(await late, { error: 'not-connected' });
  assert.equal((await yard.call(agenda)).status, 409);
});

test('Feishu shares failed OAuth renewal across late responses and retries on a new read', { timeout: 8000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'yard-feishu-renewal-'));
  await savedConnection(dataDir);
  const first = gate(), second = gate(), bothEntered = gate();
  let oldReads = 0, refreshCalls = 0;
  const warn = t.mock.method(console, 'warn', () => {});
  const yard = await fixture(dataDir, app, async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/oauth/v3/token') {
      if (++refreshCalls === 1) throw new TypeError('fixture containing sensitive request context', { cause: { code: 'ECONNRESET' } });
      return Response.json({ scope: taskScopes, access_token: 'fixture-fresh', expires_in: 120 });
    }
    assert.equal(url.pathname, '/open-apis/task/v2/tasks');
    const authorization = new Headers(init?.headers).get('Authorization');
    if (authorization === 'Bearer fixture-fresh') return respond({ items: [] });
    assert.equal(authorization, 'Bearer fixture-old');
    if (++oldReads === 2) bothEntered.release();
    await (url.searchParams.has('page_token') ? second : first).pending;
    return Response.json({ code: 99991668 }, { status: 401 });
  }, () => today);
  t.after(async () => {
    first.release();
    second.release();
    await yard.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  const tasks = '/api/feishu/tasks';
  const requests = [yard.call(tasks), yard.call(tasks + '?pageToken=second')];
  await bothEntered.pending;
  first.release();
  assert.equal((await requests[0]).status, 502);
  second.release();
  assert.equal((await requests[1]).status, 502);
  assert.equal(refreshCalls, 1);
  assert.deepEqual(warn.mock.calls.map(call => [call.arguments[0], JSON.parse(String(call.arguments[1]))]),
    [['[feishu] authorization failed', { stage: 'token-refresh', kind: 'unavailable', reason: 'connection-reset' }]]);
  assert.equal((await (await yard.call('/api/feishu/status')).json()).state, 'connected');
  assert.equal((await yard.call(tasks)).status, 200);
  assert.equal(refreshCalls, 2);
});
