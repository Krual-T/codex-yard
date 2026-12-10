// Run under /tmp/agents-workbench-heavy.lock. Uses disposable real CLI backends,
// loopback model responses and a private browser; no account or shared daemon.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createConnection, createServer as socketServer } from 'node:net';
import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import type { Page } from 'playwright-core';
import { CodexConnection } from '../lib/codex.ts';
import { createNativeWorkbench } from '../src/native/server.ts';
import { parseWorkspaceThreadRoute } from '../src/native/history-startup.ts';
import { record } from '../src/native/protocol.ts';
import type { ObjectValue } from '../src/native/protocol.ts';
import type { Page as RpcPage, TurnSummary } from '../lib/codex-protocol.ts';
import { fileTransferLimit } from '../src/native/file-limits.ts';
import { attachedPrompt } from '../src/workspace/composer-input.ts';

const root = await mkdtemp('/tmp/yard-paste-'), dataDir = join(root, 'data');
const pastedTextOnly = process.argv.includes('--pasted-text-only');
const sourceWorkspace = pastedTextOnly || process.argv.includes('--source-workspace');
const output = resolve(process.env.AGENTS_PASTE_EVIDENCE ?? '.local/file-paste');
await Promise.all([mkdir(dataDir), mkdir(output, { recursive: true })]);
if (process.env.AGENTS_TEST_CONFIGURATION_SNAPSHOT) await cp(process.env.AGENTS_TEST_CONFIGURATION_SNAPSHOT, join(dataDir, 'configuration-snapshot'), { recursive: true });
const report: ObjectValue = { renderer: sourceWorkspace ? 'React workspace' : '26.1013.40934', provider: 'loopback scripted Responses', checks: [], errors: [] };
const checks = report.checks as string[], errors = report.errors as string[];
let replies = 0;
const modelRequests: string[] = [];
const provider = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  modelRequests.push(Buffer.concat(chunks).toString('utf8'));
  const id = 'paste-response-' + ++replies;
  const item = { id: 'paste-message-' + replies, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'PASTE_READY', annotations: [] }] };
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const [type, data] of [
    ['response.created', { response: { id, object: 'response', status: 'in_progress', output: [] } }],
    ['response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress' } }],
    ['response.output_item.done', { output_index: 0, item }],
    ['response.completed', { response: { id, object: 'response', status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }],
  ] as const) response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  response.end();
});
await new Promise<void>(done => provider.listen(0, '127.0.0.1', done));
const providerPort = (provider.address() as import('node:net').AddressInfo).port;
const backends: { home: string; socket: string; child: ReturnType<typeof spawn>; connection: CodexConnection; threadId: string; log: string }[] = [];
let app: Awaited<ReturnType<typeof createNativeWorkbench>> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let page: Page | undefined;
let sshd: ReturnType<typeof spawn> | undefined, sshLog = '';
const originalPath = process.env.PATH;
const releases: (() => void)[] = [];
async function until(predicate: () => Promise<boolean> | boolean, label: string) {
  for (let i = 0; i < 600; i++) { if (await predicate()) return; await delay(100); }
  throw new Error('Timed out: ' + label);
}
type InputFile = { name: string; data: string; type: string; size?: number };
async function paste(selected: InputFile[], kind: 'paste' | 'drop' = 'paste') {
  const editor = page!.locator('.ProseMirror[contenteditable=true]').last();
  await editor.evaluate((element, { selected, kind }) => {
    const data = new DataTransfer();
    for (const file of selected) data.items.add(new File([file.size == null ? Uint8Array.from(atob(file.data), char => char.charCodeAt(0)) : new Uint8Array(file.size).fill(37)], file.name, { type: file.type }));
    element.dispatchEvent(kind === 'paste' ? new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data })
      : new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  }, { selected, kind });
}
try {
  if (process.env.AGENTS_TEST_MASKED_APP) { assert.deepEqual(await readdir(process.env.AGENTS_TEST_MASKED_APP), []); report.desktopInstallationUnavailable = true; }
  for (const name of ['local', 'remote']) {
    const home = join(root, name); await mkdir(home);
    await writeFile(join(home, 'config.toml'), `model="gpt-5.2-codex"\nmodel_provider="fixture"\napproval_policy="never"\nsandbox_mode="danger-full-access"\n[model_providers.fixture]\nname="Paste fixture"\nbase_url="http://127.0.0.1:${providerPort}/v1"\nwire_api="responses"\nrequires_openai_auth=false\n[features]\ncode_mode=false\n`);
    const socket = join(root, name + '.sock');
    const child = spawn(process.env.AGENTS_TEST_CODEX_BIN ?? 'codex', ['app-server', '--listen', 'unix://' + socket], {
      env: { PATH: process.env.PATH, CODEX_HOME: home, LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const connection = new CodexConnection(socket), backend = { home, socket, child, connection, threadId: '', log: '' }; backends.push(backend);
    child.stdout!.on('data', chunk => { backend.log += chunk; }); child.stderr!.on('data', chunk => { backend.log += chunk; });
    await until(async () => { try { await access(socket); return true; } catch { if (child.exitCode != null) throw new Error(backend.log); return false; } }, 'CLI socket');
    await connection.connect();
    const { thread } = await connection.request('thread/start', { cwd: root }); backend.threadId = thread.id;
    await connection.request('thread/name/set', { threadId: thread.id, name: 'File paste ' + name });
    await connection.request('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'Reply PASTE_READY' }] }, { mutating: true });
    await until(async () => (await connection.request<RpcPage<TurnSummary>>('thread/turns/list', { threadId: thread.id, itemsView: 'full' })).data.some(turn => turn.status === 'completed'), 'fixture reply');
  }
  const local = backends[0]!, remote = backends[1]!, remoteId = 'remote-ssh-discovered:paste';
  const remoteProjectName = 'SSH new chat project';
  const remoteProjectRoot = join(root, 'ssh-workspace');
  const remoteProject = pastedTextOnly ? await (async () => {
    await mkdir(remoteProjectRoot);
    return (await remote.connection.request<{ project: { id: string } }>('project/create',
      { name: remoteProjectName, roots: [{ path: remoteProjectRoot }], idempotencyKey: 'ssh-new-chat-project' })).project;
  })() : undefined;
  const listener = socketServer(); await new Promise<void>(done => listener.listen(0, '127.0.0.1', done));
  const sshPort = (listener.address() as import('node:net').AddressInfo).port; await new Promise<void>(done => listener.close(() => done()));
  const execute = promisify(execFile), hostKey = join(root, 'host-key'), clientKey = join(root, 'client-key');
  for (const key of [hostKey, clientKey]) await execute('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
  await writeFile(join(root, 'authorized_keys'), await readFile(clientKey + '.pub'), { mode: 0o600 });
  await writeFile(join(root, 'known_hosts'), `[127.0.0.1]:${sshPort} ${await readFile(hostKey + '.pub', 'utf8')}`, { mode: 0o600 });
  await writeFile(join(root, 'sshd.conf'), `Port ${sshPort}\nListenAddress 127.0.0.1\nHostKey ${hostKey}\nPidFile ${root}/sshd.pid\nAuthorizedKeysFile ${root}/authorized_keys\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nUsePAM no\nStrictModes no\nPermitTTY no\n`, { mode: 0o600 });
  sshd = spawn(process.env.AGENTS_TEST_SSHD ?? '/usr/sbin/sshd', ['-D', '-e', '-f', join(root, 'sshd.conf')], { stdio: ['ignore', 'pipe', 'pipe'] });
  sshd.stderr!.on('data', chunk => { sshLog += chunk; });
  await until(() => { if (sshd!.exitCode !== null) throw new Error(sshLog); return sshLog.includes('Server listening'); }, 'temporary SSH server');
  await mkdir(join(root, 'bin'));
  await writeFile(join(root, 'bin', 'ssh'), `#!/bin/sh\nexec /usr/bin/ssh -F /dev/null -o StrictHostKeyChecking=yes -o UserKnownHostsFile=${root}/known_hosts -o IdentitiesOnly=yes "$@"\n`, { mode: 0o700 });
  process.env.PATH = join(root, 'bin') + ':' + originalPath;
  await writeFile(join(dataDir, 'native-state.json'), JSON.stringify({ globals: { 'remote-connection-auto-connect-by-host-id': { [remoteId]: true } } }));
  if (pastedTextOnly) await writeFile(join(dataDir, 'projects.json'), JSON.stringify([{ name: 'Paste draft project', path: root }]));
  app = await createNativeWorkbench({ port: 0, sourceWorkspace, dataDir, codexHome: local.home, socketPath: local.socket, workspace: root,
    hostCatalog: { hosts: [{ hostId: remoteId, displayName: 'Paste SSH fixture', sshAlias: null, sshHost: userInfo().username + '@127.0.0.1', sshPort, identity: clientKey }], projects: [], assignments: {} },
    sshStream: (_host, onPaths) => { onPaths?.({ homeDirectory: root, codexHome: remote.home }); return createConnection(remote.socket); },
    httpFetch: async () => new Response('Offline fixture', { status: 503 }) });
  report.cli = app.control.server?.userAgent;
  browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
  if (pastedTextOnly) await page.route(/\/(?:workbench-pinned-entry|app-initial-[\w-]+)\.js(?:\?|$)/, route => route.abort());
  await page.addLocatorHandler(page.getByRole('button', { name: /^(Continue with current model|继续使用当前模型)$/ }), button => button.click());
  const uploads: { fsPath: string }[] = [], calls: { hostId: string; method: string; params: ObjectValue }[] = [];
  const copyRequests = new Set<string>(), copies: ObjectValue[][] = [];
  // Observe the tiny result inside the page: Chromium's inspector discards
  // response bodies when the associated request exceeds its cache budget.
  await page.exposeFunction('yardObserveUpload', (ok: boolean, value: { fsPath: string }) => {
    if (ok) uploads.push(value); else if (record(value).error !== 'PASTED_UPLOAD_FAILURE') errors.push('Upload: ' + JSON.stringify(value));
  });
  await page.addInitScript(() => {
    const fetch = window.fetch;
    window.fetch = async (...args) => {
      const response = await fetch(...args);
      if (String(args[0]).includes('/api/files/upload?')) {
        await (window as unknown as { yardObserveUpload: (ok: boolean, value: unknown) => Promise<void> }).yardObserveUpload(response.ok, await response.clone().json());
      }
      return response;
    };
  });
  await page.routeWebSocket('**/native-host', route => {
    const server = route.connectToServer();
    route.onMessage(raw => { const m = record(JSON.parse(String(raw))); if (m.type === 'mcp-request' || m.type === 'thread-prewarm-start') calls.push({ hostId: String(m.hostId ?? 'local'), ...record(m.request) } as typeof calls[number]); if (m.type === 'fetch' && String(m.url).endsWith('/upload-local-file-attachments')) copyRequests.add(String(m.requestId)); server.send(raw); });
    server.onMessage(raw => { const m = record(JSON.parse(String(raw))); if (copyRequests.has(String(m.requestId))) { if (m.responseType === 'success') copies.push(m.body as ObjectValue[]); else errors.push('SSH copy: ' + String(m.error)); } route.send(raw); });
  });
  const open = async (backend: typeof local, hostId = 'local') => {
    await page!.goto(app!.url + '/?initialRoute=' + encodeURIComponent('/local/' + backend.threadId + (hostId === 'local' ? '' : '?hostId=' + hostId)), { waitUntil: 'domcontentloaded' });
    await page!.getByText('PASTE_READY', { exact: true }).first().waitFor({ timeout: 30000 });
    await page!.locator('.ProseMirror[contenteditable=true]').last().waitFor();
  };
  const editor = page.locator('.ProseMirror[contenteditable=true]').last();
  if (pastedTextOnly) {
    const cards = page.locator('[data-composer-attachments] [data-pasted-text-attachment]');
    const sample = (length: number) => '粘贴请求🙂\n' + 'x'.repeat(length - '粘贴请求🙂\n'.length - 1) + '\n';
    const editorText = () => editor.evaluate(element => [...element.children].map(node => node.textContent).join('\n'));
    const pasteText = async (text: string) => {
      await page!.evaluate(text => navigator.clipboard.writeText(text), text);
      await editor.focus(); await editor.press('Control+V');
    };
    const ready = () => cards.getByRole('link', { name: 'Pasted text.txt', exact: true }).waitFor();
    const remove = () => cards.getByRole('button', { name: 'Remove Pasted text.txt', exact: true }).click();
    const move = () => cards.getByRole('button', { name: 'Move Pasted text.txt to composer', exact: true }).click();
    const waitSaved = () => until(() => page!.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem('native-atoms') ?? '{}')
      ['yard-recovered-composer-files-v1'] ?? {}).includes('characterCount')), 'saved pasted draft metadata');
    await page.goto(app.url + '/?initialRoute=%2F', { waitUntil: 'domcontentloaded' });
    await editor.waitFor();
    await page.evaluate(async () => {
      const host = window as unknown as {
        workbenchStartupSidebar: { load(): Promise<{ projects: { id: string }[] }> };
        workbenchSelectLocalProject(id: string): Promise<unknown>;
      };
      const { projects } = await host.workbenchStartupSidebar.load();
      if (!projects[0]) throw new Error('Missing pasted draft project');
      await host.workbenchSelectLocalProject(projects[0].id);
    });
    await page.reload({ waitUntil: 'domcontentloaded' }); await editor.waitFor();
    await page.locator('.yard-source-home-project').waitFor();
    await editor.fill('Keep the home request.'); await pasteText(sample(5000)); await ready(); await waitSaved();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('.yard-source-home-project').waitFor(); await ready();
    assert.equal(await editorText(), 'Keep the home request.');
    assert.ok((await cards.innerText()).includes('5,000 characters'));
    await move(); await cards.waitFor({ state: 'detached' });
    assert.ok((await editorText()).startsWith('Keep the home request.'));
    assert.ok((await editorText()).endsWith(sample(5000)));
    await editor.fill('');
    checks.push('A new-chat draft with a saved project survives async project loading after reload, retaining its request and exact pasted file');
    await open(local);
    await pasteText(sample(4999));
    assert.equal(await editorText(), sample(4999)); assert.equal(await cards.count(), 0);
    await editor.fill('');
    for (const length of [5000, 6000, 25000, 25001]) {
      await pasteText(sample(length)); await ready();
      assert.equal(await editorText(), '');
      assert.equal(await cards.count(), 1);
      assert.ok((await cards.innerText()).includes(length.toLocaleString() + ' characters'));
      assert.ok((await cards.locator('.yard-source-pasted-text-preview').innerText()).startsWith('粘贴请求🙂'));
      assert.equal(await cards.getByRole('button', { name: 'Move Pasted text.txt to composer' }).isEnabled(), length <= 25000);
      if (length === 5000) await page.screenshot({ path: join(output, 'pasted-text-card.png') });
      if (length <= 25000) {
        await move(); await cards.waitFor({ state: 'detached' });
        assert.equal(await editorText(), sample(length));
        await editor.press('Control+Z'); assert.equal(await editorText(), '');
        await editor.press('Control+Shift+Z'); assert.equal(await editorText(), sample(length));
        await editor.fill('');
      } else await remove();
    }
    checks.push('Real Ctrl+V: 4,999 remains inline; 5,000/6,000 fold; 25,000 restores and 25,001 stays a file; restore preserves UTF-8, newlines and undo/redo');

    await editor.fill('Summarize this request.'); await pasteText(sample(5000)); await ready(); await waitSaved();
    await page.reload({ waitUntil: 'domcontentloaded' }); await ready();
    assert.equal(await editorText(), 'Summarize this request.');
    assert.ok((await cards.innerText()).includes('5,000 characters'));
    await move(); await cards.waitFor({ state: 'detached' });
    assert.ok((await editorText()).includes(sample(5000).trimEnd()));
    assert.ok((await editorText()).startsWith('Summarize this request.'));
    await editor.fill('');
    checks.push('Reload restores the short request, pasted-file marker, excerpt and count; moving the saved file back reads its full original bytes');

    await page.route('**/api/files/upload?**', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"PASTED_UPLOAD_FAILURE"}' }));
    await pasteText(sample(6000));
    await cards.getByRole('button', { name: 'Retry upload Pasted text.txt', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Send message', exact: true }).isDisabled(), true);
    await page.unroute('**/api/files/upload?**');
    await cards.getByRole('button', { name: 'Retry upload Pasted text.txt', exact: true }).click(); await ready();
    await remove();
    await page.route('**/api/files/upload?**', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"PASTED_UPLOAD_FAILURE"}' }));
    await pasteText(sample(5000));
    await cards.getByRole('button', { name: 'Retry upload Pasted text.txt', exact: true }).waitFor();
    await move(); await cards.waitFor({ state: 'detached' });
    assert.equal(await editorText(), sample(5000)); await editor.fill('');
    await page.unroute('**/api/files/upload?**');
    checks.push('Failed pasted uploads block Send, retry the original bytes, and can be moved back before any file has been staged');

    for (const [backend, hostId] of [[local, 'local'], [remote, remoteId]] as const) {
      await open(backend, hostId);
      await editor.fill(''); await pasteText(sample(6000)); await ready(); await waitSaved();
      await page.reload({ waitUntil: 'domcontentloaded' }); await ready();
      await move(); await cards.waitFor({ state: 'detached' });
      assert.equal(await editorText(), sample(6000));
      await editor.fill(''); await pasteText(sample(6000)); await ready();
      const before = calls.length;
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await until(() => calls.slice(before).some(call => call.hostId === hostId && call.method === 'turn/start'), 'paste-only send on ' + hostId);
      const sent = calls.slice(before).find(call => call.hostId === hostId && call.method === 'turn/start')!;
      const prompt = String(record((sent.params.input as unknown[])[0]).text);
      const parsed = attachedPrompt(prompt);
      assert.equal(parsed.text, ''); assert.equal(parsed.attachments.length, 1); assert.ok(parsed.attachments[0]!.pastedText);
      assert.equal(await readFile(parsed.attachments[0]!.path, 'utf8'), sample(6000));
      assert.match(prompt, /Pasted text contains the user's request\./);
      assert.ok(!prompt.includes(sample(6000)), 'long text stays in the file');
      if (hostId === remoteId) assert.ok(parsed.attachments[0]!.path.startsWith(remote.home + '/attachments/'));
      await until(() => modelRequests.some(body => body.includes(parsed.attachments[0]!.path) && body.includes("Pasted text contains the user's request.")), 'pasted-request role reaches the real CLI provider');
      await until(async () => (await backend.connection.request('thread/read', { threadId: backend.threadId, includeTurns: false })).thread.status?.type !== 'active', 'pasted turn completes');
    }
    checks.push('Local and real OpenSSH transfer: refresh/restore and paste-only send preserve exact UTF-8 bytes; real CLI forwards the file path and request role to the model provider');

    await open(local); await editor.fill('Keep my short request.'); await pasteText(sample(5000)); await ready();
    await page.locator('input[type=file]:not([webkitdirectory])').setInputFiles({ name: 'reference.txt', mimeType: 'text/plain', buffer: Buffer.from('Reference document') });
    await page.locator('a[download="reference.txt"]').waitFor({ state: 'attached' });
    const before = calls.length;
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await until(() => calls.slice(before).some(call => call.method === 'turn/start'), 'mixed document send');
    const sent = calls.slice(before).find(call => call.method === 'turn/start')!;
    const prompt = attachedPrompt(String(record((sent.params.input as unknown[])[0]).text));
    assert.equal(prompt.text, 'Keep my short request.');
    assert.equal(prompt.attachments.filter(file => file.pastedText).length, 1);
    assert.equal(prompt.attachments.filter(file => !file.pastedText).length, 1);
    await until(async () => (await local.connection.request('thread/read', { threadId: local.threadId, includeTurns: false })).thread.status?.type !== 'active', 'mixed turn completes');
    checks.push('Mixed ordinary documents and pasted content keep their respective roles alongside the user’s short request');

    await open(local); await editor.fill('Keep this text.'); await pasteText(sample(5000)); await ready();
    await page.route('**/api/files/content?**', route => route.fulfill({ status: 503, body: 'Fixture read interrupted' }));
    await move(); await cards.getByRole('alert').filter({ hasText: 'Could not read pasted text' }).waitFor();
    assert.equal(await editorText(), 'Keep this text.');
    assert.equal(await cards.count(), 1);
    await page.unroute('**/api/files/content?**');
    checks.push('A failed restore read shows an error and retains both the card and existing request');
    let releaseRead!: () => void;
    const reading = new Promise<void>(done => { releaseRead = done; }); releases.push(releaseRead);
    let readRequested = false;
    await page.route('**/api/files/content?**', async route => { readRequested = true; await reading; await route.continue(); });
    await move(); await until(() => readRequested, 'held pasted file read');
    await remove(); await cards.waitFor({ state: 'detached' });
    const readResponse = page.waitForResponse(response => response.url().includes('/api/files/content?'));
    releaseRead(); await readResponse; await page.unroute('**/api/files/content?**');
    assert.equal(await editorText(), 'Keep this text.');
    checks.push('Removing a pasted card while its restore read is pending discards the late text');

    await open(local); await editor.fill('');
    let releaseUpload!: () => void;
    const held = new Promise<void>(done => { releaseUpload = done; }); releases.push(releaseUpload);
    let requested = false;
    await page.route('**/api/files/upload?**', async route => { requested = true; await held; await route.continue(); });
    await pasteText(sample(5000)); await until(() => requested, 'held pasted upload');
    await page.locator('[data-app-action-sidebar-thread-row]').filter({ hasText: 'File paste remote' }).first().click();
    await editor.waitFor();
    const count = uploads.length;
    releaseUpload(); await until(() => uploads.length > count, 'released pasted upload');
    await page.unroute('**/api/files/upload?**');
    assert.equal(await cards.count(), 0); assert.equal(await editorText(), '');
    checks.push('Switching conversation during a pasted upload discards its late result without changing the new editor');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
    await page.getByRole('button', { name: 'Show sidebar', exact: true }).waitFor();
    await pasteText(sample(5000)); await ready();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: join(output, 'pasted-text-mobile.png') });
    checks.push('The pasted card and its controls stay within the narrow composer');

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Show sidebar', exact: true }).click();
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    const home = page.getByRole('textbox', { name: 'Do anything', exact: true });
    await home.fill('Keep the local home draft.');
    const projectName = remoteProjectName + ' (Paste SSH fixture)';
    const remoteNew = page.getByRole('button', { name: 'Start new chat in ' + remoteProjectName, exact: true });
    await page.getByRole('button', { name: remoteProjectName, exact: true }).hover();
    await remoteNew.click();
    const remoteChoice = page.getByRole('button', { name: 'Change project: ' + projectName, exact: true });
    await remoteChoice.waitFor();
    assert.equal((await home.innerText()).trim(), '');
    const firstMessage = 'Send the first SSH project message.';
    await home.fill(firstMessage);
    await paste([{ name: 'first-ssh.txt', type: 'text/plain', data: Buffer.from('first SSH attachment').toString('base64') }]);
    const firstAttachment = page.locator('a[download="first-ssh.txt"]');
    await firstAttachment.waitFor({ state: 'attached' });
    await page.getByRole('button', { name: "Don't work in a project", exact: true }).click();
    assert.equal(await home.innerText(), 'Keep the local home draft.');
    assert.equal(await firstAttachment.count(), 0);
    await page.getByRole('button', { name: 'Choose project', exact: true }).click();
    await page.getByRole('button', { name: projectName, exact: true }).click();
    assert.equal(await home.innerText(), firstMessage);
    await firstAttachment.waitFor({ state: 'attached' });
    await page.screenshot({ path: join(output, 'remote-new-chat.png') });
    const firstCall = calls.length;
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await page.getByText('PASTE_READY', { exact: true }).waitFor({ timeout: 30_000 });
    const route = parseWorkspaceThreadRoute(new URL(page.url()).searchParams.get('initialRoute') ?? '');
    assert.equal(route?.hostId, remoteId);
    assert.notEqual(route?.threadId, remote.threadId);
    const writes = calls.slice(firstCall).filter(call => call.method === 'thread/start' || call.method === 'turn/start');
    assert.deepEqual(writes.map(call => [call.hostId, call.method]), [[remoteId, 'thread/start'], [remoteId, 'turn/start']]);
    assert.equal(writes[0]!.params.cwd, remoteProjectRoot);
    assert.equal(writes[0]!.params.projectId, remoteProject!.id);
    const firstPrompt = attachedPrompt(String(record((writes[1]!.params.input as unknown[])[0]).text));
    assert.equal(firstPrompt.text, firstMessage);
    assert.equal(firstPrompt.attachments.length, 1);
    assert.ok(firstPrompt.attachments[0]!.path.startsWith(remote.home + '/attachments/'));
    assert.equal(await readFile(firstPrompt.attachments[0]!.path, 'utf8'), 'first SSH attachment');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByText('PASTE_READY', { exact: true }).waitFor();
    checks.push('New SSH project chat uses the shared project row and picker, isolates local drafts, and saves the first reply and attachment on the remote CLI');
  } else {
  const selected: InputFile[] = [
    { name: '中文说明.txt', type: 'text/plain', data: Buffer.from('文件粘贴\n').toString('base64') },
    { name: '同名.bin', type: 'application/octet-stream', data: Buffer.from([0, 255, 17]).toString('base64') },
    { name: '同名.bin', type: 'application/octet-stream', data: Buffer.from([17, 255, 0]).toString('base64') },
  ];
  await open(local); await paste(selected);
  await until(() => uploads.length === selected.length, 'ordinary file uploads');
  for (const file of selected) await page.getByText(file.name, { exact: true }).first().waitFor();
  for (const file of selected) assert.ok((await Promise.all(uploads.map(u => readFile(u.fsPath)))).some(bytes => bytes.equals(Buffer.from(file.data, 'base64'))));
  assert.equal(new Set(uploads.map(u => u.fsPath)).size, selected.length);
  checks.push('DOM file paste: Chinese name and equal filenames with distinct bytes attach through the native composer');
  const word = await readFile(resolve('vendor/codex-app/26.1013.40934/webview/assets/project-brief-e08b85749970.docx'));
  await paste([{ name: '拖入的文档.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: word.toString('base64') }], 'drop');
  await page.getByText('拖入的文档.docx', { exact: true }).first().waitFor();
  await until(() => uploads.length === selected.length + 1, 'dropped Word upload');
  assert.deepEqual(await readFile(uploads.at(-1)!.fsPath), word);
  checks.push('DOM file drop: a Word document attaches with exact bytes');
  const large: InputFile = { name: '64MiB附件.bin', type: 'application/octet-stream', data: '', size: fileTransferLimit };
  await paste([large]);
  await until(() => uploads.length === selected.length + 2, '64 MiB local upload');
  await page.getByText(large.name, { exact: true }).first().waitFor();
  assert.ok((await readFile(uploads.at(-1)!.fsPath)).equals(Buffer.alloc(fileTransferLimit, 37)), '64 MiB local bytes match');
  checks.push('64 MiB local file attaches with exact bytes at the supported size boundary');
  await page.evaluate(() => navigator.clipboard.writeText('TRUSTED_TEXT ')); await editor.click(); await editor.press('Control+V');
  assert.match(await editor.innerText(), /TRUSTED_TEXT/);
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 80;
    canvas.getContext('2d')!.fillRect(0, 0, 80, 80);
    const png = await new Promise<Blob>(done => canvas.toBlob(blob => done(blob!), 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  });
  await editor.press('Control+V');
  await until(() => uploads.length === selected.length + 3, 'trusted image upload');
  await page.waitForFunction(() => [...document.images].some(image => image.naturalWidth === 80 && image.naturalHeight === 80));
  await page.screenshot({ path: join(output, 'local-files.png') });
  await editor.fill('Send local files'); await editor.press('Enter');
  await until(() => calls.some(call => call.method === 'turn/start'), 'local send');
  const localInput = JSON.stringify(calls.find(call => call.method === 'turn/start')!.params.input);
  for (const upload of uploads) assert.ok(localInput.includes(upload.fsPath), 'native local payload includes staged path');
  checks.push('trusted Ctrl+V text and image paste both work; native turn/start includes all local file and image paths');

  await open(remote, remoteId); const remoteStart = uploads.length;
  await paste([selected[0]!, large]);
  await until(() => copies.length > 0, 'SSH copy completion');
  await page.getByText(selected[0]!.name, { exact: true }).first().waitFor();
  await page.getByText(large.name, { exact: true }).first().waitFor({ timeout: 60000 });
  await until(() => uploads.length === remoteStart + 2, 'SSH staging');
  const directories = await readdir(join(remote.home, 'attachments'));
  const remotePaths: string[] = [];
  for (const file of [selected[0]!, large]) {
    const paths = directories.map(directory => join(remote.home, 'attachments', directory, file.name));
    const target = (await Promise.all(paths.map(async path => { try { await access(path); return path; } catch { return null; } }))).find(path => path != null)!;
    assert.ok(target, 'file exists in the selected remote CODEX_HOME'); remotePaths.push(target);
    assert.ok((await readFile(target)).equals(file.size == null ? Buffer.from(file.data, 'base64') : Buffer.alloc(file.size, 37)), 'SSH bytes match');
  }
  assert.equal(calls.filter(call => call.hostId === remoteId && call.method === 'fs/writeFile').length, 0, 'attachment bytes never traverse the browser WebSocket');
  await editor.fill('Send remote file'); await editor.press('Enter');
  await until(() => calls.some(call => call.hostId === remoteId && call.method === 'turn/start'), 'remote send');
  const remoteInput = JSON.stringify(calls.find(call => call.hostId === remoteId && call.method === 'turn/start')!.params.input);
  for (const path of remotePaths) assert.ok(remoteInput.includes(path));
  for (const upload of uploads.slice(remoteStart)) assert.ok(!remoteInput.includes(upload.fsPath));
  checks.push('separate real CLI with loopback RPC and real OpenSSH binary transfer: small and 64 MiB files preserve bytes; native send uses remote paths without large browser WebSocket frames');

  await open(local); const errorStart = uploads.length;
  await page.route('**/api/files/uploads', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"PASTE_UPLOAD_FAILURE"}' }));
  await paste([{ ...selected[0]!, name: 'failed.txt' }]);
  await page.getByText('PASTE_UPLOAD_FAILURE', { exact: true }).waitFor();
  assert.equal(uploads.length, errorStart);
  await page.unroute('**/api/files/uploads');
  await paste([{ ...selected[0]!, name: 'retry.txt' }]);
  await page.getByText('retry.txt', { exact: true }).first().waitFor();
  checks.push('upload failure is visible and a subsequent file paste succeeds');

  let releaseUpload!: () => void;
  const held = new Promise<void>(done => { releaseUpload = done; }); let requested = false;
  await page.route('**/api/files/upload?**', async route => { requested = true; await held; await route.continue(); });
  await paste([{ ...selected[0]!, name: 'late.txt' }]);
  await until(() => requested, 'held upload');
  await page.locator('[data-app-action-sidebar-thread-row]').filter({ hasText: 'File paste remote' }).first().click();
  await page.getByText('PASTE_READY', { exact: true }).first().waitFor();
  releaseUpload(); await until(() => uploads.some(upload => upload.fsPath.endsWith('/late.txt')), 'released upload');
  await page.unroute('**/api/files/upload?**');
  assert.equal(await page.getByText('late.txt', { exact: true }).count(), 0);
  checks.push('same-page conversation switch while an upload is pending discards the stale attachment');
  }
  assert.deepEqual(errors, []); report.ok = true;
} catch (error) {
  report.ok = false; report.failure = String(error);
  if (page) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  releases.forEach(release => release());
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  await browser?.close(); await app?.close();
  if (sshd && sshd.exitCode === null) { sshd.kill('SIGTERM'); await once(sshd, 'exit'); }
  process.env.PATH = originalPath;
  await writeFile(join(output, 'sshd.log'), sshLog);
  for (const backend of backends) {
    backend.connection.close();
    if (backend.child.exitCode === null) { backend.child.kill('SIGTERM'); await once(backend.child, 'exit'); }
    await writeFile(join(output, backend.home.split('/').at(-1)! + '-daemon.log'), backend.log);
  }
  await new Promise<void>(done => provider.close(() => done()));
  await rm(root, { recursive: true, force: true });
  console.log(JSON.stringify(report));
}
