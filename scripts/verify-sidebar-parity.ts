// Run under /tmp/agents-workbench-heavy.lock. Builds only this fixture's bundle.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import type { Page } from 'playwright-core';
import { CodexConnection } from '../lib/codex.ts';
import { rendererRoot } from '../lib/app-resources.ts';
import { createBackendSidebarState } from '../src/native/backend-sidebar-state.ts';
import { record } from '../src/native/protocol.ts';
import { rendererAssets } from '../src/native/renderer-assets.ts';
import { startupSidebar } from '../src/native/startup-sidebar.ts';
import { createThreadProjects } from '../src/native/thread-projects.ts';
import { readPinnedWorkspaceIcons } from './build-workspace-icons.ts';
import { createFakeCodex, fixtureThread, fixtureTurn } from '../test/fake-codex.ts';

const output = resolve('.local/sidebar-parity');
await mkdir(output, { recursive: true });
await build({ entryPoints: ['test/sidebar-parity-fixture.tsx'], outfile: join(output, 'fixture.js'), bundle: true,
  format: 'esm', target: ['chrome120'], logLevel: 'warning', external: ['/unused.js'], define: {
    'process.env.NODE_ENV': '"production"', __yardWorkspaceIcons: JSON.stringify(await readPinnedWorkspaceIcons()),
    __yardProjectEmojiUrl: '"/emojis.json"', __yardPortForwardingUrl: '"/unused.js"',
  } });
const root = await mkdtemp('/tmp/yard-sidebar-parity-ui-');
const fake = await createFakeCodex(root), connection = new CodexConnection(fake.socketPath);
await connection.connect();
const globals: Record<string, unknown> = {};
const backend = createBackendSidebarState({ globals, persist: async () => {}, publish() {},
  request: (_host, method, params, mutating) => connection.request(method, params, { mutating }) });
const membership = createThreadProjects(globals, async () => {}, () => {}, () => {}, backend);
fake.projects.set('first-project', { id: 'first-project', name: 'First project', roots: [{ path: root }], metadata: {}, position: 0 });
fake.projects.set('second-project', { id: 'second-project', name: 'Second project', roots: [{ path: root + '/second' }], metadata: {}, position: 1 });
for (const [i, id] of ['ordinary', 'second', 'error', 'waiting', 'async', 'delete', 'delete-fail', 'grouped', 'grouped-two', 'long'].entries()) {
  fake.threads.set(id, fixtureThread(id, root, { name: id === 'long' ? 'A long chat title '.repeat(30) : 'Chat ' + id,
    projectId: ['ordinary', 'second'].includes(id) ? 'first-project' : null, updatedAt: 100 - i, createdAt: i + 1,
    status: id === 'error' ? { type: 'systemError' } : ['waiting', 'async'].includes(id)
      ? { type: 'active', activeFlags: id === 'waiting' ? ['waitingOnUserInput'] : [] } : { type: 'idle' },
    turns: [fixtureTurn('turn-' + id, [], ['waiting', 'async'].includes(id) ? 'inProgress' : 'completed')] }));
}
fake.sections.set('test-section', { id: 'test-section', name: 'Native group', appearance: null });
fake.threads.set('off-page', fixtureThread('off-page', root, { name: 'Off-page section chat', updatedAt: -100 }));
for (let i = 0; i < 45; i++) fake.threads.set('filler-' + i, fixtureThread('filler-' + i, root, { ephemeral: true, updatedAt: 50 - i }));
fake.sectionMembers.set('test-section', ['grouped', 'grouped-two', 'off-page']);
for (const id of ['grouped', 'grouped-two', 'off-page']) fake.threads.get(id)!.section = fake.sections.get('test-section');
const rpcMessages: Record<string, unknown>[] = [];
fake.handlers.set('thread/delete', params => {
  if (params.threadId === 'delete-fail') throw new Error('Synthetic delete failure');
  fake.threads.delete(String(params.threadId)); return {};
});
async function command(endpoint: string, params: Record<string, unknown>) {
  if (endpoint === 'sidebar-sections') return params.operation === 'snapshot' ? backend.sectionSnapshot('local')
    : backend.setSections('local', params.sections as Parameters<typeof backend.setSections>[1], {
      mode: params.operation as 'replace' | 'merge', deleteSectionIds: params.deleteSectionIds as string[] | undefined });
  if (endpoint === 'snapshot') {
    await backend.ensureHost('local');
    const list = await connection.request('thread/list', { limit: 50, archived: false });
    const pins = await backend.pins.list();
    return startupSidebar(list.data as unknown as Record<string, unknown>[], globals, list.readStates ?? {}, 'local', pins.threadIds);
  }
  if (endpoint === 'set-thread-pinned') return backend.pins.set(params);
  if (endpoint === 'set-pinned-threads-order') return backend.pins.setOrder(params);
  if (endpoint === 'thread-projects') return membership(params.operation as Parameters<typeof membership>[0], params.value);
  if (endpoint === 'get-global-state') return { value: globals[String(params.key)] };
  if (endpoint === 'set-global-state') return backend.setGlobal(String(params.key), params.value);
  throw new Error('Unsupported fixture endpoint: ' + endpoint);
}
const referenceStyles = [rendererAssets.sharedStyle, rendererAssets.applicationStyle, rendererAssets.userMessageStyle];
const server = createServer(async (req, res) => {
  try {
    if (req.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const value = JSON.parse(Buffer.concat(chunks).toString());
      let reply: unknown;
      if (req.url === '/rpc') {
        rpcMessages.push(value);
        const request = value.request;
        const params = { ...request.params };
        delete params.confirmedThreadId;
        try { reply = { result: await connection.request(request.method, params, { mutating: !request.method.endsWith('/read') }) }; }
        catch (error) { reply = { error: { message: (error as Error).message } }; }
      } else reply = await command(value.endpoint, value.params);
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(reply ?? null)); return;
    }
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><html data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<style>@layer theme,base,components,utilities;</style>' + referenceStyles.map(style => '<link rel="stylesheet" href="' + style + '">').join('') +
        '<link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>'); return;
    }
    const path = req.url === '/fixture.js' || req.url === '/fixture.css' ? join(output, req.url.slice(1))
      : req.url === '/brand/icon.svg' ? resolve('public/brand/icon.svg') : join(rendererRoot, 'assets', basename(req.url ?? ''));
    const bytes = await readFile(path);
    res.writeHead(200, { 'Content-Type': path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'text/javascript'
      : path.endsWith('.woff2') ? 'font/woff2' : 'image/svg+xml' });
    res.end(bytes);
  } catch (error) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: (error as Error).message })); }
});
await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
const port = (server.address() as import('node:net').AddressInfo).port;
const browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'),
  headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });
