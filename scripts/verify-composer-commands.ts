// Run after building, under /tmp/agents-workbench-heavy.lock. No personal account.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { ThreadResponse, ThreadSettingsResponse } from '../lib/codex-protocol.ts';
import { createNativeWorkbench } from '../src/native/server.ts';
import { createCliResponsesFixture } from './cli-responses-fixture.ts';

const root = await mkdtemp('/tmp/yard-commands-'), codexHome = join(root, 'codex'), dataDir = join(root, 'data');
const evidence = resolve(process.env.AGENTS_COMPOSER_EVIDENCE ?? '.local/composer-commands');
const skillName = 'composer-menu-fixture', skillDir = join(codexHome, 'skills', '中文 (fixture)');
const folder = join(root, 'folder-upload');
await Promise.all([mkdir(skillDir, { recursive: true }), mkdir(dataDir), mkdir(evidence, { recursive: true }), mkdir(folder)]);
await writeFile(join(skillDir, 'SKILL.md'), `---\nname: ${skillName}\ndescription: Exercise the composer skill menu\n---\nCOMPOSER_SKILL_FIXTURE_INSTRUCTION\n`);
await writeFile(join(folder, 'folder-one.txt'), 'First folder file');
await writeFile(join(folder, 'folder-two.txt'), 'Second folder file');
await writeFile(join(dataDir, 'projects.json'), JSON.stringify([{ name: 'Composer fixture', path: root }]));
const bodies: string[] = [];
let holdNext = false, releaseHeld: (() => void) | undefined;
const provider = await createCliResponsesFixture(body => {
  bodies.push(body);
  return { text: 'Composer fixture response ' + bodies.length,
    ...(holdNext ? { wait: new Promise<void>(resolve => { holdNext = false; releaseHeld = resolve; }) } : {}) };
});
await writeFile(join(codexHome, 'config.toml'), `model = "gpt-5.2-codex"
model_provider = "fixture"
approval_policy = "never"
sandbox_mode = "danger-full-access"
[features]
code_mode = false
[model_providers.fixture]
name = "Composer fixture"
base_url = "http://127.0.0.1:${provider.port}/v1"
wire_api = "responses"
requires_openai_auth = false
`, { mode: 0o600 });
const socketPath = join(root, 'backend.sock');
const cli = spawn(process.env.AGENTS_TEST_CODEX_BIN ?? 'codex', ['app-server', '--listen', 'unix://' + socketPath], {
  cwd: root, env: { PATH: process.env.PATH, CODEX_HOME: codexHome, LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'],
});
let cliLog = '';
cli.stdout.on('data', value => { cliLog = (cliLog + value).slice(-32000); });
cli.stderr.on('data', value => { cliLog = (cliLog + value).slice(-32000); });
let app: Awaited<ReturnType<typeof createNativeWorkbench>> | undefined, browser: Browser | undefined, page: Page | undefined;
const checks: string[] = [], errors: string[] = [];
const draftHeights: Record<string, unknown>[] = [];
const report: Record<string, unknown> = { reference: '26.1013.40934', checks, errors, draftHeights };
async function waitFor(check: () => boolean | Promise<boolean>, label: string) {
  for (let attempt = 0; attempt < 200; attempt++) { if (await check()) return; await delay(100); }
  throw new Error('Timed out: ' + label);
}
try {
  if (process.env.AGENTS_TEST_MASKED_APP) {
    assert.deepEqual(await readdir(process.env.AGENTS_TEST_MASKED_APP), []);
    report.desktopInstallationUnavailable = true;
  }
  await waitFor(async () => { try { await access(socketPath); return true; } catch { return false; } }, 'CLI socket');
  app = await createNativeWorkbench({ port: 0, dataDir, codexHome, workspace: root, socketPath, sourceWorkspace: true,
    hostCatalog: { hosts: [], projects: [], assignments: {} }, httpFetch: async () => new Response('Offline fixture', { status: 503 }) });
  report.cli = app.control.server?.userAgent;
  const { thread } = await app.control.request<ThreadResponse>('thread/start', { cwd: root, historyMode: 'paginated' }, { mutating: true });
  await app.control.request('thread/name/set', { threadId: thread.id, name: 'Composer command fixture' }, { mutating: true });
  browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ??
    join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'), headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  page = await context.newPage();
  let deferConfig = false;
  const configIds = new Set<string>(), heldConfig: (() => void)[] = [];
  await page.routeWebSocket('**/native-host', socket => {
    const backend = socket.connectToServer();
    socket.onMessage(bytes => {
      const message = JSON.parse(String(bytes));
      if (deferConfig && message.type === 'mcp-request' && message.request?.method === 'config/read') configIds.add(message.request.id);
      backend.send(bytes);
    });
    backend.onMessage(bytes => {
      const message = JSON.parse(String(bytes));
      if (deferConfig && message.type === 'mcp-response' && configIds.has(message.message?.id)) heldConfig.push(() => socket.send(bytes));
      else socket.send(bytes);
    });
  });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(app.url + '/local/' + thread.id, { waitUntil: 'commit' });
  const editor = () => page!.locator('main [data-codex-composer="true"]').first();
  const replaceDraft = async (text: string) => {
    await editor().press('ControlOrMeta+a'); await editor().press('Backspace');
    if (text) await page!.keyboard.insertText(text);
  };
  const verifyDraftHeight = async (label: string) => {
    const draft = Array.from({ length: 80 }, (_, index) => `第${index + 1}行：长草稿应在输入区内滚动。`).join('\n');
    const measure = () => editor().evaluate(element => {
      const scroll = element.parentElement!, rect = scroll.getBoundingClientRect();
      return { height: rect.height, top: rect.top, bottom: rect.bottom, viewport: innerHeight,
        client: scroll.clientHeight, content: scroll.scrollHeight, scrollTop: scroll.scrollTop };
    });
    await replaceDraft('Short draft');
    const short = await measure();
    const expand = page!.getByRole('button', { name: 'Expand text input', exact: true });
    const collapse = page!.getByRole('button', { name: 'Collapse text input', exact: true });
    await waitFor(async () => !await expand.isVisible(), label + ': no expansion control for short drafts');
    await replaceDraft(draft);
    const long = await measure();
    draftHeights.push({ label, short, long });
    assert.ok(long.height > short.height && long.height <= long.viewport / 4 + 1, label + ': bounded growth');
    assert.ok(long.top >= 0 && long.bottom < long.viewport && long.content > long.client, label + ': internal scrolling');
    assert.equal((await editor().locator('p').allTextContents()).join('\n'), draft);
    await editor().press('ControlOrMeta+End');
    await waitFor(async () => { const value = await measure(); return value.scrollTop + value.client >= value.content - 1; }, label + ': last line reachable');
    const send = await page!.getByRole('button', { name: 'Send message', exact: true }).boundingBox();
    assert.ok(send && send.y >= 0 && send.y + send.height <= long.viewport, label + ': send stays visible');
    await page!.screenshot({ path: join(evidence, label.toLowerCase().replaceAll(' ', '-') + '.png') });
    await editor().press('ControlOrMeta+Home');
    await waitFor(async () => (await measure()).scrollTop === 0, label + ': first line reachable');
    await expand.click();
    await waitFor(async () => (await measure()).height > long.height + 1, label + ': expands upward');
    const expanded = await measure();
    draftHeights.push({ label: label + ' expanded', ...expanded });
    assert.ok(expanded.height <= expanded.viewport * .6 + 1 && expanded.top >= 46, label + ': expanded editor fits the viewport');
    assert.ok(expanded.top < long.top && Math.abs(expanded.bottom - long.bottom) <= 1, label + ': footer stays anchored');
    assert.equal((await editor().locator('p').allTextContents()).join('\n'), draft);
    assert.equal(await collapse.getAttribute('aria-expanded'), 'true');
    await page!.screenshot({ path: join(evidence, label.toLowerCase().replaceAll(' ', '-') + '-expanded.png') });
    if (label === 'Desktop composer') {
      await page!.setViewportSize({ width: 1440, height: 460 });
      await waitFor(async () => { const value = await measure(); return value.height <= 276 && value.top >= 46; }, 'expanded composer adapts to a reduced viewport');
      const resizedSend = await page!.getByRole('button', { name: 'Send message', exact: true }).boundingBox();
      assert.ok(resizedSend && resizedSend.y + resizedSend.height <= 460, 'expanded send remains visible after viewport resize');
      await page!.setViewportSize({ width: 1440, height: 1000 });
    }
    await collapse.press('Enter');
    await waitFor(async () => (await measure()).height === long.height, label + ': keyboard collapse restores the default limit');
    await editor().press('ControlOrMeta+z');
    assert.notEqual((await editor().locator('p').allTextContents()).join('\n'), draft, label + ': undo history retained');
    await editor().press('ControlOrMeta+Shift+z');
    assert.equal((await editor().locator('p').allTextContents()).join('\n'), draft, label + ': redo retains the original draft');
    await expand.click();
    await replaceDraft('');
    await waitFor(async () => !await collapse.isVisible() && !await expand.isVisible(), label + ': clearing an expanded editor resets the control');
    await replaceDraft('Short draft');
    assert.equal((await measure()).height, short.height, label + ': shrinks after deletion');
    await replaceDraft('');
    checks.push(label + ': 80-line drafts stay bounded, expand upward, collapse by keyboard, preserve text and undo history, scroll to both ends and reset after clearing.');
  };
  const menu = () => page!.getByRole('dialog', { name: 'Composer commands', exact: true });
  const option = (name: string) => menu().getByRole('option', { name, exact: true });
  const choose = async (query: string, name: string) => {
    await replaceDraft('/' + query);
    await option(name).click();
  };
  await editor().waitFor({ timeout: 60000 });
  await waitFor(async () => (await editor().getAttribute('contenteditable')) === 'true', 'editor');
  assert.equal(await editor().getAttribute('spellcheck'), 'false', 'The composer opts out of browser spellcheck');
  checks.push('The composer disables browser spellcheck.');
  await verifyDraftHeight('Desktop composer');
  await replaceDraft('/');
  await option(skillName).waitFor();
  await page.screenshot({ path: join(evidence, 'slash-desktop.png') });
  await replaceDraft('/status');
  await option('Status').waitFor();
  await menu().getByRole('status').waitFor({ state: 'hidden' });
  // CLI versions may also expose skills such as create-statusline for /status.
  // Wait for discovery before testing stable keyboard selection.
  await editor().press('ArrowDown'); await editor().press('ArrowUp'); await editor().press('Enter');
  await page.getByRole('dialog', { name: 'Conversation status' }).waitFor();
  assert.equal(bodies.length, 0, 'Choosing a command must not send a model request');
  await page.getByRole('dialog', { name: 'Conversation status' }).getByRole('button', { name: 'Close' }).click();
  await replaceDraft('Keep this unsent draft /sta');
  await menu().waitFor(); await editor().press('Escape');
  await menu().waitFor({ state: 'hidden' });
  assert.equal(await editor().innerText(), 'Keep this unsent draft /sta');
  await editor().press('Home');
  await menu().waitFor({ state: 'hidden' });
  await replaceDraft('/tmp/example/file.txt');
  await menu().waitFor({ state: 'hidden' });
  checks.push('Slash filtering, arrow/Enter selection and Escape retain the draft; paths stay literal and commands do not send messages.');

  await replaceDraft('Keep this draft');
  await page.getByRole('button', { name: 'Add files and more', exact: true }).click();
  await option('Files and folders').waitFor();
  assert.equal(await menu().getByRole('searchbox').count(), 0);
  assert.equal(await option('Model').count(), 0);
  assert.equal(await menu().getByText('Add', { exact: true }).count(), 1);
  await page.keyboard.press('Escape');
  assert.equal(await editor().innerText(), 'Keep this draft');
  await editor().press('End'); await page.keyboard.insertText(' /model');
  await option('Model').click();
  await page.getByRole('menuitem', { name: 'Select model', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await editor().innerText(), 'Keep this draft ');
  await choose('permissions', 'Permissions');
  await page.getByRole('menu', { name: 'Change permissions' }).waitFor();
  await page.keyboard.press('Escape');
  checks.push('Plus presents the native Add section without a search field or settings; slash commands open existing model and permissions pickers and retain the draft.');

  await choose('mcp', 'MCP');
  await page.getByRole('dialog', { name: 'MCP servers', exact: true }).waitFor();
  await page.getByRole('dialog', { name: 'MCP servers', exact: true }).getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Add files and more', exact: true }).click();
  const chosenFile = page.waitForEvent('filechooser');
  await option('Files and folders').click();
  await (await chosenFile).setFiles({ name: 'selected.txt', mimeType: 'text/plain', buffer: Buffer.from('Selected file bytes') });
  await page.getByRole('button', { name: 'Preview selected.txt', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Add files and more', exact: true }).click();
  const chosenFolder = page.waitForEvent('filechooser');
  await option('Upload folder').click();
  await (await chosenFolder).setFiles(folder);
  for (const name of ['folder-one.txt', 'folder-two.txt']) await page.getByRole('button', { name: 'Preview ' + name, exact: true }).waitFor();
  checks.push('Files and folder selection upload actual bytes through the existing attachment pipeline; MCP opens its existing host page.');

  await replaceDraft('/composer-menu-fixture');
  await option(skillName).waitFor(); await editor().press('Tab');
  await editor().locator('[data-skill-name="composer-menu-fixture"]').waitFor();
  await editor().press('End'); await page.keyboard.insertText(' Follow the selected skill.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await waitFor(() => bodies.length > 0, 'skill request');
  assert.match(bodies.at(-1)!, /COMPOSER_SKILL_FIXTURE_INSTRUCTION/, 'The real CLI must load the selected skill content');
  await page.getByText('Composer fixture response 1', { exact: true }).waitFor();
  checks.push('A real CLI loads the selected skill, including a path with spaces, parentheses and Chinese characters.');

  deferConfig = true;
  await page.goto(app.url + '/', { waitUntil: 'commit' });
  await editor().waitFor();
  await replaceDraft('/status'); await option('Status').waitFor();
  await waitFor(() => heldConfig.length > 0, 'delayed composer settings');
  deferConfig = false; heldConfig.splice(0).forEach(release => release()); configIds.clear();
  await waitFor(() => page!.locator('.yard-source-model-trigger-group button[aria-haspopup="menu"]').isEnabled(), 'loaded model settings');
  await option('Status').click();
  await page.getByRole('dialog', { name: 'Conversation status' }).getByRole('button', { name: 'Close' }).click();
  checks.push('A slash menu opened before project settings load remains usable after the real config reply arrives.');
  await choose('plan', 'Plan mode');
  await page.getByRole('button', { name: 'Turn off plan mode', exact: true }).waitFor();
  await replaceDraft('Plan the composer fixture task.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await page.waitForURL(url => (url.searchParams.get('initialRoute') ?? url.pathname).startsWith('/local/'));
  await waitFor(() => bodies.length >= 2, 'new plan request');
  const location = new URL(page.url());
  const planId = (location.searchParams.get('initialRoute') ?? location.pathname).split('/local/')[1]!;
  await page.getByText('Composer fixture response 2', { exact: true }).waitFor();
  const planned = await app.control.request<ThreadSettingsResponse>('thread/resume', { threadId: planId, historyMode: 'paginated' });
  assert.equal(typeof planned.collaborationMode === 'string' ? planned.collaborationMode : planned.collaborationMode?.mode, 'plan');
  await choose('chat', 'Chat mode');
  await waitFor(async () => {
    const current = await app!.control.request<ThreadSettingsResponse>('thread/resume', { threadId: planId, historyMode: 'paginated' });
    return (typeof current.collaborationMode === 'string' ? current.collaborationMode : current.collaborationMode?.mode) === 'default';
  }, 'default collaboration mode');
  checks.push('Plan mode reaches the first turn of a new real CLI chat; Chat mode changes the existing conversation back to default.');

  await choose('compact', 'Compact');
  await waitFor(() => bodies.length >= 3, 'context compaction');
  await waitFor(async () => {
    const result = await app!.control.request<ThreadResponse>('thread/read', { threadId: planId, includeTurns: true });
    return result.thread.turns?.some(turn => turn.items.some(item => item.type === 'contextCompaction')) ?? false;
  }, 'native compaction item');
  checks.push('Compact calls the real backend and records a native contextCompaction item.');

  holdNext = true;
  await replaceDraft('HOLD_COMPOSER_TURN');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await waitFor(() => !!releaseHeld, 'running turn');
  await replaceDraft('/compact'); await option('Compact').waitFor();
  assert.equal(await option('Compact').isDisabled(), true);
  const count = bodies.length;
  await editor().press('Enter');
  assert.equal(await editor().innerText(), '/compact');
  assert.equal(bodies.length, count);
  await editor().press('Escape'); await replaceDraft('');
  await page.getByRole('button', { name: 'Stop generating', exact: true }).click();
  await waitFor(async () => {
    const current = await app!.control.request<ThreadResponse>('thread/read', { threadId: planId, includeTurns: true });
    return current.thread.turns?.at(-1)?.status === 'interrupted';
  }, 'stop receipt before releasing the held model response');
  releaseHeld?.(); releaseHeld = undefined;
  checks.push('A running task disables Compact; Enter cannot send the disabled command or create another request.');

  const dismissNotice = page.getByRole('button', { name: 'Dismiss Full access warning for this session', exact: true });
  if (await dismissNotice.isVisible()) await dismissNotice.click();
  await page.emulateMedia({ colorScheme: 'dark' }); await page.setViewportSize({ width: 390, height: 844 });
  if (await page.getByRole('button', { name: 'Close sidebar', exact: true }).isVisible()) {
    await page.getByRole('button', { name: 'Close sidebar', exact: true }).click();
  }
  await verifyDraftHeight('Narrow composer');
  await page.setViewportSize({ width: 390, height: 460 });
  await verifyDraftHeight('Reduced viewport composer');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Add files and more', exact: true }).click();
  await menu().waitFor();
  const box = await menu().boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 390 && box.y >= 0);
  await page.screenshot({ path: join(evidence, 'plus-mobile-dark.png') });
  await page.keyboard.press('ArrowUp');
  const keyboardFolder = page.waitForEvent('filechooser');
  await page.keyboard.press('Enter');
  const directoryPicker = await keyboardFolder;
  assert.equal(await directoryPicker.element().getAttribute('webkitdirectory'), '');
  await directoryPicker.setFiles(folder);
  await replaceDraft('/status');
  await option('Status').waitFor();
  await page.screenshot({ path: join(evidence, 'slash-mobile-dark.png') });
  const slashBox = await menu().boundingBox();
  assert.ok(slashBox && slashBox.x >= 0 && slashBox.x + slashBox.width <= 390 && slashBox.y >= 0);
  await editor().press('Enter');
  await page.getByRole('dialog', { name: 'Conversation status' }).waitFor();
  checks.push('Plus and slash menus fit 390px dark screens; keyboard selection opens the folder picker and executes a filtered slash command.');
  assert.deepEqual(errors, []);
  report.ok = true;
} catch (error) {
  report.ok = false; report.error = error instanceof Error ? error.stack : String(error);
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => {});
    await writeFile(join(evidence, 'failure.txt'), await page.locator('body').ariaSnapshot().catch(() => 'Unavailable'));
  }
  process.exitCode = 1;
} finally {
  releaseHeld?.();
  await writeFile(join(evidence, 'result.json'), JSON.stringify(report, null, 2));
  await writeFile(join(evidence, 'cli.log'), cliLog);
  await browser?.close(); await app?.close();
  if (cli.exitCode === null && cli.signalCode === null) {
    const closed = once(cli, 'close');
    cli.kill('SIGTERM'); await closed;
  }
  await new Promise<void>(resolve => provider.server.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
  console.log(JSON.stringify(report, null, 2));
}
