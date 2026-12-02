// Run under /tmp/agents-workbench-heavy.lock after building; all state is disposable.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import type { Page } from 'playwright-core';
import WebSocket from 'ws';
import { createNativeWorkbench } from '../src/native/server.ts';
import { record } from '../src/native/protocol.ts';
import { createFakeCodex, fixtureThread, fixtureTurn, agentItem, NO_REPLY } from '../test/fake-codex.ts';

const root = await mkdtemp('/tmp/yard-new-chat-');
const sourceWorkspace = process.argv.includes('--source');
const realDaemon = !!process.env.AGENTS_TEST_CODEX_SOCKET;
const output = resolve(process.env.AGENTS_NEW_CHAT_EVIDENCE ?? (sourceWorkspace ? '.local/new-chat-navigation' : '.local/new-chat'));
const dataDir = join(root, 'data');
await mkdir(dataDir);
await mkdir(output, { recursive: true });
if (process.env.AGENTS_TEST_CONFIGURATION_SNAPSHOT) {
  await cp(process.env.AGENTS_TEST_CONFIGURATION_SNAPSHOT, join(dataDir, 'configuration-snapshot'), { recursive: true });
}
await writeFile(join(dataDir, 'projects.json'), JSON.stringify([{ name: 'New chat project', path: root }]));
const fake = await createFakeCodex(root);
const id = process.env.AGENTS_TEST_THREAD_ID ?? '00000000-0000-4000-8000-000000000001';
fake.threads.set(id, fixtureThread(id, root, { name: 'Previous chat', turns: [fixtureTurn('previous-turn', [
  { ...agentItem('previous-answer', 'Previous conversation response'), phase: 'final_answer' },
])] }));
fake.handlers.set('initialize', () => ({ userAgent: 'codex-tui/0.164.0 (Linux)' }));
fake.handlers.set('getAuthStatus', () => ({ authMethod: 'apikey', authToken: null, requiresOpenaiAuth: false }));
fake.handlers.set('account/gatewayOAuth/read', () => ({ providerId: 'fixture', providerName: 'Fixture', required: false, status: null, error: null }));
fake.handlers.set('thread/resume', params => ({ ...fake.defaultResult('thread/resume', params), turnsBackwardsCursor: '0', itemsBackwardsCursor: '0' }));
fake.handlers.set('thread/turns/list', params => ({
  data: [...fake.threads.get(String(params.threadId))!.turns].reverse().map(turn => ({ ...turn,
    items: params.itemsView === 'notLoaded' ? [] : turn.items, itemsView: params.itemsView ?? 'full',
  })), nextCursor: null, backwardsCursor: null,
}));
let releaseStart: () => void = () => {};
const startGate = new Promise<void>(resolve => { releaseStart = resolve; });
fake.handlers.set('thread/start', async (params, { message, send }) => {
  const fixturePrewarm = params.serviceName === 'yard-prewarm-fixture';
  if (!fixturePrewarm && !sourceWorkspace) await startGate;
  const result = record(fake.defaultResult('thread/start', params));
  if (fixturePrewarm) record(result.thread).name = 'Private prewarm';
  send({ id: message.id, result });
  send({ method: 'thread/started', params: { thread: result.thread } });
  return NO_REPLY;
});
const rejectedPrompt = 'Rejected first message';
if (sourceWorkspace && !realDaemon) fake.handlers.set('turn/start', params => {
  const prompt = record((params.input as unknown[])[0]).text;
  if (prompt === rejectedPrompt) throw new Error('Fixture rejected the first message.');
  const result = fake.defaultResult('turn/start', params);
  fake.threads.get(String(params.threadId))!.preview = String(prompt);
  return result;
});
const app = await createNativeWorkbench({ port: 0, dataDir, workspace: root, socketPath: process.env.AGENTS_TEST_CODEX_SOCKET ?? fake.socketPath,
  codexHome: process.env.AGENTS_TEST_CODEX_HOME ?? join(root, 'codex'),
  sourceWorkspace,
  hostCatalog: { hosts: [], projects: [], assignments: {} }, httpFetch: async () => new Response('Offline fixture', { status: 503 }) });
const browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'),
  headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const checks: string[] = [], errors: string[] = [];
const report: Record<string, unknown> = { checks, errors, renderer: sourceWorkspace ? 'react-ts' : '26.1013.40934',
  realDaemonUsed: realDaemon, cli: app.control.server?.userAgent };
const background = process.env.AGENTS_NEW_CHAT_KEY === 'Control+Enter';
let page: Page | undefined;
let fixtureBridge: WebSocket | undefined;
async function verifySource(page: Page) {
  const previous = '/local/' + id;
  await page.route(/\/workbench-pinned-entry\.js|\/web-renderer-v\d+\/assets\/.*\.js$/, route => route.abort());
  const firstTurns: Record<string, unknown>[] = [];
  let holdStart: ((start: { id: string; release(): void }) => void) | undefined;
  await page.routeWebSocket('**/native-host', socket => {
    const backend = socket.connectToServer();
    const startIds = new Set<string>();
    socket.onMessage(bytes => {
      const message = JSON.parse(String(bytes));
      if (message.type === 'thread-prewarm-start' && message.request?.method === 'thread/start') startIds.add(message.request.id);
      if (message.request?.method === 'turn/start') firstTurns.push(message.request.params);
      backend.send(bytes);
    });
    backend.onMessage(bytes => {
      const message = JSON.parse(String(bytes));
      if (message.type === 'mcp-response' && startIds.delete(message.message?.id) && holdStart) {
        holdStart({ id: message.message.result?.thread?.id, release: () => socket.send(bytes) });
        holdStart = undefined;
      } else socket.send(bytes);
    });
  });
  const editor = page.locator('main [data-codex-composer="true"]');
  const rows = page.locator('.yard-sidebar-project-container').filter({ has: page.getByRole('button', { name: 'New chat project', exact: true }) })
    .locator('[data-app-action-sidebar-thread-row]');
  const transcript = page.getByRole('region', { name: 'Conversation' });
  const activeRoute = () => new URL(page.url()).searchParams.get('initialRoute') ?? new URL(page.url()).pathname;
  const newChat = () => page.getByRole('button', { name: 'New chat', exact: true }).click();
  const previousChat = () => page.locator('[data-app-action-sidebar-thread-row]').getByText('Previous chat', { exact: true }).first().click();
  const waitForPrevious = () => transcript.getByText('Previous conversation response', { exact: true }).waitFor();
  await page.goto(app.url + previous, { waitUntil: 'commit' });
  await waitForPrevious();
  const startSend = async (text: string) => {
    let started: { id: string; release(): void } | undefined;
    holdStart = start => { started = start; };
    await editor.fill(text);
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await transcript.getByText(text, { exact: true }).waitFor({ timeout: 5000 });
    for (let attempt = 0; !started && attempt < 80; attempt++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(started?.id, 'backend must create a private thread');
    assert.equal(firstTurns.some(turn => turn.threadId === started!.id), false, 'first message must still be waiting for thread/start');
    return started;
  };

  await page.locator('[data-app-action-sidebar-project-row]').filter({ hasText: 'New chat project' }).hover();
  await page.getByRole('button', { name: 'Start new chat in New chat project' }).click();
  const prompt = 'First message sent before switching chats';
  const nextDraft = 'Unsent draft typed during the first send';
  const send = await startSend(prompt);
  await editor.fill(nextDraft);
  await previousChat();
  await waitForPrevious();
  assert.equal(activeRoute(), previous);
  send.release();
  await rows.getByText(prompt, { exact: true }).waitFor({ timeout: 6000 });
  assert.equal(activeRoute(), previous, 'a late send must not steal navigation');
  assert.equal(firstTurns.filter(turn => turn.threadId === send.id).length, 1);
  await newChat();
  await editor.getByText(nextDraft, { exact: true }).waitFor();
  assert.equal((await editor.innerText()).trim(), nextDraft);
  await rows.getByText(prompt, { exact: true }).click();
  await transcript.getByText(prompt, { exact: true }).waitFor();
  assert.equal(await transcript.getByText(prompt, { exact: true }).count(), 1);
  await page.reload();
  await rows.getByText(prompt, { exact: true }).waitFor();
  await transcript.getByText(prompt, { exact: true }).waitFor();
  checks.push('Switch during thread/start: one first turn, sidebar row survives reload, selection and next draft are preserved');

  await newChat();
  const reentryPrompt = 'First message still sending on return to New chat';
  const reentry = await startSend(reentryPrompt);
  await previousChat();
  await waitForPrevious();
  await newChat();
  await transcript.getByText(reentryPrompt, { exact: true }).waitFor();
  assert.equal(await editor.count(), 0, 'a new editor must not restore an in-flight message as an unsent draft');
  reentry.release();
  await rows.getByText(reentryPrompt, { exact: true }).waitFor();
  await editor.waitFor();
  assert.equal(activeRoute(), '/', 'returning to New chat does not transfer navigation to the previous send');
  assert.equal((await editor.innerText()).trim(), '', 'accepted input must not reappear as a draft');
  assert.equal(firstTurns.filter(turn => turn.threadId === reentry.id).length, 1);
  checks.push('Returning to New chat while a send is pending cannot reload the sent text as a draft');

  if (!realDaemon) {
    const rejected = await startSend(rejectedPrompt);
    await previousChat();
    await waitForPrevious();
    rejected.release();
    await page.getByRole('alert').filter({ hasText: 'Could not send the first message' }).waitFor();
    assert.equal(activeRoute(), previous);
    await newChat();
    await editor.getByText(rejectedPrompt, { exact: true }).waitFor();
    assert.equal(firstTurns.filter(turn => turn.threadId === rejected.id).length, 1, 'no automatic retry on rejection');
    checks.push('A confirmed rejection after switching reports failure and restores the original prompt');
  }

  const foregroundPrompt = 'First message sent without switching';
  const foreground = await startSend(foregroundPrompt);
  foreground.release();
  await page.waitForURL(url => url.searchParams.get('initialRoute') === '/local/' + foreground.id);
  await transcript.getByText(foregroundPrompt, { exact: true }).waitFor();
  assert.equal(firstTurns.filter(turn => turn.threadId === foreground.id).length, 1);
  checks.push('Without switching, a successful first send opens the new chat and shows the user message');
}

async function verifyPinned(page: Page) {
  await page.addLocatorHandler(page.getByRole('button', { name: /^(Continue with current model|继续使用当前模型)$/ }), async button => { await button.click(); });
  let submittedThread: string | undefined;
  page.on('websocket', socket => socket.on('framesent', frame => {
    const message = JSON.parse(String(frame.payload));
    if (message.request?.method === 'turn/start') submittedThread = message.request.params.threadId;
  }));
  await page.goto(app.url + '/?initialRoute=' + encodeURIComponent('/local/' + id), { waitUntil: 'commit' });
  await page.getByText('Previous conversation response', { exact: true }).waitFor({ timeout: 60000 });
  if (process.env.AGENTS_NEW_CHAT_ENTRY === 'global') {
    await page.getByRole('button', { name: /^(New chat|新聊天)$/ }).first().click();
  } else {
    await page.locator('[data-app-action-sidebar-project-row]').filter({ hasText: 'New chat project' }).hover();
    await page.getByRole('button', { name: /^(Start new chat in New chat project|在 New chat project 中开始新聊天)$/ }).click();
  }
  const editor = page.getByRole('textbox').last();
  if (!process.env.AGENTS_TEST_CODEX_SOCKET) {
    // Create through the host's actual prewarm channel. A nonempty title
    // verifies that lifecycle identity, rather than content, keeps it private.
    const projectId = [...fake.projects.keys()][0] ?? null;
    fixtureBridge = new WebSocket(app.url.replace('http', 'ws') + '/native-host', { origin: app.url });
    await once(fixtureBridge, 'open');
    const privateThread = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Prewarm fixture timed out')), 5000);
      fixtureBridge!.on('message', bytes => {
        const value = JSON.parse(String(bytes));
        if (value.message?.id !== 'fixture-prewarm') return;
        clearTimeout(timer);
        if (value.message.error) reject(new Error(value.message.error.message));
        else resolve(value.message.result.thread);
      });
    });
    fixtureBridge.send(JSON.stringify({ type: 'thread-prewarm-start', request: { id: 'fixture-prewarm', method: 'thread/start',
      params: { cwd: root, projectId, serviceName: 'yard-prewarm-fixture' } } }));
    const prewarm = await privateThread;
    fake.broadcast({ method: 'thread/started', params: { thread: prewarm } });
    const named = fixtureThread('00000000-0000-4000-8000-000000000003', root, { projectId, name: 'Explicitly named chat' });
    fake.threads.set(named.id, named);
    fake.broadcast({ method: 'thread/started', params: { thread: named } });
    const rows = page.locator('[data-app-action-sidebar-thread-row]');
    await rows.getByText(named.name!, { exact: true }).first().waitFor({ timeout: 5000 });
    assert.equal(await rows.getByText('Private prewarm', { exact: true }).count(), 0);
    assert.equal(await rows.getByText(/^(New chat|新聊天)$/, { exact: true }).count(), 0,
      'an empty prewarm must stay out of the sidebar');
    checks.push('Host-tracked prewarms stay private regardless of title; ordinary named chats remain visible');
  }
  await editor.fill('First message should appear immediately');
  await editor.press(background ? 'Control+Enter' : 'Enter');
  if (!process.env.AGENTS_TEST_CODEX_SOCKET) await fake.waitFor(message => message.method === 'thread/start');
  if (!background) await page.getByRole('region', { name: /^(Conversation|对话)$/ }).getByText('First message should appear immediately', { exact: true }).waitFor({ timeout: 1500 });
  report.optimisticRoute = page.url();
  releaseStart();
  if (background) {
    await page.locator('[data-app-action-sidebar-thread-row]').filter({ hasText: 'First message should appear immediately' }).first().waitFor({ timeout: 10000 });
    await editor.getByText('First message should appear immediately', { exact: true }).waitFor({ state: 'hidden', timeout: 10000 });
    assert.ok(!new URL(page.url()).searchParams.get('initialRoute'));
    assert.equal(await page.getByRole('region', { name: /^(Conversation|对话)$/ }).count(), 0);
  } else {
    await page.waitForURL(url => submittedThread != null && url.searchParams.get('initialRoute') === '/local/' + submittedThread, { timeout: 10000 });
    await page.getByRole('region', { name: /^(Conversation|对话)$/ }).getByText('First message should appear immediately', { exact: true }).waitFor({ timeout: 5000 });
  }
  assert.notEqual(submittedThread, id);
  const rows = page.getByRole('list', { name: /New chat project/ }).locator('[data-app-action-sidebar-thread-row]');
  await rows.getByText('First message should appear immediately', { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await rows.getByText('First message should appear immediately', { exact: true }).count(), 1);
  assert.equal(await rows.getByText(/^(New chat|新聊天)$/, { exact: true }).count(), 0,
    'sending must leave one real conversation and no blank sidebar row');
  report.threadId = submittedThread;
  assert.equal((await editor.innerText()).trim(), '');
  assert.equal(fake.calls('thread/queue/add').length, 0);
  await page.screenshot({ path: join(output, 'sent.png') });
  checks.push(background ? 'Ctrl+Enter sends a new task in the background while keeping the new-chat composer open'
    : 'Sending the first message selects the new conversation and displays its user message before a model response');
}

try {
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => errors.push(error.message));
  await (sourceWorkspace ? verifySource(page) : verifyPinned(page));
  assert.deepEqual(errors, []);
  report.ok = true;
} catch (error) {
  report.ok = false; report.failure = String(error);
  if (page && !page.isClosed()) {
    report.url = page.url();
    await page.screenshot({ path: join(output, 'failure.png') });
    await writeFile(join(output, 'failure.txt'), await page.locator('body').ariaSnapshot());
  }
  throw error;
} finally {
  releaseStart();
  fixtureBridge?.terminate();
  if (!report.ok) report.rpcMethods = fake.messages.map(message => message.method);
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  await browser.close(); await app.close(); await fake.close(); await rm(root, { recursive: true, force: true });
  console.log(JSON.stringify(report));
}
