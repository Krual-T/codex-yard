// Disposable React workspace. Run under /tmp/agents-workbench-heavy.lock.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { createNativeWorkbench } from '../src/native/server.ts';
import { record } from '../src/native/protocol.ts';
import { agentItem, commandItem, createFakeCodex, fixtureThread, fixtureTurn } from '../test/fake-codex.ts';

function gate() {
  let open = false, release!: () => void;
  const promise = new Promise<void>(done => { release = () => { open = true; done(); }; });
  return { promise, release, get open() { return open; } };
}
const root = await mkdtemp('/tmp/yard-loading-');
const output = resolve(process.env.AGENTS_LOADING_EVIDENCE ?? '.local/conversation-loading');
await mkdir(output, { recursive: true });
const fake = await createFakeCodex(root);
const activeId = '00000000-0000-4000-8000-000000000501';
const otherId = '00000000-0000-4000-8000-000000000502';
const active = fixtureTurn('running', [
  { id: 'running-user', type: 'userMessage', content: [{ type: 'text', text: 'Running request A' }] },
  ...Array.from({ length: 130 }, (_, index) => commandItem('command-' + index, 'Completed tool output ' + index, root)),
  { ...agentItem('restored-progress', 'Restored progress A'), phase: 'commentary' },
], 'inProgress');
fake.threads.set(activeId, fixtureThread(activeId, root, { name: 'Loading fixture A', status: { type: 'active', activeFlags: [] }, turns: [
  fixtureTurn('completed', [agentItem('answer-a', 'Previous response A')]), active,
] }));
fake.threads.set(otherId, fixtureThread(otherId, root, { name: 'Loading fixture B', turns: [
  fixtureTurn('other', [agentItem('answer-b', 'Previous response B')]),
] }));
let resume = gate(), activity = gate();
const navigation = gate(), models = gate(), auxiliary = gate();
let failResume = false;
fake.handlers.set('initialize', () => ({ userAgent: 'codex-tui/0.169.1 (Linux)' }));
fake.handlers.set('config/read', () => ({ config: { features: { plugins: false }, model: 'fixture-model' } }));
fake.handlers.set('thread/resume', async params => {
  await resume.promise;
  if (failResume) throw new Error('Fixture runtime unavailable');
  return fake.defaultResult('thread/resume', params);
});
fake.handlers.set('thread/turns/list', async params => {
  if (params.itemsView === 'notLoaded') await navigation.promise;
  return fake.defaultResult('thread/turns/list', params);
});
fake.handlers.set('thread/items/list', async params => {
  const response = fake.defaultResult('thread/items/list', params);
  await activity.promise;
  return response;
});
fake.handlers.set('model/list', async params => { await models.promise; return fake.defaultResult('model/list', params); });
for (const method of ['thread/goal/get', 'thread/queue/list', 'account/rateLimits/read']) {
  fake.handlers.set(method, async params => { await auxiliary.promise; return fake.defaultResult(method, params); });
}
const app = await createNativeWorkbench({ port: 0, sourceWorkspace: true, dataDir: join(root, 'data'),
  workspace: root, codexHome: join(root, 'codex'), socketPath: fake.socketPath,
  hostCatalog: { hosts: [], projects: [], assignments: {} }, httpFetch: async () => new Response('', { status: 503 }) });
const browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ??
  join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'), headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors: string[] = [], checks: string[] = [];
const requests: { method: string; params: Record<string, unknown> }[] = [];
const report: Record<string, unknown> = { renderer: 'React / reference 26.1013.40934', backend: 'synthetic 0.169.1', checks, errors };
page.on('pageerror', error => errors.push(error.message));
page.on('websocket', socket => socket.on('framesent', frame => {
  const message = record(JSON.parse(String(frame.payload))), request = record(message.request);
  if (typeof request.method === 'string') requests.push({ method: request.method, params: record(request.params) });
}));
const count = (method: string, threadId = activeId, view?: string) => requests.filter(request => request.method === method &&
  request.params.threadId === threadId && (!view || request.params.itemsView === view)).length;
