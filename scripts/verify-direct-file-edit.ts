// Real browser/file round trips in a disposable workspace; no user chats/files.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { createNativeWorkbench } from '../src/native/server.ts';
import { agentItem, createFakeCodex, fixtureThread, fixtureTurn } from '../test/fake-codex.ts';
import { fileDaemonFixture } from '../test/file-daemon-fixture.ts';
import { composerReferenceMime } from '../src/workspace/composer-context-model.ts';

const reference = process.argv.includes('--reference');
const output = resolve(process.env.YARD_DIRECT_EDIT_EVIDENCE ?? '.local/direct-edit', reference ? 'reference' : 'yard');
await mkdir(output, { recursive: true });
const root = await mkdtemp('/tmp/yard-direct-file-edit-');
const website = createServer((_request, response) => {
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.end('<!doctype html><title>Context fixture</title><h1>Context fixture page</h1>');
});
await new Promise<void>(done => website.listen(0, '127.0.0.1', done));
const websiteUrl = 'http://127.0.0.1:' + (website.address() as import('node:net').AddressInfo).port + '/fixture';
const reportPath = join(root, 'AGENTS.md');
const original = '# 示例工作区约定\n\n## 活跃项目与服务器路由\n\n'
  + '涉及以下项目时，动手前必须先读取对应的项目 **AGENTS.md**。编辑远端挂载文件前，先确认挂载正常。\n\n'
  + '| 项目 | 开发主机 | 远端仓库路径 | 本机挂载入口 | 目标分支 | 项目规则入口 |\n'
  + '| --- | --- | --- | --- | --- | --- |\n'
  + '| Workspace | 本机 | `/workspaces/example` | — | `main` | 本文件 |\n'
  + '| Demo service | `dev-host` | `/srv/projects/demo` | `remotes/dev-host/demo` | `develop` | `dev-host:/srv/projects/demo/AGENTS.md` |\n\n'
  + '1. First item\n2. Second item\n\n- [ ] Task\n\n> A quoted paragraph\n\n'
  + '[Related file](./other.md)\n\n**Strong** and _emphasis_ and `inline code`.\n';
await writeFile(reportPath, original);
await writeFile(join(root, 'other.md'), '# Another file\n');
const rich = '---\ntitle: Rich fixture\ntags: [alpha, beta]\n---\n\n# Rich document\n\n'
  + 'Entity &amp; inline $x^2$ and \\(y^2\\).\n\n'
  + '```mermaid\ngraph TD\n A[Start] --> B[Finish]\n```\n\n![Fixture](./picture.svg)\n';
