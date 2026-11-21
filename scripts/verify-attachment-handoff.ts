// Disposable browser/backend fixture. Run after build under /tmp/agents-workbench-heavy.lock.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { createNativeWorkbench } from '../src/native/server.ts';
import { agentItem, createFakeCodex, fixtureThread, fixtureTurn } from '../test/fake-codex.ts';

const root = await mkdtemp('/tmp/yard-attachment-ui-');
const output = resolve(process.env.AGENTS_ATTACHMENT_EVIDENCE ?? '.local/attachment-handoff');
await mkdir(output, { recursive: true });
const fake = await createFakeCodex(root);
const ids = ['00000000-0000-4000-8000-000000000701', '00000000-0000-4000-8000-000000000702'];
for (const [i, id] of ids.entries()) fake.threads.set(id, fixtureThread(id, root, {
  name: 'Attachment fixture ' + i, turns: [fixtureTurn('previous-' + i, [agentItem('answer-' + i, 'Attachment response ' + i)])],
}));
fake.handlers.set('initialize', () => ({ userAgent: 'codex-tui/0.171.0 (Linux)' }));
fake.handlers.set('config/read', () => ({ config: { features: { plugins: false }, model: 'fixture-model' } }));
fake.handlers.set('fs/createDirectory', async params => {
  assert.ok(String(params.path).startsWith(root + '/'));
  await mkdir(String(params.path), { recursive: Boolean(params.recursive) }); return {};
});
fake.handlers.set('fs/getMetadata', async params => {
  assert.ok(String(params.path).startsWith(root + '/'));
  const info = await stat(String(params.path));
  return { isFile: info.isFile(), isDirectory: info.isDirectory(), isSymlink: false,
    createdAtMs: info.birthtimeMs, modifiedAtMs: info.mtimeMs };
});
const app = await createNativeWorkbench({ port: 0, sourceWorkspace: true, dataDir: join(root, 'data'),
  workspace: root, codexHome: join(root, 'codex'), socketPath: fake.socketPath,
  hostCatalog: { hosts: [], projects: [], assignments: {} }, httpFetch: async () => new Response('', { status: 503 }) });
const browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ??
  join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'), headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors: string[] = [], checks: string[] = [];
page.on('pageerror', error => errors.push(error.message));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGOUr7jDQApgIkn1qIZRDUNKAwCg2QGTvjpa/gAAAABJRU5ErkJggg==', 'base64');
const attempts = new Map<string, number>();
let releaseLate!: () => void;
const late = new Promise<void>(done => { releaseLate = done; });
await page.route('**/api/files/upload?**', async route => {
  const name = new URL(route.request().url()).searchParams.get('name')!;
  const count = (attempts.get(name) ?? 0) + 1; attempts.set(name, count);
  if (name === 'retry.png' && count === 1 || name === 'remove.png') {
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Fixture upload interrupted' }) });
  } else {
    if (name === 'late.png') await late;
    await route.continue();
  }
});
const editor = () => page.getByRole('textbox').last();
const send = () => page.getByRole('button', { name: 'Send message', exact: true });
const attachments = () => page.locator('[data-composer-attachments]');
async function paste(names: string[]) {
  await editor().evaluate((target, { names, bytes }) => {
    const data = new DataTransfer();
    for (const name of names) data.items.add(new File([new Uint8Array(bytes)], name, { type: 'image/png' }));
    target.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }, { names, bytes: [...png] });
}
async function open(id: string, i: number) {
  await page.goto(app.url + '/?initialRoute=' + encodeURIComponent('/local/' + id), { waitUntil: 'commit' });
  await page.getByText('Attachment response ' + i, { exact: true }).waitFor();
}
try {
  await open(ids[0], 0);
  await editor().fill('Keep this draft and every attachment.');
  await paste(['中文 空格.png', 'retry.png']);
  await page.getByRole('button', { name: 'Retry upload retry.png', exact: true }).waitFor();
  await attachments().getByRole('button', { name: '中文 空格.png', exact: true }).waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('[data-composer-attachments] img')]
    .some(image => image.naturalWidth === 16 && image.naturalHeight === 16));
  assert.equal(await attachments().getByText('retry.png', { exact: true }).count(), 1);
  assert.equal(await send().isDisabled(), true);
  await editor().press('Enter');
  assert.equal(fake.calls('turn/start').length, 0);
  assert.equal(await editor().innerText(), 'Keep this draft and every attachment.');
  await page.screenshot({ path: join(output, 'upload-failed.png') });
  checks.push('A failed paste stays beside successful attachments, retains the draft and blocks Enter/Send.');
  await page.getByRole('button', { name: 'Retry upload retry.png', exact: true }).click();
  await attachments().getByRole('button', { name: 'retry.png', exact: true }).waitFor();
  assert.equal(attempts.get('retry.png'), 2);
  await page.locator('input[type=file]').setInputFiles({ name: 'selected.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nfixture') });
  await attachments().getByRole('link', { name: 'selected.pdf', exact: true }).waitFor();
  await editor().press('Enter');
  const request = await fake.waitFor(message => message.method === 'turn/start' && message.params.threadId === ids[0]);
  const input = request.params.input as { type: string; path?: string; text?: string }[];
  const images = input.filter(part => part.type === 'localImage');
  assert.equal(images.length, 2);
  for (const image of images) assert.deepEqual(await readFile(image.path!), png);
  assert.match(input[0].text!, /selected\.pdf/);
  assert.equal(fake.calls('turn/start').length, 1);
  checks.push('Retry reuses the original bytes; paste plus file selection submits two images and a document once.');

  await open(ids[1], 1);
  await paste(['ready.png', 'remove.png']);
  await page.getByRole('button', { name: 'Retry upload remove.png', exact: true }).waitFor();
  await attachments().getByRole('button', { name: 'ready.png', exact: true }).waitFor();
  await editor().fill('Explicitly remove the failed item.');
  assert.equal(await send().isDisabled(), true);
  await page.getByRole('button', { name: 'Remove remove.png', exact: true }).click();
  assert.equal(await send().isEnabled(), true);
  assert.equal(await page.getByRole('alert').filter({ hasText: 'Fixture upload interrupted' }).count(), 0);
  checks.push('Explicitly removing a failed item releases Send and clears its error.');

  await paste(['late.png']);
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="Uploading"]').length === 1);
  await page.locator('[data-app-action-sidebar-thread-row]').filter({ hasText: 'Attachment fixture 0' }).first().click();
  await page.getByText('Attachment response 0', { exact: true }).waitFor();
  releaseLate();
  await page.waitForResponse(response => response.url().includes('/api/files/upload?') && response.url().includes('late.png'));
  assert.equal(await attachments().getByText('late.png', { exact: true }).count(), 0);
  checks.push('A late upload result cannot attach a file to the newly selected conversation.');
  assert.deepEqual(errors, []);
  await writeFile(join(output, 'result.json'), JSON.stringify({ ok: true, checks, errors, attempts: Object.fromEntries(attempts) }, null, 2));
  console.log(JSON.stringify({ ok: true, checks, errors }));
} catch (error) {
  await page.screenshot({ path: join(output, 'failure.png') });
  await writeFile(join(output, 'failure.txt'), await page.locator('body').ariaSnapshot());
  throw error;
} finally {
  releaseLate(); await browser.close(); await app.close(); await fake.close(); await rm(root, { recursive: true, force: true });
}