const row = (id: string) => page.locator(`[data-app-action-sidebar-thread-id="local:${id}"]`).first();
async function until(check: () => boolean) {
  for (let i = 0; !check(); i++) { assert.ok(i < 100, 'Expected fixture request did not arrive'); await delay(25); }
}
try {
  const started = performance.now();
  await page.goto(app.url + '/?initialRoute=' + encodeURIComponent('/local/' + activeId), { waitUntil: 'commit' });
  await page.getByText('Previous response A', { exact: true }).waitFor({ timeout: 15000 });
  report.firstHistoryMs = Math.round(performance.now() - started);
  assert.equal(resume.open, false); assert.equal(navigation.open, false); assert.equal(auxiliary.open, false);
  assert.equal(activity.open, false); assert.equal(models.open, false);
  const editor = page.getByRole('textbox', { name: 'Work with Codex' });
  await editor.fill('Draft while background services are pending');
  assert.equal(await editor.innerText(), 'Draft while background services are pending');
  await until(() => count('thread/resume') === 1 && fake.calls('account/rateLimits/read').length > 0);
  assert.equal(count('thread/read'), 1);
  assert.equal(count('thread/turns/list', activeId, 'summary'), 1);
  assert.equal(count('thread/goal/get'), 1);
  assert.equal(count('thread/queue/list'), 1);
  assert.equal(requests.filter(request => request.method === 'account/rateLimits/read').length, 1);
  checks.push('First summaries and editable draft are visible while resume, navigation, models, queue, goal and usage remain gated.');
  await page.screenshot({ path: join(output, 'first-history.png') });

  resume.release();
  await until(() => count('thread/items/list') === 1);
  assert.equal(count('thread/resume'), 1, 'composer reuses the same completed runtime attachment');
  assert.equal(count('thread/read'), 1, 'runtime completion does not reread unchanged metadata');
  assert.equal(count('thread/turns/list', activeId, 'summary'), 1);
  assert.ok(await page.getByText('Previous response A', { exact: true }).isVisible());
  fake.broadcast({ method: 'item/agentMessage/delta', params: { threadId: activeId, turnId: active.id,
    itemId: 'live-progress', delta: 'Live progress during blocked activity read' } });
  await page.getByText('Live progress during blocked activity read', { exact: true }).waitFor();
  checks.push('One resume serves history and composer; slow activity reads preserve summaries and live output.');
  activity.release(); models.release(); navigation.release(); auxiliary.release();
  await page.getByText('Restored progress A', { exact: true }).waitFor();
  assert.equal(count('thread/items/list'), 2, 'each activity cursor is requested once');
  assert.equal(await page.getByText('Live progress during blocked activity read', { exact: true }).count(), 1);
  await until(() => count('thread/turns/list', activeId, 'notLoaded') === 1);
  const directoryReads = count('thread/turns/list', activeId, 'notLoaded');
  await row(otherId).click();
  await page.getByText('Previous response B', { exact: true }).waitFor();
  await row(activeId).click();
  await page.getByText('Previous response A', { exact: true }).waitFor();
  await page.getByText('Restored progress A', { exact: true }).waitFor();
  assert.equal(count('thread/turns/list', activeId, 'notLoaded'), directoryReads);
  assert.equal(count('thread/resume'), 2, 'one attachment per actual entry');
  assert.equal(count('thread/read'), 2);
  assert.equal(count('thread/turns/list', activeId, 'summary'), 2);
  checks.push('Switching back reuses the navigation directory and makes exactly one history read and attachment per entry.');

  const beforeResume = count('thread/resume'), beforeHistory = count('thread/read');
  resume = gate();
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await until(() => count('thread/resume') > beforeResume);
  assert.equal(count('thread/resume'), beforeResume + 1);
  await until(() => count('thread/read') > beforeHistory);
  assert.equal(count('thread/read'), beforeHistory + 1);
  assert.ok(await page.getByText('Previous response A', { exact: true }).isVisible());
  resume.release();
  checks.push('Focus and visibility notifications share a pending reattachment while history remains visible.');

  await row(otherId).click();
  await page.getByText('Previous response B', { exact: true }).waitFor();
  failResume = true;
  await row(activeId).click();
  await page.getByText('Previous response A', { exact: true }).waitFor();
  await page.getByText('Fixture runtime unavailable', { exact: false }).first().waitFor();
  assert.ok(await page.getByText('Previous response A', { exact: true }).isVisible());
  checks.push('A runtime failure leaves persisted history readable.');
  assert.deepEqual(errors, []);
  report.ok = true;
} catch (error) {
  report.ok = false; report.failure = String(error);
  await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  report.requests = requests.map(request => ({ method: request.method, ...request.params }));
  resume.release(); activity.release(); models.release(); navigation.release(); auxiliary.release();
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  await browser.close(); await app.close(); await fake.close(); await rm(root, { recursive: true, force: true });
  console.log(JSON.stringify({ ...report, requests: undefined }));
}
