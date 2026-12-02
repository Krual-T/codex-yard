// Run after build under /tmp/agents-workbench-heavy.lock. Disposable CLI and loopback provider only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { ThreadResponse } from '../lib/codex-protocol.ts';
import { createNativeWorkbench } from '../src/native/server.ts';
import { referenceTextElements } from '../src/workspace/composer-references.ts';
import { createCliResponsesFixture } from './cli-responses-fixture.ts';

const root = await mkdtemp('/tmp/yard-composer-references-'), codexHome = join(root, 'codex'), dataDir = join(root, 'data');
const evidence = resolve(process.env.YARD_REFERENCES_EVIDENCE ?? '.local/composer-references');
const skill = 'reference-fixture', skillPath = join(codexHome, 'skills', '中文 (skill)', 'SKILL.md');
await Promise.all([mkdir(join(skillPath, '..'), { recursive: true }), mkdir(dataDir), mkdir(evidence, { recursive: true }), mkdir(join(root, 'src'))]);
await writeFile(skillPath, `---\nname: ${skill}\ndescription: Composer references fixture\n---\nREFERENCE_SKILL_INSTRUCTION\n`);
await writeFile(join(root, 'src', '中文 (file).ts'), 'export const fixture = true;\n');
await writeFile(join(root, 'README.md'), '# Reference fixture\n\nA real workspace file.\n');
await writeFile(join(dataDir, 'projects.json'), JSON.stringify([{ name: 'References', path: root }]));
const bodies: string[] = [];
const provider = await createCliResponsesFixture(body => { bodies.push(body); return { text: 'References response ' + bodies.length }; });
await writeFile(join(codexHome, 'config.toml'), `model = "gpt-5.2-codex"
model_provider = "fixture"
approval_policy = "never"
sandbox_mode = "danger-full-access"
[features]
code_mode = false
[model_providers.fixture]
name = "References fixture"
base_url = "http://127.0.0.1:${provider.port}/v1"
wire_api = "responses"
requires_openai_auth = false
`);
const socketPath = join(root, 'backend.sock');
const cli = spawn(process.env.AGENTS_TEST_CODEX_BIN ?? 'codex', ['app-server', '--listen', 'unix://' + socketPath], {
  cwd: root, env: { PATH: process.env.PATH, CODEX_HOME: codexHome, LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'],
});
let cliLog = '', app: Awaited<ReturnType<typeof createNativeWorkbench>> | undefined, browser: Browser | undefined, page: Page | undefined;
cli.stdout.on('data', data => { cliLog = (cliLog + data).slice(-24000); });
cli.stderr.on('data', data => { cliLog = (cliLog + data).slice(-24000); });
const checks: string[] = [], errors: string[] = [], sends: Record<string, unknown>[] = [];
const report: Record<string, unknown> = { checks, errors, catalogs: 'synthetic Apps/MCP discovery; actual CLI files/chats/skills/send/history', sends };
async function until(check: () => boolean | Promise<boolean>, label: string) {
  for (let index = 0; index < 200; index++) { if (await check()) return; await delay(100); }
  throw new Error('Timed out: ' + label);
}
try {
  await until(async () => { try { await access(socketPath); return true; } catch { return false; } }, 'CLI');
  app = await createNativeWorkbench({ port: 0, dataDir, codexHome, workspace: root, socketPath, sourceWorkspace: true,
    hostCatalog: { hosts: [], projects: [], assignments: {} }, httpFetch: async () => new Response('Offline', { status: 503 }) });
  report.cli = app.control.server?.userAgent;
  const start = async (name: string) => {
    const { thread } = await app!.control.request<ThreadResponse>('thread/start', { cwd: root, historyMode: 'paginated' }, { mutating: true });
    await app!.control.request('thread/name/set', { threadId: thread.id, name }, { mutating: true }); return thread.id;
  };
  const id = await start('Composer references'), otherId = await start('Other reference chat');
  await app.control.request('turn/start', { threadId: otherId, input: [{ type: 'text', text: 'Seed other reference chat.', text_elements: [] }] }, { mutating: true });
  await until(async () => {
    const value = await app!.control.request<ThreadResponse>('thread/read', { threadId: otherId, includeTurns: true });
    return value.thread.turns?.at(-1)?.status === 'completed';
  }, 'saved reference chat');
  const initialBodies = bodies.length;
  browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'),
    headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  // The migrated composer must never load an original App UI JavaScript chunk.
  await page.route('**/assets/*.js', route => route.abort());
  const catalogRequests = new Map<string, string>();
  let failResources = false, delayedFileReply: (() => void) | undefined, holdFiles = false;
  const fileRequestIds = new Set<string>();
  await page.routeWebSocket('**/native-host', socket => {
    const backend = socket.connectToServer();
    socket.onMessage(bytes => {
      const message = JSON.parse(String(bytes)), request = message.request;
      if (message.type === 'mcp-request') {
        if (['app/list', 'mcpServerStatus/list'].includes(request.method)) catalogRequests.set(String(request.id), request.method);
        if (holdFiles && request.method === 'fuzzyFileSearch') fileRequestIds.add(String(request.id));
        if (request.method === 'turn/start') sends.push(structuredClone(request.params));
      }
      backend.send(bytes);
    });
    backend.onMessage(bytes => {
      const message = JSON.parse(String(bytes)), response = message.message;
      const method = message.type === 'mcp-response' ? catalogRequests.get(String(response?.id)) : undefined;
      if (method) {
        catalogRequests.delete(String(response.id));
        const result = method === 'app/list' ? { data: [{ id: 'connector_fixture', name: 'Fixture app', isEnabled: true, isAccessible: true }], nextCursor: null }
          : { data: [{ name: 'fixture', resources: [{ name: 'Fixture resource', uri: 'fixture:///中文?x=1' }] }], nextCursor: null };
        socket.send(JSON.stringify({ ...message, message: method !== 'app/list' && failResources
          ? { id: response.id, error: { code: -32000, message: 'Resource fixture disconnected' } } : { id: response.id, result } }));
      } else if (message.type === 'mcp-response' && fileRequestIds.delete(String(response?.id))) delayedFileReply = () => socket.send(bytes);
      else socket.send(bytes);
    });
  });
  const open = async (threadId = id) => {
    await page!.goto(app!.url + '/local/' + threadId, { waitUntil: 'commit' });
    await page!.locator('main [data-codex-composer=true]').first().waitFor({ timeout: 60000 });
  };
  const editor = () => page!.locator('main [data-codex-composer=true]').first();
  const replace = async (text: string) => {
    await editor().press('ControlOrMeta+a'); await editor().press('Backspace'); if (text) await page!.keyboard.insertText(text);
  };
  const menu = () => page!.getByRole('dialog', { name: 'Composer commands', exact: true });
  const option = (name: string) => menu().getByRole('option', { name, exact: true });
  const choose = async (trigger: string, name: string) => { await replace(trigger); await option(name).click(); };
  const chip = (kind: string) => editor().locator(`[data-composer-reference-kind="${kind}"]`);
  await open();
  await choose('$reference', skill);
  await editor().locator('[data-skill-name="reference-fixture"]').waitFor();
  await editor().press('End'); await page.keyboard.insertText(' @README');
  await option('README.md').click(); await chip('file').waitFor();
  assert.equal(await chip('file').getAttribute('data-composer-reference-path'), join(root, 'README.md'));
  await page.screenshot({ path: join(evidence, 'selected-skill-file.png') });
  await page.reload(); await editor().waitFor();
  await editor().locator('[data-skill-name="reference-fixture"]').waitFor(); await chip('file').waitFor();
  assert.equal(await chip('file').getAttribute('data-composer-reference-host'), 'local');
  await editor().press('ControlOrMeta+End'); await page.keyboard.insertText(' @Fixture');
  await option('Fixture app').click();
  await editor().press('End'); await page.keyboard.insertText(' @resource');
  await option('Fixture resource').click();
  await editor().press('End'); await page.keyboard.insertText(' @Other');
  await option('Other reference chat').click();
  for (const kind of ['file', 'app', 'resource', 'thread']) await chip(kind).waitFor();
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await page.getByText('References response ' + (initialBodies + 1), { exact: true }).waitFor({ timeout: 30000 });
  assert.match(bodies[initialBodies]!, /REFERENCE_SKILL_INSTRUCTION/);
  const firstInput = sends[0]!.input as Record<string, unknown>[];
  assert.ok(firstInput.some(part => part.type === 'skill' && part.path === skillPath));
  assert.ok(firstInput.some(part => part.type === 'mention' && part.path === 'app://connector_fixture'));
  assert.match(String(firstInput[0]!.text), new RegExp('thread://' + otherId));
  assert.deepEqual(firstInput[0]!.text_elements, referenceTextElements(String(firstInput[0]!.text)));
  const saved = await app.control.request<ThreadResponse>('thread/read', { threadId: id, includeTurns: true });
  assert.match(JSON.stringify(saved.thread.turns), /app:\/\/connector_fixture/);
  checks.push('$ skills and @ files/apps/MCP/chats insert atoms, survive reload and reach a real CLI with native skill/app parts and UTF-8 annotations.');

  await choose('@中文', 'src/中文 (file).ts'); await chip('file').waitFor();
  assert.equal(await chip('file').getAttribute('data-composer-reference-path'), join(root, 'src', '中文 (file).ts'));
  await choose('@', 'src'); await chip('directory').waitFor();
  await replace('Email person@example.com'); await menu().waitFor({ state: 'hidden' });
  await replace('Keep this @README'); await option('README.md').waitFor(); await editor().press('Escape');
  assert.equal(await editor().innerText(), 'Keep this @README');
  checks.push('Unicode file paths and folders use real discovery; email stays literal and Escape keeps the draft.');

  failResources = true;
  await replace('@'); await option('README.md').waitFor(); await menu().getByRole('alert').waitFor();
  await option('Fixture app').waitFor();
  failResources = false; await menu().getByRole('button', { name: 'Retry', exact: true }).click(); await option('Fixture resource').waitFor();
  checks.push('One failing catalog keeps other reference groups available and Retry reloads it.');

  holdFiles = true; await replace('@README');
  await until(() => !!delayedFileReply, 'held fuzzy reply'); await editor().press('Escape');
  await replace('Retained while switching'); await open(otherId); delayedFileReply?.(); holdFiles = false;
  await replace('Different conversation'); await menu().waitFor({ state: 'hidden' });
  assert.equal(await chip('file').count(), 0);
  checks.push('Late file discovery from a closed chat cannot replace another chat draft.');

  const token = '原生🙂TOKEN', annotated = 'Before ' + token + ' After';
  const from = Buffer.byteLength('Before '), to = from + Buffer.byteLength(token);
  await app.control.request('turn/start', { threadId: otherId, input: [{ type: 'text', text: annotated,
    text_elements: [{ byteRange: { start: from, end: to }, placeholder: '@Native fixture' }] }] }, { mutating: true });
  await until(async () => {
    const result = await app!.control.request<ThreadResponse>('thread/read', { threadId: otherId, includeTurns: true });
    return result.thread.turns?.at(-1)?.status === 'completed';
  }, 'annotated turn');
  await open(otherId);
  await page.getByRole('button', { name: 'Edit message', exact: true }).click();
  const editing = page.getByRole('textbox', { name: 'Edit message', exact: true });
  await editing.locator('[data-native-annotation]').waitFor();
  await editing.press('ControlOrMeta+Home'); await page.keyboard.insertText(token + ' 中文前缀 ');
  await page.locator('.yard-source-prompt-edit').getByRole('button', { name: 'Send', exact: true }).click();
  await until(() => sends.length >= 2, 'edited annotated send');
  const editInput = sends.at(-1)!.input as Record<string, unknown>[];
  const editedText = String(editInput[0]!.text), elements = editInput[0]!.text_elements as { byteRange: { start: number; end: number } }[];
  assert.equal(editedText, token + ' 中文前缀 ' + annotated);
  assert.equal(elements[0]!.byteRange.start, Buffer.byteLength(token + ' 中文前缀 Before '));
  checks.push('Native annotated history is editable and tracks the original atom after a duplicate token and Unicode prefix.');

  await open(); await replace('Keep my audio draft');
  await page.getByRole('button', { name: 'Add files and more', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await option('Files and folders').click();
  await (await chooser).setFiles({ name: 'recording.wav', mimeType: 'audio/wav', buffer: Buffer.from('RIFF fixture is rejected before audio is read') });
  await page.getByRole('button', { name: 'Preview recording.wav', exact: true }).waitFor();
  const beforeAudio = bodies.length;
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'does not advertise audio input' }).waitFor();
  assert.equal(await editor().innerText(), 'Keep my audio draft');
  assert.equal(bodies.length, beforeAudio);
  await page.getByRole('button', { name: 'Remove recording.wav', exact: true }).click();
  checks.push('Audio upload reaches the native attachment model; an unsupported model rejects before provider IO and retains the draft and file.');
  await page.emulateMedia({ colorScheme: 'dark' }); await page.setViewportSize({ width: 390, height: 844 });
  const closeSidebar = page.getByRole('button', { name: 'Close sidebar', exact: true });
  if (await closeSidebar.isVisible()) await closeSidebar.click();
  await replace('@'); await option('README.md').waitFor();
  const box = await menu().boundingBox();
  assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 390);
  await page.screenshot({ path: join(evidence, 'mention-mobile-dark.png') });
  checks.push('@ reference menus fit 390px dark screens.');
  assert.deepEqual(errors, []);
  report.ok = true;
} catch (error) {
  report.ok = false; report.error = error instanceof Error ? error.stack : String(error); process.exitCode = 1;
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => {});
    await writeFile(join(evidence, 'failure.txt'), await page.locator('body').ariaSnapshot().catch(() => 'Unavailable'));
  }
} finally {
  await writeFile(join(evidence, 'result.json'), JSON.stringify(report, null, 2));
  await writeFile(join(evidence, 'cli.log'), cliLog);
  await browser?.close(); await app?.close();
  if (cli.exitCode === null && cli.signalCode === null) { const closed = once(cli, 'close'); cli.kill('SIGTERM'); await closed; }
  await new Promise<void>(resolve => provider.server.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
  console.log(JSON.stringify(report, null, 2));
}