const page = await context.newPage(), errors: string[] = [], checks: string[] = [];
page.on('pageerror', error => errors.push(error.message));
const row = (page: Page, id: string) => page.locator(`[data-app-action-sidebar-thread-id="local:${id}"]`).first();
const section = (name: string) => page.locator(`section[data-app-action-sidebar-section-heading="${name}"]`);
const menu = () => page.getByRole('menu', { name: 'Chat actions', exact: true });
async function chatMenu(id: string) { await row(page, id).click({ button: 'right' }); await menu().waitFor(); }
async function chooseOption(submenu: string, name: string) {
  await page.getByRole('button', { name: 'Chat sidebar options', exact: true }).click();
  await page.getByRole('menuitem', { name: submenu, exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}
try {
  await page.goto('http://127.0.0.1:' + port);
  await section('Native group').waitFor();
  await section('Native group').locator('[data-app-action-sidebar-thread-id="local:off-page"]').waitFor();
  assert.equal(await section('Native group').locator('[data-app-action-sidebar-thread-row]').count(), 3);
  assert.equal(await row(page, 'waiting').getByLabel('Working', { exact: true }).count(), 0);
  assert.equal(await row(page, 'waiting').getByText('Needs input').count(), 1);
  assert.equal(await row(page, 'error').getByLabel('Chat error', { exact: true }).count(), 1);
  const errorColor = await row(page, 'error').getByLabel('Chat error', { exact: true }).evaluate(node => ({
    color: getComputedStyle(node).color, token: getComputedStyle(node).getPropertyValue('--color-text-danger'),
  }));
  assert.equal(errorColor.color, 'rgb(224, 46, 42)');
  checks.push('Native chat section members including off-page metadata, blocking input, error status.');
  await page.evaluate(() => window.postMessage({ type: 'mcp-request', hostId: 'local', request: { id: 'async-input', method: 'item/tool/requestUserInput',
    params: { threadId: 'async', turnId: 'turn-async', isBlocking: false, questions: [{ id: 'q', header: 'Async', question: 'Continue?', options: [{ label: 'Yes', description: 'Continue' }] }] } } }, location.origin));
  await row(page, 'async').getByText('Needs input').waitFor();
  assert.equal(await row(page, 'async').getByLabel('Working', { exact: true }).count(), 1);
  checks.push('Nonblocking input retains Working in the shared trailing rail.');
  await page.getByRole('button', { name: 'First project', exact: true }).click();
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.getByRole('button', { name: 'Recents', exact: true }).click();
  await section('Native group').getByRole('button', { name: 'Native group', exact: true }).click();
  await page.reload();
  for (const name of ['Projects', 'Recents', 'Native group']) assert.equal(await page.getByRole('button', { name, exact: true }).getAttribute('aria-expanded'), 'false');
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'First project', exact: true }).getAttribute('aria-expanded'), 'false');
  await page.getByRole('button', { name: 'First project', exact: true }).click();
  await page.getByRole('button', { name: 'Recents', exact: true }).click();
  await section('Native group').getByRole('button', { name: 'Native group', exact: true }).click();
  checks.push('Projects, individual projects, Recents and native section collapse survive reload.');
  await chatMenu('ordinary'); await menu().getByRole('menuitem', { name: 'Mark as unread', exact: true }).click();
  await row(page, 'ordinary').getByLabel('Unread', { exact: true }).waitFor({ state: 'attached' });
  assert.ok(fake.readStates.get('ordinary')?.firstUnread);
  await chatMenu('ordinary'); await menu().getByRole('menuitem', { name: 'Mark as read', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[data-app-action-sidebar-thread-id="local:ordinary"] [aria-label="Unread"]'));
  await chatMenu('ordinary'); await menu().getByRole('menuitem', { name: 'Project', exact: true }).click();
  await menu().getByRole('menuitem', { name: 'Second project', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-app-action-sidebar-project-id="second-project"]')?.parentElement?.querySelector('[data-app-action-sidebar-thread-id="local:ordinary"]'));
  await chatMenu('ordinary'); await menu().getByRole('menuitem', { name: 'Section', exact: true }).click();
  await menu().getByRole('menuitem', { name: 'Native group', exact: true }).click();
  await section('Native group').locator('[data-app-action-sidebar-thread-id="local:ordinary"]').waitFor();
  checks.push('Manual revision-guarded read/unread and moving chats to project/section.');
  await chatMenu('grouped-two'); await menu().getByRole('menuitem', { name: 'Move up', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('section[data-app-action-sidebar-section-heading="Native group"] [data-app-action-sidebar-thread-row]')?.getAttribute('data-app-action-sidebar-thread-id') === 'local:grouped-two');
  await row(page, 'ordinary').dragTo(row(page, 'grouped-two'));
  await page.waitForFunction(() => document.querySelector('section[data-app-action-sidebar-section-heading="Native group"] [data-app-action-sidebar-thread-row]')?.getAttribute('data-app-action-sidebar-thread-id') === 'local:ordinary');
  checks.push('Keyboard menu reordering and native section drag ordering persist to the backend.');
  await chooseOption('Sort chats by', 'Created');
  await chooseOption('Organize sidebar', 'In one list');
  assert.equal(await page.getByRole('button', { name: 'Projects', exact: true }).count(), 0);
  await page.reload(); await row(page, 'long').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Projects', exact: true }).count(), 0);
  checks.push('Sort and organization preferences survive reload.');
  await row(page, 'long').hover();
  await page.getByRole('tooltip').waitFor();
  assert.equal(await page.getByRole('tooltip').locator('strong').textContent(), 'A long chat title '.repeat(30).trim());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const animation = await row(page, 'long').locator('.yard-sidebar-thread-title > span').evaluate(node => getComputedStyle(node).animationName);
  assert.equal(animation, 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('html').evaluate(node => node.setAttribute('data-reduced-motion', 'true'));
  assert.equal(await row(page, 'long').locator('.yard-sidebar-thread-title > span').evaluate(node => getComputedStyle(node).animationName), 'none');
  await page.keyboard.press('Escape');
  checks.push('Full-title hovercard and reduced-motion title behavior.');
  await chatMenu('waiting'); await menu().getByRole('menuitem', { name: 'Archive', exact: true }).click();
  await page.getByRole('dialog', { name: 'Stop and archive chat?' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Undo', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(fake.archived.has('waiting'), false);
  await chatMenu('delete'); await menu().getByRole('menuitem', { name: 'Archive', exact: true }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await row(page, 'delete').waitFor();
  assert.equal(fake.archived.has('delete'), false);
  checks.push('Archive cancellation has no success toast; successful archive Undo restores the backend chat.');
  await chatMenu('delete'); await menu().getByRole('menuitem', { name: 'Permanently delete', exact: true }).click();
  const deletion = page.getByRole('dialog', { name: 'Permanently delete chat?' });
  await deletion.waitFor();
  assert.equal(await deletion.getByRole('button', { name: 'Cancel', exact: true }).evaluate(node => node === document.activeElement), true);
  await deletion.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(fake.threads.has('delete'), true);
  await chatMenu('delete-fail'); await menu().getByRole('menuitem', { name: 'Permanently delete', exact: true }).click();
  await deletion.getByRole('button', { name: 'Permanently delete', exact: true }).click();
  await deletion.getByRole('alert').waitFor();
  assert.equal(fake.threads.has('delete-fail'), true);
  await deletion.getByRole('button', { name: 'Cancel', exact: true }).click();
  await chatMenu('delete'); await menu().getByRole('menuitem', { name: 'Permanently delete', exact: true }).click();
  await deletion.getByRole('button', { name: 'Permanently delete', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[data-app-action-sidebar-thread-id="local:delete"]'));
  assert.equal(fake.threads.has('delete'), false);
  const deleteMessage = rpcMessages.find(message => record(message.request).method === 'thread/delete' && record(record(message.request).params).threadId === 'delete');
  assert.equal(deleteMessage?.type, 'thread-permanent-delete');
  assert.equal(record(record(deleteMessage?.request).params).confirmedThreadId, 'delete');
  checks.push('Permanent delete defaults to Cancel, preserves failed deletions, and sends the explicit confirmed channel.');
  await page.getByRole('button', { name: 'Chat sidebar options', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New section…', exact: true }).click();
  await page.getByRole('dialog', { name: 'New section', exact: true }).getByRole('textbox', { name: 'Section name' }).fill('Temporary group');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await section('Temporary group').waitFor();
  await chatMenu('grouped-two'); await menu().getByRole('menuitem', { name: 'Section', exact: true }).click();
  await menu().getByRole('menuitem', { name: 'Temporary group', exact: true }).click();
  await section('Temporary group').locator('[data-app-action-sidebar-thread-id="local:grouped-two"]').waitFor();
  await page.getByRole('button', { name: 'Section actions for Temporary group', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Edit section', exact: true }).click();
  await page.getByRole('dialog', { name: 'Edit section', exact: true }).getByRole('textbox', { name: 'Section name' }).fill('Renamed group');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await section('Renamed group').waitFor();
  await chatMenu('grouped-two'); await menu().getByRole('menuitem', { name: 'Mark as unread', exact: true }).click();
  await row(page, 'grouped-two').getByLabel('Unread', { exact: true }).waitFor({ state: 'attached' });
  await page.getByRole('button', { name: 'Section actions for Renamed group', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Mark all as read', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[data-app-action-sidebar-thread-id="local:grouped-two"] [aria-label="Unread"]'));
  assert.equal(fake.readStates.get('grouped-two')?.firstUnread, null);
  await page.getByRole('button', { name: 'Section actions for Renamed group', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Remove section', exact: true }).click();
  await page.getByRole('dialog', { name: 'Remove section?', exact: true }).getByRole('button', { name: 'Remove section', exact: true }).click();
  await section('Renamed group').waitFor({ state: 'detached' });
  await row(page, 'grouped-two').waitFor();
  assert.equal(fake.threads.has('grouped-two'), true);
  assert.equal(fake.archived.has('grouped-two'), false);
  checks.push('Section create, rename, mark-all-read and remove keep canonical membership and preserve chats.');
  await page.screenshot({ path: join(output, 'sidebar.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok((await row(page, 'error').boundingBox())!.x >= 0);
  await page.screenshot({ path: join(output, 'sidebar-narrow.png') });
  assert.deepEqual(errors, []);
  assert.equal(fake.calls('turn/start').length, 0);
  await writeFile(join(output, 'result.json'), JSON.stringify({ checks, pageErrors: errors, turnStarts: fake.calls('turn/start').length,
    errorColor, cli: 'disposable protocol fixture, no real Codex session', nativeReference: '26.1013.40934' }, null, 2));
  process.stdout.write(JSON.stringify({ checks, pageErrors: errors, output }, null, 2) + '\n');
} catch (error) {
  await page.screenshot({ path: join(output, 'failure.png') });
  await writeFile(join(output, 'failure.json'), JSON.stringify({ checks, pageErrors: errors, error: String(error),
    body: await page.locator('body').innerText() }, null, 2));
  throw error;
} finally {
  await browser.close();
  await new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); });
  connection.close(); await fake.close(); await rm(root, { recursive: true, force: true });
}