await writeFile(join(root, 'rich.md'), rich);
await writeFile(join(root, 'picture.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="24"><rect width="48" height="24" fill="green"/></svg>');
await writeFile(join(root, 'picture.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6N8AAAAASUVORK5CYII=', 'base64'));
const large = '# Large fixture\n\n' + Array.from({ length: 169_440 }, (_, index) => index % 2 ? '' : `Report row ${index + 3}: 正文 and **bold**.`).join('\n') + '\n';
await writeFile(join(root, 'large.md'), large);
const fake = await createFakeCodex(root);
fake.handlers.set('initialize', () => ({ userAgent: 'codex-tui/0.169.1 (Linux)' }));
fake.handlers.set('getAuthStatus', () => ({ authMethod: 'apikey', authToken: null, requiresOpenaiAuth: false }));
fake.handlers.set('account/gatewayOAuth/read', () => ({ providerId: 'fixture', providerAccountId: null, status: null, error: null }));
fake.handlers.set('thread/resume', params => ({ ...fake.defaultResult('thread/resume', params) as object, turnsBackwardsCursor: '0', itemsBackwardsCursor: '0' }));
const files = fileDaemonFixture();
for (const method of ['fs/getMetadata', 'fs/readFile', 'fs/readDirectory', 'fs/writeFile', 'fs/createDirectory']) fake.handlers.set(method, params => files(method, params));
const id = '00000000-0000-4000-8000-000000000001';
const otherId = '00000000-0000-4000-8000-000000000002';
fake.threads.set(id, fixtureThread(id, root, { name: 'Workspace | 文件预览直接编辑',
  turns: [fixtureTurn('first', [{ ...agentItem('answer', '[Open report](./AGENTS.md) · [Open rich](./rich.md) · [Open large](./large.md) · [Jump to report line](./large.md#L161878) · [Removed report](./removed.md) · [Open web](' + websiteUrl + ')'), phase: 'final_answer' }])] }));
fake.threads.set(otherId, fixtureThread(otherId, root, { name: 'Reference scope target',
  turns: [fixtureTurn('second', [{ ...agentItem('second-answer', 'Second conversation context fixture.'), phase: 'final_answer' }])] }));
const app = await createNativeWorkbench({ port: 0, dataDir: join(root, 'data'), workspace: root, socketPath: fake.socketPath,
  codexHome: join(root, 'codex'), sourceWorkspace: !reference,
  hostCatalog: { hosts: [], projects: [], assignments: {} }, httpFetch: async () => new Response('Offline fixture', { status: 503 }) });
const browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ??
  join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light', reducedMotion: 'reduce' });
page.setDefaultTimeout(12_000);
const checks: string[] = [], errors: string[] = [], result: Record<string, unknown> = { reference, checks, errors };
page.on('pageerror', error => errors.push(error.stack ?? error.message));
const reads: { range?: string; status: number; bytes: number }[] = [];
page.on('response', response => {
  if (response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/files/content' && new URL(response.url()).searchParams.get('path') === join(root, 'large.md'))
    reads.push({ range: response.request().headers().range, status: response.status(), bytes: Number(response.headers()['content-length']) });
});
const editor = page.locator('.cm-content[contenteditable=true]:visible').last();
const filePane = page.locator('.yard-file-browser-document:visible');
const saved = () => page.locator('.yard-file-editor:visible').getByRole('status').filter({ hasText: /^Saved$/ }).waitFor();
try {
  await page.goto(app.url + '/?initialRoute=' + encodeURIComponent('/local/' + id), { waitUntil: 'commit' });
  await page.getByText('Open report', { exact: true }).first().click({ timeout: 40_000 });
  await editor.waitFor({ timeout: 30_000 });
  const dismiss = page.getByRole('button', { name: 'Dismiss Full access warning for this session', exact: true });
  if (await dismiss.isVisible()) await dismiss.click();
  await page.screenshot({ path: join(output, 'split-preview.png'), animations: 'disabled' });
  result.preview = await editor.evaluate(node => {
    const cm = node.closest('.cm-editor')!, scroll = cm.querySelector('.cm-scroller')!;
    const styles = (element: Element) => { const s = getComputedStyle(element); return { font: s.font, padding: s.padding, lineHeight: s.lineHeight, color: s.color }; };
    return { content: node.textContent, editor: cm.getBoundingClientRect().toJSON(), font: getComputedStyle(scroll).fontFamily,
      styles: { content: styles(node), lines: [...cm.querySelectorAll('.cm-line')].slice(0, 5).map(styles) },
      table: [...cm.querySelectorAll('[class*=table-cell]')].slice(0, 6).map(cell => ({ text: cell.textContent, rect: cell.getBoundingClientRect().toJSON() })) };
  });
  if (reference) {
    await editor.click();
    result.focus = await editor.evaluate(node => ({ outline: getComputedStyle(node.closest('.cm-editor')!).outline, editable: node.getAttribute('contenteditable') }));
    result.buttons = await page.getByRole('button').allTextContents();
    const full = page.getByRole('button', { name: /Enter full|Expand.*view|Toggle full/ }).last();
    if (await full.count()) await full.click();
    await page.screenshot({ path: join(output, 'full-preview.png'), animations: 'disabled' });
    result.snapshot = await page.locator('body').ariaSnapshot();
  } else {
    assert.equal(await page.getByRole('button', { name: 'Edit file', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Show changes', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Done', exact: true }).count(), 0);
    const composer = page.locator('[data-codex-composer-root] [data-codex-composer][contenteditable=true]').first();
    const referenceTokens = composer.locator('[data-composer-reference-path]');
    async function replaceComposer(text = '') {
      await composer.focus(); await composer.press('Control+a'); await composer.press('Backspace');
      assert.equal(await referenceTokens.count(), 0);
      if (text) await page.keyboard.insertText(text);
    }
    await replaceComposer();
    await page.getByRole('button', { name: 'Add file to chat', exact: true }).click();
    assert.equal(await referenceTokens.count(), 1);
    assert.equal(await referenceTokens.first().getAttribute('data-composer-reference-path'), reportPath);
    assert.equal(await referenceTokens.first().getAttribute('data-composer-reference-host'), 'local');
    assert.equal(await page.locator('[data-composer-attachments] .yard-source-file-attachment').count(), 0);
    checks.push('file toolbar adds a rich path reference to its main composer without uploading an attachment');

    await replaceComposer();
    await page.getByRole('button', { name: 'View source', exact: true }).click();
    await editor.press('Control+Home'); await editor.press('Control+Shift+End');
    await page.getByRole('button', { name: 'Add selection to chat', exact: true }).click();
    const lastSourceLine = original.split('\n').length - 1;
    assert.equal(await referenceTokens.first().getAttribute('data-composer-reference-path'), reportPath + '#L1-L' + lastSourceLine);
    const selectionPrompt = await composer.evaluate(node => [...node.children].map(paragraph => paragraph.textContent ?? '').join('\n'));
    const selectionQuote = original.split('\n').map(line => '> ' + line).join('\n');
    assert.equal(selectionPrompt, '@AGENTS.md:1–' + lastSourceLine + '\n\nLines 1–' + lastSourceLine + ':\n\n' + selectionQuote);
    await page.screenshot({ path: join(output, 'file-selection-reference.png'), animations: 'disabled' });
    checks.push('CodeMirror selection appends one file reference with exact #L bounds and a lossless quoted selection');

    await replaceComposer();
    await page.evaluate(mime => {
      document.addEventListener('drop', event => {
        const transfer = (event as DragEvent).dataTransfer;
        if (transfer?.types.includes(mime)) (window as Window & { referenceDrop?: unknown }).referenceDrop = {
          serialized: transfer.getData(mime), text: transfer.getData('text/plain'), types: [...transfer.types], files: transfer.files.length,
        };
      }, true);
    }, composerReferenceMime);
    const treeFile = page.getByRole('treeitem', { name: 'AGENTS.md', exact: true }).first();
    await treeFile.waitFor();
    await treeFile.dragTo(composer);
    await referenceTokens.first().waitFor();
    const drop = await page.evaluate(() => (window as Window & {
      referenceDrop?: { serialized: string; text: string; types: string[]; files: number };
    }).referenceDrop);
    assert.ok(drop, 'real tree drag reaches the composer drop handler');
    assert.deepEqual(JSON.parse(drop.serialized), { hostId: 'local', reference: { kind: 'file', label: 'AGENTS.md', path: reportPath, hostId: 'local' } });
    assert.ok(drop.types.includes(composerReferenceMime)); assert.ok(!drop.types.includes('Files')); assert.equal(drop.files, 0);
    assert.equal(await referenceTokens.first().getAttribute('data-composer-reference-path'), reportPath);
    assert.equal(await page.locator('[data-composer-attachments] .yard-source-file-attachment').count(), 0);
    result.referenceDrag = drop;
    checks.push('actual file tree drag carries the dedicated reference MIME and drops as a reference with no uploaded file');

    await replaceComposer('Preserve this local draft');
    const foreignTransfer = await page.evaluateHandle(({ mime, path }) => {
      const transfer = new DataTransfer();
      transfer.setData(mime, JSON.stringify({ hostId: 'remote-fixture', reference: { kind: 'file', label: 'foreign.md', path, hostId: 'remote-fixture' } }));
      transfer.setData('text/plain', '[@foreign.md](' + path + ')');
      return transfer;
    }, { mime: composerReferenceMime, path: join(root, 'foreign.md') });
    await composer.dispatchEvent('drop', { dataTransfer: foreignTransfer });
    await foreignTransfer.dispose();
    await page.getByRole('alert').filter({ hasText: 'This file cannot be referenced in this conversation' }).waitFor();
    assert.equal(await referenceTokens.count(), 0); assert.equal(await composer.innerText(), 'Preserve this local draft');
    assert.equal(await page.locator('[data-composer-attachments] .yard-source-file-attachment').count(), 0);
    checks.push('cross-host reference drop rejects both the custom MIME and its plain-text fallback while retaining the draft');

    await replaceComposer();
    await page.getByText('Open web', { exact: true }).first().click();
    await page.getByRole('button', { name: 'Add page to chat', exact: true }).click();
    assert.equal(await referenceTokens.first().getAttribute('data-composer-reference-path'), websiteUrl);
    assert.equal(await referenceTokens.first().getAttribute('data-composer-reference-kind'), 'web');
    await replaceComposer('@127');
    await page.getByRole('listbox', { name: 'References', exact: true }).getByRole('option', { name: '127.0.0.1', exact: true }).click();
    assert.equal(await referenceTokens.first().getAttribute('data-composer-reference-path'), websiteUrl);
    await page.getByRole('button', { name: 'Close Browser tab', exact: true }).click();
    await replaceComposer('@127');
    await page.waitForFunction(() => !document.querySelector('[role="listbox"][aria-label="References"] [role="option"][aria-label="127.0.0.1"]'));
    await composer.press('Escape'); await replaceComposer();
    checks.push('ordinary webpage Add to chat and @ choices use its URL; closing the webpage removes that choice');

    await page.getByText('Open report', { exact: true }).first().click({ button: 'right' });
    const fileMenu = page.getByRole('menu', { name: 'File actions', exact: true });
    await fileMenu.getByRole('menuitem', { name: 'Add to chat', exact: true }).waitFor();
    // Programmatic click exercises normal React navigation without an outside
    // pointerdown dismissing the old manual popover before its callback runs.
    await page.locator('[data-app-action-sidebar-thread-id="local:' + otherId + '"]').evaluate(button => (button as HTMLButtonElement).click());
    await page.getByText('Second conversation context fixture.', { exact: true }).waitFor();
    await replaceComposer('Keep the destination scope');
    await fileMenu.getByRole('menuitem', { name: 'Add to chat', exact: true }).click();
    assert.equal(await referenceTokens.count(), 0); assert.equal(await composer.innerText(), 'Keep the destination scope');
    await page.locator('[data-app-action-sidebar-thread-id="local:' + id + '"]').click();
    await page.getByText('Open report', { exact: true }).first().click(); await editor.waitFor();
    await replaceComposer();
    if (await dismiss.isVisible()) await dismiss.click();
    assert.equal(await readFile(reportPath, 'utf8'), original);
    checks.push('an old file menu callback cannot insert into the composer after navigating to another conversation');

    const title = filePane.getByRole('heading', { name: '示例工作区约定', exact: true });
    await title.click(); await editor.press('End'); await page.keyboard.insertText('（已更新）');
    assert.equal(await editor.evaluate(node => getComputedStyle(node.closest('.cm-editor')!).outlineStyle), 'none');
    await saved();
    assert.equal(await readFile(reportPath, 'utf8'), original.replace('工作区约定', '工作区约定（已更新）'));
    checks.push('click the rendered heading to edit; no Edit/Done/Show changes button or blue frame; 3 second autosave preserves Markdown');
    await filePane.getByText('本机', { exact: true }).click();
    await page.keyboard.insertText(' edited');
    const editedCell = await filePane.locator('.yard-md-table-cell').filter({ hasText: 'edited' }).textContent();
    assert.ok(editedCell?.includes('edited'));
    await page.getByRole('button', { name: 'View source', exact: true }).click();
    assert.ok((await editor.innerText()).includes(editedCell!));
    await page.getByRole('button', { name: 'View preview', exact: true }).click();
    await saved();
    assert.ok((await readFile(reportPath, 'utf8')).includes(editedCell!));
    checks.push('table cells edit directly and source/preview share the same document');
    const breadcrumb = page.getByRole('navigation', { name: 'File path' });
    assert.ok((await breadcrumb.boundingBox())!.width < 350, 'breadcrumb fits its contents');
    const noHorizontalScroll = await filePane.locator('.cm-scroller').evaluate(node => node.scrollWidth <= node.clientWidth + 1);
    assert.ok(noHorizontalScroll, 'long paths and table cells wrap inside the document');
    const draft = Array.from({ length: 14 }, (_, index) => `Draft line ${index + 1}: retain this text.`).join('\n');
    await composer.fill(draft);
    const draftHtml = await composer.innerHTML();
    let finishUpload!: () => void;
    const uploadGate = new Promise<void>(resolve => { finishUpload = resolve; });
    await page.route(url => url.pathname === '/api/files/upload', async route => { await uploadGate; await route.continue(); });
    await page.locator('[data-codex-composer-root] input[type=file]').first().setInputFiles(join(root, 'picture.png'));
    const attachment = page.locator('[data-composer-attachments] .yard-source-image-attachment');
    await attachment.locator('img[src^="blob:"]').waitFor();
    assert.equal(await attachment.innerText(), '');
    assert.deepEqual(await attachment.evaluate(node => [node.clientWidth, node.clientHeight]), [122, 122]);
    finishUpload();
    await attachment.locator('img[src^="/api/"]').evaluate(image => (image as HTMLImageElement).decode());
    await page.unrouteAll({ behavior: 'wait' });
    assert.equal(await attachment.innerText(), '');
    await page.locator('[data-codex-composer-root]').screenshot({ path: join(output, 'composer-image-attachment.png') });
    await attachment.getByRole('button', { name: 'picture.png', exact: true }).click();
    await page.getByRole('dialog', { name: 'Image preview', exact: true }).locator('img').evaluate(image => (image as HTMLImageElement).decode());
    await page.getByRole('button', { name: 'Close image preview', exact: true }).click();
    checks.push('image attachments are square thumbnails without filename text during and after upload; clicking opens their image preview');
    await composer.evaluate(node => { (window as Window & { originalComposer?: Element }).originalComposer = node; });
    await page.getByRole('button', { name: 'Enter full screen', exact: true }).click();
    await composer.focus();
    await page.getByRole('button', { name: 'Minimize floating chat', exact: true }).waitFor();
    await page.screenshot({ path: join(output, 'full-preview-with-draft.png'), animations: 'disabled' });
    const floating = page.locator('.yard-source-main[data-floating-chat]');
    const floatingBounds = (await floating.boundingBox())!;
    assert.ok(floatingBounds.height <= 350 && floatingBounds.width <= 565);
    assert.equal(await composer.innerHTML(), draftHtml);
    const controls = await floating.locator('.yard-source-add-context, .yard-source-model-trigger-group, .yard-source-send').evaluateAll(nodes =>
      nodes.map(node => ({ class: node.className, rect: node.getBoundingClientRect().toJSON() })));
    result.floating = { bounds: floatingBounds, controls };
    for (let index = 1; index < controls.length; index++) assert.ok(controls[index]!.rect.x >= controls[index - 1]!.rect.right - 1, 'composer controls do not overlap');
    const input = floating.locator('[data-rich-text-layout]');
    const compactInputHeight = (await input.boundingBox())!.height;
    await floating.getByRole('button', { name: 'Expand text input', exact: true }).click();
    assert.ok((await input.boundingBox())!.height > compactInputHeight + 50);
    await composer.press('End'); await composer.press('Enter');
    assert.notEqual(await composer.innerHTML(), draftHtml, 'expanded input Enter inserts a line instead of sending');
    await composer.press('Control+z');
    assert.equal(await composer.innerHTML(), draftHtml);
    await floating.getByRole('button', { name: 'Collapse text input', exact: true }).click();
    checks.push('long drafts expand independently of the floating transcript; Enter inserts a line and undo retains the draft');
    await floating.getByRole('button', { name: 'Expand floating chat', exact: true }).click();
    const transcript = floating.getByRole('region', { name: 'Conversation', exact: true });
    await transcript.getByText('Open report', { exact: true }).waitFor();
    assert.ok(await filePane.isVisible(), 'the file remains visible behind the expanded chat');
    assert.ok((await floating.boundingBox())!.height >= 400);
    await page.screenshot({ path: join(output, 'full-preview-expanded-chat.png'), animations: 'disabled' });
    await floating.getByRole('button', { name: 'Dock Chat', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Open in full view', exact: true }).waitFor();
    assert.equal(await floating.getAttribute('data-floating-presentation'), 'expanded', 'composer menus do not collapse the chat');
    await page.keyboard.press('Escape');
    await page.getByRole('menu', { name: 'Floating chat options', exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await floating.getAttribute('data-floating-presentation'), 'expanded', 'the first Escape dismisses the menu');
    await composer.press('Escape');
    assert.equal(await floating.getAttribute('data-floating-presentation'), 'expanded', 'the editor can consume Escape before the floating surface');
    await floating.getByRole('button', { name: 'Show compact floating chat', exact: true }).press('Escape');
    await page.waitForFunction(() => document.querySelector('[data-floating-chat]')?.getAttribute('data-floating-presentation') === 'compact');
    await floating.getByRole('button', { name: 'Expand floating chat', exact: true }).click();
    await page.getByRole('button', { name: 'View source', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-floating-chat]')?.getAttribute('data-floating-presentation') === 'compact');
    await page.getByRole('button', { name: 'View preview', exact: true }).click();
    await composer.focus();
    const width = (await floating.boundingBox())!.width;
    await floating.getByRole('separator', { name: 'Resize floating chat width from right', exact: true }).press('ArrowRight');
    assert.equal((await floating.boundingBox())!.width, width + 10);
    await floating.getByRole('button', { name: 'Expand floating chat', exact: true }).click();
    const height = (await floating.boundingBox())!.height;
    await floating.getByRole('separator', { name: 'Resize floating chat height', exact: true }).press('ArrowUp');
    assert.equal((await floating.boundingBox())!.height, height + 10);
    checks.push('title expands the existing transcript over the file; menus retain expansion; outside clicks and Escape collapse; keyboard resizing works');
    const header = floating.locator('.yard-floating-chat-header');
    const start = (await header.boundingBox())!;
    await page.mouse.move(start.x + 100, start.y + 20); await page.mouse.down();
    await page.mouse.move(start.x - 120, start.y - 240, { steps: 8 }); await page.mouse.up();
    assert.equal(await floating.getAttribute('data-floating-dock'), 'top-left');
    assert.equal(await floating.getAttribute('data-floating-presentation'), 'expanded', 'dragging the title does not also toggle it');
    const docked = (await floating.boundingBox())!;
    const nextHeader = (await header.boundingBox())!;
    await page.mouse.move(nextHeader.x + 100, nextHeader.y + 20); await page.mouse.down();
    await page.mouse.move(nextHeader.x + 150, nextHeader.y + 60, { steps: 5 });
    await page.keyboard.press('Escape'); await page.mouse.up();
    assert.deepEqual(await floating.boundingBox(), docked, 'Escape cancels a drag without committing its position');
    checks.push('dragging docks the chat and does not toggle its presentation; Escape cancels a drag and restores its position');
    await page.getByRole('button', { name: 'Minimize floating chat', exact: true }).click();
    assert.equal(await composer.isVisible(), false);
    assert.equal((await floating.boundingBox())!.width, 36);
    fake.broadcast({ id: 'floating-approval', method: 'item/commandExecution/requestApproval', params: { threadId: id, turnId: 'first',
      itemId: 'floating-command', startedAtMs: Date.now(), environmentId: null, cwd: root, command: 'fixture-check' } });
    await floating.locator('[data-source-command-approval]').waitFor();
    assert.equal(await floating.getAttribute('data-floating-minimized'), 'false');
    assert.equal(await floating.getAttribute('data-floating-presentation'), 'expanded');
    await page.getByRole('button', { name: 'View source', exact: true }).click();
    assert.equal(await floating.getAttribute('data-floating-presentation'), 'expanded', 'unanswered approval stays visible after an outside click');
    await page.getByRole('button', { name: 'View preview', exact: true }).click();
    fake.broadcast({ method: 'serverRequest/resolved', params: { threadId: id, requestId: 'floating-approval' } });
    await floating.locator('[data-source-command-approval]').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelector('[data-floating-chat]')?.getAttribute('data-floating-minimized') === 'true');
    await page.getByRole('button', { name: 'Restore floating chat', exact: true }).click();
    assert.equal(await floating.getAttribute('data-floating-presentation'), 'expanded');
    assert.equal(await composer.innerHTML(), draftHtml);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
    await composer.focus();
    await floating.getByRole('button', { name: 'Expand floating chat', exact: true }).click();
    await transcript.getByText('Open report', { exact: true }).waitFor();
    await page.waitForFunction(() => { const box = document.querySelector('[data-floating-chat]')?.getBoundingClientRect(); return box && box.x >= 0 && box.right <= innerWidth && box.bottom <= innerHeight; });
    const narrowBounds = (await floating.boundingBox())!;
    assert.ok(narrowBounds.x >= 0 && narrowBounds.x + narrowBounds.width <= 390 && narrowBounds.y + narrowBounds.height <= 844);
    assert.equal(await floating.getByRole('separator').count(), 0, 'narrow layout disables resizing');
    await page.screenshot({ path: join(output, 'full-preview-narrow-chat.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 390, height: 480 });
    await floating.getByRole('button', { name: 'Expand text input', exact: true }).click();
    const send = floating.getByRole('button', { name: 'Send message', exact: true });
    await page.waitForFunction(() => { const button = document.querySelector('[data-floating-chat] button[aria-label="Send message"]')?.getBoundingClientRect(); return button && button.bottom <= innerHeight; });
    assert.ok((await send.boundingBox())!.y >= 0, 'the send button remains reachable with a long draft, attachment and short viewport');
    assert.ok((await transcript.boundingBox())!.height > 0, 'the transcript retains space above the expanded input');
    await page.screenshot({ path: join(output, 'full-preview-short-chat.png'), animations: 'disabled' });
    await floating.getByRole('button', { name: 'Collapse text input', exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole('button', { name: 'Exit full screen', exact: true }).click();
    assert.equal(await composer.innerHTML(), draftHtml);
    assert.ok(await composer.evaluate(node => node === (window as Window & { originalComposer?: Element }).originalComposer));
    checks.push('minimize uses a 36px icon and restores the previous presentation; narrow layout stays in bounds; the same editor and attachments survive full view');

    // Continue typing while the first save is in flight, then close immediately.
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let writes = 0;
    await page.route('**/api/files/save', async route => { if (++writes === 1) await gate; await route.continue(); });
    await page.getByRole('button', { name: 'View source', exact: true }).click();
    await editor.click(); await editor.press('Control+End'); await page.keyboard.insertText('\nFirst write.');
    await editor.press('Control+s');
    await page.waitForFunction(() => document.querySelector('.yard-file-editor [role=status]')?.textContent === 'Saving…');
    await page.keyboard.insertText('\nTyped during save.'); release();
    await saved();
    assert.ok((await readFile(reportPath, 'utf8')).endsWith('\nFirst write.\nTyped during save.'));
    await page.unroute('**/api/files/save');
    await editor.click(); await editor.press('Control+End'); await page.keyboard.insertText('\nFlushed on close.');
    await page.getByRole('button', { name: 'Close AGENTS.md tab', exact: true }).click();
    await editor.waitFor({ state: 'hidden' });
    assert.ok((await readFile(reportPath, 'utf8')).endsWith('\nFlushed on close.'));
    checks.push('typing during a save uses the next revision and remains editable; closing flushes the final draft');

    await page.getByText('Open report', { exact: true }).first().click(); await editor.waitFor();
    await writeFile(reportPath, '# Changed externally\n');
    await editor.click(); await editor.press('Control+End'); await page.keyboard.insertText('\nLocal draft'); await editor.press('Control+s');
    await page.locator('.yard-file-edit-error').getByText(/源文件已变化/).waitFor();
    assert.equal(await readFile(reportPath, 'utf8'), '# Changed externally\n');
    const downloadEvent = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save draft as…', exact: true }).click();
    assert.ok((await readFile((await (await downloadEvent).path())!, 'utf8')).endsWith('\nLocal draft'));
    const firstClose = page.waitForEvent('dialog');
    await page.getByRole('button', { name: 'Close AGENTS.md tab', exact: true }).click();
    await (await firstClose).dismiss();
    assert.ok(await editor.isVisible());
    const secondClose = page.waitForEvent('dialog');
    await page.getByRole('button', { name: 'Close AGENTS.md tab', exact: true }).click();
    await (await secondClose).accept();
    await editor.waitFor({ state: 'hidden' });
    checks.push('external changes are not overwritten; failed save retains/downloads the draft; dismissing close retains the editor');

    await page.getByText('Open rich', { exact: true }).first().click(); await editor.waitFor();
    await filePane.locator('summary').filter({ hasText: '元数据' }).waitFor();
    await filePane.locator('.katex').first().waitFor();
    await filePane.locator('.yard-source-mermaid svg').first().waitFor({ timeout: 40_000 });
    await filePane.getByRole('img', { name: 'Fixture' }).waitFor();
    await page.screenshot({ path: join(output, 'rich-preview.png'), animations: 'disabled' });
    await editor.click(); await editor.press('Control+End'); await editor.press('Enter'); await page.keyboard.insertText('Rich tail.'); await editor.press('Control+s'); await saved();
    assert.equal(await readFile(join(root, 'rich.md'), 'utf8'), rich + '\nRich tail.');
    checks.push('metadata, math, Mermaid and images render while preserving their source during edits');
    await page.getByRole('button', { name: 'Close rich.md tab', exact: true }).click();
    await page.getByText('Open large', { exact: true }).first().click();
    await filePane.getByRole('heading', { name: 'Large fixture', exact: true }).waitFor();
    assert.equal(reads.length, 1); assert.equal(reads[0]!.status, 206); assert.equal(reads[0]!.bytes, 65_536);
    assert.ok(await filePane.locator('.cm-line').count() < 1000);
    assert.equal(await filePane.locator('.cm-content').getAttribute('contenteditable'), 'false', 'an incomplete prefix cannot be saved');
    await page.screenshot({ path: join(output, 'large-prefix.png'), animations: 'disabled' });
    await filePane.getByRole('heading', { name: 'Large fixture', exact: true }).click();
    await editor.waitFor();
    await editor.click(); await editor.press('Control+Home'); await editor.press('End'); await page.keyboard.insertText(' edited'); await editor.press('Control+s'); await saved();
    assert.equal(await readFile(join(root, 'large.md'), 'utf8'), large.replace('Large fixture', 'Large fixture edited'));
    assert.ok(await filePane.locator('.cm-line').count() < 1000);
    await editor.press('Control+z'); await editor.press('Control+s'); await saved();
    assert.equal(await readFile(join(root, 'large.md'), 'utf8'), large, 'undo never restores the incomplete prefix');
    result.large = { reads, renderedLines: await filePane.locator('.cm-line').count(), lines: large.split('\n').length };
    checks.push('169,442 line Markdown starts with a 64 KiB prefix and virtual DOM; first edit validates the whole file and saves without truncation');
    await page.getByRole('button', { name: 'Close large.md tab', exact: true }).click();
    await page.getByText('Jump to report line', { exact: true }).first().click(); await editor.waitFor();
    await filePane.getByText(/Report row 161877/).waitFor();
    assert.ok(await filePane.locator('.cm-line').count() < 1000);
    checks.push('source line links jump directly through the virtual editor');
    await page.getByRole('button', { name: 'Close large.md tab', exact: true }).click();
    const outputs = page.locator('.yard-source-outputs:visible');
    await outputs.getByRole('button', { name: 'rich.md', exact: true }).waitFor();
    assert.equal(await outputs.getByRole('button', { name: 'removed.md', exact: true }).count(), 0);
    assert.equal(await outputs.getByRole('alert').count(), 0);
    assert.equal((await page.request.head(app.url + '/api/files/content?' + new URLSearchParams({ path: join(root, 'removed.md') }))).status(), 404);
    let failCheck = true;
    await page.route(url => url.pathname === '/api/files/content' && url.searchParams.get('path') === join(root, 'rich.md'), async route => {
      if (route.request().method() === 'HEAD' && failCheck) await route.fulfill({ status: 503 }); else await route.continue();
    });
    await page.reload({ waitUntil: 'commit' });
    await outputs.getByRole('alert').waitFor();
    await outputs.getByRole('button', { name: 'AGENTS.md', exact: true }).waitFor();
    await page.screenshot({ path: join(output, 'summary-connection-failure.png'), animations: 'disabled' });
    failCheck = false;
    await outputs.getByRole('button', { name: 'Try again', exact: true }).click();
    await outputs.getByRole('alert').waitFor({ state: 'hidden' });
    await outputs.getByRole('button', { name: 'rich.md', exact: true }).waitFor();
    await page.screenshot({ path: join(output, 'summary-loaded.png'), animations: 'disabled' });
    checks.push('Summary skips moved/deleted files without a false failure; real connection failures preserve available files and Retry recovers');
    assert.deepEqual(errors, []);
  }
} catch (error) {
  result.failure = error instanceof Error ? error.stack : String(error);
  await page.screenshot({ path: join(output, 'failure.png'), animations: 'disabled' }).catch(() => {});
  await writeFile(join(output, 'failure-dom.txt'), await page.locator('body').ariaSnapshot());
  throw error;
} finally {
  await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2));
  await browser.close(); await app.close(); await fake.close();
  await new Promise<void>((done, reject) => website.close(error => error ? reject(error) : done()));
  await rm(root, { recursive: true, force: true });
}
console.log(JSON.stringify({ output, checks, errors }));
