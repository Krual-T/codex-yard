// Real CLI + a loopback scripted provider. No personal chats or external model
// requests. Screenshots and optional private Word input stay under .local/.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createConnection } from 'node:net';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import type { Browser, Download, FrameLocator, Page } from 'playwright-core';
import type { Page as RpcPage, TurnSummary } from '../lib/codex-protocol.ts';
import { createNativeWorkbench } from '../src/native/server.ts';
import { networkScopeKey } from '../src/workspace/document-network-model.ts';

const root = await mkdtemp('/tmp/yard-file-preview-');
const codexHome = join(root, 'codex'), dataDir = join(root, 'data'), files = join(root, 'files');
const output = resolve(process.env.AGENTS_PREVIEW_EVIDENCE ?? '.local/file-previews');
const sshFixture = process.env.AGENTS_PREVIEW_SSH === '1';
const sourceWorkspace = process.argv.includes('--source-workspace');
const hostId = sshFixture ? 'remote-ssh-discovered:previews' : 'local';
const remoteRoot = join(root, 'remote');
const remoteCommands: string[] = [];
await Promise.all([mkdir(codexHome), mkdir(dataDir), mkdir(files), mkdir(output, { recursive: true })]);
const assets = resolve('vendor/codex-app/26.1013.40934/webview/assets');
// Insert a legal gap before the ZIP central directory to exercise the original
// size regression without committing a large or private document.
function largeZip(input: Buffer) {
  const end = input.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0);
  const directory = input.readUInt32LE(end + 16), padding = 12 * 1024 * 1024;
  const result = Buffer.concat([input.subarray(0, directory), Buffer.alloc(padding), input.subarray(directory)]);
  result.writeUInt32LE(directory + padding, end + padding + 16);
  return result;
}
function pdf() {
  let document = '%PDF-1.4\n';
  const stream = 'BT /F1 24 Tf 50 700 Td (PDF_PREVIEW_OK) Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>',
    `<< /Length ${stream.replace('PDF_PREVIEW_OK', 'PDF_PAGE_2_OK').length} >>\nstream\n${stream.replace('PDF_PREVIEW_OK', 'PDF_PAGE_2_OK')}\nendstream`];
  const offsets = [0];
  objects.forEach((object, index) => { offsets.push(document.length); document += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = document.length;
  document += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) document += `${String(offset).padStart(10, '0')} 00000 n \n`;
  return document + `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}
const word = await readFile(join(assets, 'project-brief-e08b85749970.docx'));
const imageDirectory = join(files, '配图');
await mkdir(imageDirectory);
await mkdir(join(files, '文档网络'));
await mkdir(join(files, '.agents'));
await Promise.all([
  writeFile(join(files, '.agents', 'guide.md'), '# HIDDEN_FOLDER_PREVIEW_OK'),
  writeFile(join(files, '文档网络', 'start.md'), '---\ntags: [knowledge]\n---\n# NETWORK_CLI_START\n\n[Next](./next.md)'),
  writeFile(join(files, '文档网络', 'next.md'), '# NETWORK_CLI_NEXT\n\n[[start]]'),
]);
const imagePath = join(imageDirectory, '图片.svg');
const image = '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="24"><rect width="48" height="24" fill="green"/></svg>';
const htmlImageName = '交互 #1%.html';
const htmlImage = '<h2 id="embedded-host">LOCAL_HTML_EMBED</h2><button onclick="this.textContent=\'EMBED_CLICK_OK\'">交互验证</button>'
  + '<script>document.documentElement.dataset.widgetBridge=String(!!window.openai)</script>';
await Promise.all([
  writeFile(imagePath, image),
  writeFile(join(imageDirectory, htmlImageName), htmlImage),
  writeFile(join(imageDirectory, '空格 #1%.svg'), image),
  writeFile(join(root, '外部图片.svg'), image),
]);
const markdownImages = [
  ['绝对路径图片', imagePath],
  ['相对路径图片', './配图/图片.svg'],
  ['父目录图片', '../外部图片.svg'],
  ['文件URL图片', pathToFileURL(imagePath).href],
  ['编码路径图片', './配图/' + encodeURIComponent('空格 #1%.svg')],
];
await Promise.all([
  writeFile(join(files, 'Word.docx'), word),
  process.env.AGENTS_PREVIEW_DOCX ? cp(process.env.AGENTS_PREVIEW_DOCX, join(files, '大文档.docx')) : writeFile(join(files, '大文档.docx'), largeZip(word)),
  cp(join(assets, 'project-tracker-12f7a4dcd6be.xlsx'), join(files, 'Excel.xlsx')),
  cp(join(assets, 'design-review-df0c95705aed.pptx'), join(files, 'PowerPoint.pptx')),
  writeFile(join(files, '文档.pdf'), pdf()),
  writeFile(join(files, '页面.html'), '<!doctype html><meta charset="utf-8"><h1>HTML_PREVIEW_OK 中文</h1><button onclick="this.textContent=\'CLICK_OK\'">点击验证</button>'),
  writeFile(join(files, '说明.md'), '---\ntitle: 文件元数据\ntags: [preview, 中文]\n---\n'
    + '# MARKDOWN_PREVIEW_OK 中文\n\n**加粗正文**\n\nx<sup>2</sup> + y^3^\n\n| 列 | 值 |\n|---|---|\n| 测试 | 42 |\n\n'
    + markdownImages.map(([label, path]) => `![${label}](${path})`).join('\n\n')
    + '\n\n![引用式图片][fixture-image]\n\n[fixture-image]: ./配图/图片.svg\n'
    + (sourceWorkspace ? '\n\n![嵌入图解](./配图/' + encodeURIComponent(htmlImageName) + ')\n' : '')),
  writeFile(join(files, '数据.csv'), 'name,value\nCSV_PREVIEW_OK,42\n'),
]);
if (sshFixture) {
  await mkdir(remoteRoot);
  await cp(files, join(remoteRoot, 'files'), { recursive: true });
  // Distinct image dimensions detect accidental reads from the local host.
  const remoteImage = image.replaceAll('48', '64');
  await Promise.all([
    writeFile(join(remoteRoot, 'files', '配图', '图片.svg'), remoteImage),
    writeFile(join(remoteRoot, 'files', '配图', '空格 #1%.svg'), remoteImage),
    writeFile(join(remoteRoot, 'files', '配图', htmlImageName), htmlImage.replace('LOCAL_HTML_EMBED', 'REMOTE_HTML_EMBED')),
    writeFile(join(remoteRoot, '外部图片.svg'), remoteImage),
    writeFile(join(dataDir, 'native-state.json'), JSON.stringify({ globals: { 'remote-connection-auto-connect-by-host-id': { [hostId]: true } } })),
  ]);
}
if (process.env.AGENTS_TEST_CONFIGURATION_SNAPSHOT) await cp(process.env.AGENTS_TEST_CONFIGURATION_SNAPSHOT, join(dataDir, 'configuration-snapshot'), { recursive: true });
const names = ['Word.docx', '大文档.docx', 'Excel.xlsx', 'PowerPoint.pptx', '文档.pdf', '页面.html', '说明.md', '数据.csv'];
const nativeCitations = process.argv.includes('--native-citations');
const answer = '文件预览验收\n\n' + names.map(name => nativeCitations
  ? ':codex-file-citation{path=' + JSON.stringify(join(files, name)) + ' purpose="output"}'
  : `[${name}](${join(files, name)})`).join('\n\n') + (nativeCitations ? [2, 1].map(page =>
    '\n\n:codex-file-citation{path=' + JSON.stringify(join(files, '文档.pdf')) + ' purpose="source" artifact_kind="document" page_number="' + page + '" label="Reference"}').join('') : '')
  + (sourceWorkspace ? '\n\n```mermaid\nflowchart LR\n  A[Start] --> B[Finish]\n```' : '');
const provider = createServer(async (request, response) => {
  for await (const _chunk of request) { /* Consume the scripted fixture request. */ }
  const id = 'preview-response', item = { id: 'preview-message', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: answer, annotations: [] }] };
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
const port = (provider.address() as import('node:net').AddressInfo).port;
await writeFile(join(codexHome, 'config.toml'), `model = "gpt-5.2-codex"\nmodel_provider = "fixture"\napproval_policy = "never"\nsandbox_mode = "read-only"\n[model_providers.fixture]\nname = "Preview fixture"\nbase_url = "http://127.0.0.1:${port}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\n[features]\ncode_mode = false\n`);
const socketPath = join(root, 'backend.sock');
const child = spawn(process.env.AGENTS_TEST_CODEX_BIN ?? 'codex', ['app-server', '--listen', 'unix://' + socketPath], { env: { PATH: process.env.PATH, CODEX_HOME: codexHome, LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'] });
let backendLog = ''; child.stdout.on('data', chunk => { backendLog += chunk; }); child.stderr.on('data', chunk => { backendLog += chunk; });
let startupError: Error | undefined; child.on('error', error => { startupError = error; });
let app: Awaited<ReturnType<typeof createNativeWorkbench>> | undefined, browser: Browser | undefined, page: Page | undefined;
const errors: string[] = [], consoleErrors: string[] = [], checks: string[] = [];
const report: Record<string, unknown> = { renderer: sourceWorkspace ? 'React/TypeScript (reference 26.1013.40934)' : '26.1013.40934', hostId, checks, errors, consoleErrors };
async function waitUntil(read: () => Promise<boolean>) {
  const until = Date.now() + 60000;
  while (Date.now() < until) { if (await read()) return; await delay(100); }
  throw new Error('Preview fixture timed out');
}
try {
  if (process.env.AGENTS_TEST_MASKED_APP) { assert.deepEqual(await readdir(process.env.AGENTS_TEST_MASKED_APP), []); report.desktopInstallationUnavailable = true; }
  await waitUntil(async () => { if (startupError) throw startupError; try { await access(socketPath); return true; } catch { if (child.exitCode != null) throw new Error(backendLog); return false; } });
  app = await createNativeWorkbench({ port: 0, dataDir, workspace: files, socketPath, codexHome, sourceWorkspace,
    hostCatalog: { hosts: sshFixture ? [{ hostId, displayName: 'Preview SSH fixture', sshAlias: 'preview-fixture', sshHost: 'preview-fixture', sshPort: null, identity: null }] : [], projects: [], assignments: {} },
    sshStream: (_host, onPaths) => { onPaths?.({ homeDirectory: root, codexHome }); return createConnection(socketPath); },
    remoteFileCommand: async (host, command, maxBytes, signal) => {
      assert.equal(host.hostId, hostId); remoteCommands.push(command);
      return (await promisify(execFile)('/bin/sh', ['-c', command.replaceAll(root, remoteRoot)], { encoding: 'buffer', maxBuffer: maxBytes + 1, signal })).stdout;
    },
    httpFetch: async () => new Response('Offline fixture', { status: 503 }) });
  report.cli = app.control.server?.userAgent;
  const { thread } = await app.control.request('thread/start', { cwd: files });
  await app.control.request('thread/name/set', { threadId: thread.id, name: '文件预览验收' });
  await app.control.request('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'Show the preview fixture files.' }] }, { mutating: true });
  await waitUntil(async () => (await app!.control.request<RpcPage<TurnSummary>>('thread/turns/list', { threadId: thread.id, itemsView: 'full' })).data.some(turn => turn.status === 'completed'));
  browser = process.env.AGENTS_TEST_BROWSER_WS ? await chromium.connect(process.env.AGENTS_TEST_BROWSER_WS)
    : await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  page = await browser.newPage({ viewport: process.argv.includes('--narrow') ? { width: 402, height: 874 } : { width: 1440, height: 1000 } });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  await page.addLocatorHandler(page.getByRole('button', { name: '继续使用当前模型', exact: true }), async button => { await button.click(); });
  const route = app.url + '/?initialRoute=' + encodeURIComponent('/local/' + thread.id + (sshFixture ? '?hostId=' + hostId : ''));
  const openChat = async () => {
    await page!.goto(route, { waitUntil: 'domcontentloaded' });
    if (!sourceWorkspace) {
      const tab = page!.getByRole('tab', { name: /文件预览验收/ }).first();
      await tab.waitFor({ timeout: 60000 }); await tab.click();
    } else await page!.getByRole('region', { name: 'Conversation', exact: true }).getByText('文件预览验收', { exact: true }).waitFor({ timeout: 60000 });
  };
  await openChat();
  if (sourceWorkspace) {
    const block = page.getByRole('region', { name: 'Conversation', exact: true }).locator('[data-mermaid-block]');
    await block.getByRole('img', { name: 'Mermaid diagram', exact: true }).waitFor();
    await block.hover();
    await block.getByRole('button', { name: 'Expand diagram', exact: true }).click();
    const preview = page.getByRole('dialog', { name: 'Image preview', exact: true });
    await preview.getByRole('img', { name: 'Mermaid diagram', exact: true }).evaluate(image => (image as HTMLImageElement).decode());
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'hidden' });
    checks.push('Mermaid from a real CLI reply renders and opens the standalone image preview');
  }
  const selected = process.argv.slice(2).filter(value => !value.startsWith('--'));
  for (const [index, name] of (selected.length ? selected : names).entries()) {
    const card = page.getByRole('button', { name: '打开 ' + name, exact: true }).first();
    // Only the first three artifacts appear as cards; later files remain
    // available as the original output-panel buttons.
    const link = /\.(html|md|csv)$/.test(name) ? page.getByText(name, { exact: true }).first() : await card.isVisible() ? card : page.getByRole('button', { name, exact: true }).last();
    await link.waitFor({ timeout: 60000 }); await link.click();
    if (sourceWorkspace && /\.(xlsx|pptx|docx|pdf)$/.test(name)) await Promise.race([
      (name.endsWith('.docx') ? page.frameLocator('iframe[title="Word document"]').locator('.docx').first() : page.locator('.yard-source-document-preview canvas').first()).waitFor({ timeout: 60000 }),
      page.locator('.yard-source-document-preview [role="alert"]').waitFor().then(() => { throw new Error('Document preview failed: ' + consoleErrors.join('\n')); }),
    ]);
    if (name.endsWith('.docx')) {
      const text = name === '大文档.docx' ? process.env.AGENTS_PREVIEW_DOCX_TEXT ?? 'Project Brief' : 'Project Brief';
      const documentView: Page | FrameLocator = sourceWorkspace ? page.frameLocator('iframe[title="Word document"]') : page;
      await documentView.getByText(text, { exact: false }).last().waitFor({ timeout: 60000 });
      await documentView.locator('body').evaluate(async () => { await Promise.all([...document.images].map(image => image.decode().catch(() => {}))); });
      await page.waitForFunction(() => [...document.images].filter(image => image.src.startsWith('blob:') || image.src.startsWith('data:')).every(image => image.complete && image.naturalWidth > 0));
      const images: { complete: boolean; width: number }[] = await documentView.locator('body').evaluate(() => [...document.images].filter(image => image.src.startsWith('blob:') || image.src.startsWith('data:')).map(image => ({ complete: image.complete, width: image.naturalWidth })));
      assert.ok(images.every(image => image.complete && image.width > 0));
      if (sourceWorkspace) {
        const frame = page.locator('iframe[title="Word document"]');
        assert.equal(await frame.getAttribute('sandbox'), 'allow-same-origin');
        assert.ok(await frame.evaluate(element => element.clientWidth >= element.parentElement!.clientWidth - 2));
        assert.ok(await documentView.locator('section.docx').first().evaluate(page => page.getBoundingClientRect().right <= document.documentElement.clientWidth + 2));
      }
      checks.push(name + ': document text and ' + images.length + ' embedded images render at the pane width');
    } else if (name === '页面.html') {
      const frame = page.frameLocator('iframe[title="页面.html"]');
      await frame.getByRole('heading', { name: 'HTML_PREVIEW_OK 中文' }).waitFor();
      await frame.getByRole('button', { name: '点击验证' }).click();
      await frame.getByRole('button', { name: 'CLICK_OK' }).waitFor();
      assert.equal(await frame.locator('body').evaluate(() => { try { return !!parent.document; } catch { return false; } }), false);
      const modes = sourceWorkspace ? page.getByRole('region', { name: 'File preview', exact: true }).locator('.yard-file-toolbar') : page.getByRole('group', { name: 'HTML 显示方式' });
      const editor = page.locator(sourceWorkspace ? '.yard-source-file-mode .cm-content' : '[data-pierre-editor-surface]');
      const mode = page.locator(sourceWorkspace ? '.yard-source-file-mode' : '.yard-html-mode');
      await modes.getByRole('button', { name: sourceWorkspace ? 'View source' : '源码', exact: true }).click();
      await editor.waitFor();
      const sourceEditor = await editor.elementHandle();
      assert.equal(await mode.filter({ has: page.locator('iframe') }).getAttribute('inert'), '');
      await modes.getByRole('button', { name: sourceWorkspace ? 'View preview' : '预览', exact: true }).click();
      await frame.getByRole('button', { name: 'CLICK_OK' }).waitFor();
      await modes.getByRole('button', { name: sourceWorkspace ? 'View source' : '源码', exact: true }).click();
      assert.ok(await editor.evaluate((editor, previous) => editor === previous, sourceEditor));
      // Rapid reversals must leave exactly one interactive mode and preserve
      // the preview's state. The hidden mode stays out of keyboard navigation.
      await modes.getByRole('button', { name: sourceWorkspace ? 'View preview' : '预览', exact: true }).click();
      await modes.getByRole('button', { name: sourceWorkspace ? 'View source' : '源码', exact: true }).click();
      await modes.getByRole('button', { name: sourceWorkspace ? 'View preview' : '预览', exact: true }).click();
      await frame.getByRole('button', { name: 'CLICK_OK' }).waitFor();
      const modeSelector = sourceWorkspace ? '.yard-source-file-mode' : '.yard-html-mode';
      assert.equal(await page.locator(modeSelector + ':not([inert])').count(), 1);
      assert.equal(await page.locator(modeSelector + '[inert]').evaluate(element => element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true'), true);
      await page.waitForFunction(() => [...document.querySelectorAll('.yard-html-mode')].every(mode =>
        !mode.getAnimations().some(animation => animation.playState === 'running')));
      assert.equal(await page.locator(modeSelector + '[inert]').evaluate(element => getComputedStyle(element).visibility === 'hidden' || getComputedStyle(element).display === 'none'), true);
      await sourceEditor?.dispose();
      checks.push('HTML retains preview and editor state across repeated/rapid mode switches; hidden content is inert and the sandbox blocks parent access');
    } else if (name.endsWith('.md')) {
      // The upstream rich-text preview marks its DOM as a textbox, so its
      // rendered heading and table cells are not exposed as ARIA roles.
      await page.getByText('MARKDOWN_PREVIEW_OK 中文', { exact: true }).waitFor();
      await page.getByText('加粗正文', { exact: true }).waitFor();
      await page.getByText('测试', { exact: true }).waitFor();
      checks.push('Markdown renders its heading, bold text and table');
      if (sourceWorkspace) {
        const preview = page.getByRole('region', { name: 'File preview', exact: true });
        assert.equal(await preview.getByRole('region', { name: 'Metadata', exact: true }).isVisible(), false);
        await preview.locator('summary').filter({ hasText: '元数据' }).click();
        await preview.getByRole('region', { name: 'Metadata', exact: true }).getByText('文件元数据', { exact: true }).waitFor();
        assert.deepEqual(await preview.locator('sup').allTextContents(), ['2', '3']);
        const modes = preview.locator('.yard-file-toolbar');
        await modes.getByRole('button', { name: sourceWorkspace ? 'View source' : '源码', exact: true }).click();
        const content = preview.locator('.cm-content[contenteditable=true]:visible');
        await content.waitFor(); await content.press('Control+a'); await content.press('Control+c');
        await page.waitForFunction(expected => navigator.clipboard.readText().then(value => value === expected), await readFile(join(files, name), 'utf8'));
        await modes.getByRole('button', { name: sourceWorkspace ? 'View preview' : '预览', exact: true }).click();
        checks.push('Markdown metadata and superscripts render through the real CLI; source retains original YAML');
        const embedded = preview.frameLocator('iframe[title="嵌入图解"]');
        await embedded.getByRole('heading', { name: sshFixture ? 'REMOTE_HTML_EMBED' : 'LOCAL_HTML_EMBED', exact: true }).waitFor();
        assert.equal(await embedded.locator('html').getAttribute('data-widget-bridge'), 'true');
        await embedded.getByRole('button', { name: '交互验证', exact: true }).click();
        await embedded.getByRole('button', { name: 'EMBED_CLICK_OK', exact: true }).waitFor();
        await modes.getByRole('button', { name: sourceWorkspace ? 'View source' : '源码', exact: true }).click();
        await modes.getByRole('button', { name: sourceWorkspace ? 'View preview' : '预览', exact: true }).click();
        await embedded.getByRole('button', { name: 'EMBED_CLICK_OK', exact: true }).waitFor();
        checks.push('Markdown HTML embeds resolve encoded relative paths on the selected host, expose the visualization bridge and retain controls across source switches');
      }
      report.markdownRoute = page.url();
      for (const label of [...markdownImages.map(([label]) => label), '引用式图片']) {
        const rendered = page.getByRole('img', { name: label, exact: true });
        await rendered.scrollIntoViewIfNeeded();
        await rendered.evaluate(image => (image as HTMLImageElement).decode());
        assert.equal(await rendered.evaluate(image => (image as HTMLImageElement).naturalWidth), sshFixture ? 64 : 48, label);
        assert.equal(new URL(await rendered.getAttribute('src') ?? '', app.url).searchParams.get('hostId'), hostId, label);
      }
      checks.push('Markdown absolute, relative, parent, file URL, encoded and reference images load');
      if (sshFixture) { assert.ok(remoteCommands.length > 0); checks.push('SSH image requests preserve the selected host and render different remote image bytes'); }
    } else if (name.endsWith('.pdf')) {
      await page.getByText('PDF_PREVIEW_OK', { exact: true }).waitFor({ timeout: 60000 });
      if (sourceWorkspace) {
        await page.getByRole('button', { name: 'Next page', exact: true }).click();
        await page.getByText('PDF_PAGE_2_OK', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Previous page', exact: true }).click();
        await page.getByText('PDF_PREVIEW_OK', { exact: true }).waitFor();
        await page.getByLabel('Zoom', { exact: true }).selectOption('1.25');
        await page.waitForFunction(() => document.querySelector<HTMLCanvasElement>('.yard-source-pdf canvas')?.width === Math.ceil(595 * 1.25 * Math.min(devicePixelRatio || 1, 2)));
        await page.getByLabel('Zoom', { exact: true }).selectOption('fit');
      }
      checks.push('PDF renders pages and selectable text; page navigation and zoom work');
    } else if (name.endsWith('.csv')) {
      if (sourceWorkspace) {
        const formula = page.getByRole('textbox', { name: 'Formula bar', exact: true });
        await formula.waitFor();
        assert.equal(await formula.inputValue(), 'name');
        await page.waitForFunction(() => [...document.querySelectorAll('canvas')].some(canvas => canvas.width > 200 && canvas.height > 100));
        const downloading: Promise<Download> = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download file', exact: true }).click();
        const download = await downloading;
        assert.equal(download.suggestedFilename(), name);
        assert.equal(await readFile((await download.path())!, 'utf8'), await readFile(join(files, name), 'utf8'));
        checks.push('CSV renders in the native spreadsheet with the first cell selected and its original data available');
      } else {
        await page.locator('[data-pierre-editor-surface]').waitFor();
        await page.getByText('CSV_PREVIEW_OK', { exact: false }).waitFor();
        checks.push('CSV renders its source text');
      }
    } else {
      if (name.endsWith('.pptx')) {
        const contents = page.getByRole('button', { name: 'Show table of contents', exact: true });
        if (await contents.isVisible()) await contents.click();
        await page.getByRole('navigation', { name: 'Table of contents' }).getByText(/^[1-9][0-9]* slides$/).waitFor({ timeout: 60000 });
      }
      await page.locator('canvas').first().waitFor({ timeout: 60000 });
      await page.waitForFunction(() => [...document.querySelectorAll('canvas')].some(canvas => canvas.width > 200 && canvas.height > 100));
      assert.doesNotMatch(await page.locator('body').innerText(), /Couldn.t load this preview|无法加载此预览/);
      checks.push(name + ': native document canvas renders');
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ': viewport has no horizontal overflow');
    await page.screenshot({ path: join(output, `${index + 1}-${name}.png`) });
    await writeFile(join(output, `${index + 1}.txt`), await page.locator('body').ariaSnapshot());
    console.log(checks.at(-1));
    await openChat();
  }
  if (nativeCitations && sourceWorkspace) {
    for (const number of [2, 1]) {
      await page.getByRole('region', { name: 'Conversation', exact: true }).getByRole('button', { name: `文档.pdf (page ${number})`, exact: true }).click();
      await page.getByText(number === 2 ? 'PDF_PAGE_2_OK' : 'PDF_PREVIEW_OK', { exact: true }).waitFor();
      if (process.argv.includes('--narrow')) await page.getByRole('button', { name: 'Close right sidebar', exact: true }).click();
    }
    checks.push('Native document citations navigate directly between pages of the same open PDF');
  }
  if (sourceWorkspace) {
    const openFiles = async () => {
      await openChat();
      const openPanel = page!.getByRole('button', { name: 'Open right sidebar', exact: true });
      if (await openPanel.count()) await openPanel.click();
      await page!.getByRole('button', { name: 'New tab', exact: true }).last().click();
      await page!.locator('.yard-new-tab-card').filter({ hasText: /^Files$/ }).click();
    };
    await openFiles();
    const filesPanel = page.getByRole('complementary', { name: 'Files', exact: true });
    await filesPanel.getByRole('treeitem', { name: '.agents', exact: true }).click();
    await filesPanel.getByRole('treeitem', { name: 'guide.md', exact: true }).click();
    await filesPanel.getByRole('heading', { name: 'HIDDEN_FOLDER_PREVIEW_OK', exact: true }).waitFor();
    checks.push('Files shows and expands hidden directories by default and opens their contents');
    const openNetwork = async () => {
      await openFiles();
      await page!.getByRole('button', { name: '文档网络', exact: true }).click();
    };
    await openNetwork();
    const network = page.getByRole('region', { name: '文档网络', exact: true });
    const picker = network.getByRole('form', { name: '选择文档范围', exact: true });
    await picker.getByRole('list', { name: '选择文档文件夹', exact: true }).getByRole('button', { name: '文档网络', exact: true }).click();
    await picker.getByRole('button', { name: '打开文档网络', exact: true }).click();
    const graph = network.getByRole('group', { name: '文档关系图', exact: true });
    await graph.locator('canvas[data-layout="ready"][data-nodes="2"]').waitFor();
    await network.getByRole('button', { name: '图谱设置', exact: true }).click();
    await network.locator('.yard-source-network-documents').getByRole('button', { name: /^NETWORK_CLI_START/ }).click();
    await network.getByRole('region', { name: '选中文档', exact: true }).getByRole('heading', { name: '出链 1', exact: true }).waitFor();
    await network.getByRole('region', { name: '选中文档', exact: true }).getByRole('button', { name: '打开文档', exact: true }).click();
    await page.getByRole('heading', { name: 'NETWORK_CLI_START', exact: true }).waitFor();
    await openNetwork();
    await network.getByText('已记住', { exact: true }).waitFor();
    await graph.locator('canvas[data-layout="ready"][data-nodes="2"]').waitFor();
    assert.equal(JSON.parse(await readFile(join(dataDir, 'native-state.json'), 'utf8')).settings[networkScopeKey(hostId, files)], '文档网络');
    await page.screenshot({ path: join(output, 'document-network.png') });
    checks.push('Document network reads Markdown and double links through the selected real CLI host, opens originals and restores its saved folder');
  }
  if (sourceWorkspace && process.argv.includes('--floating-chat')) {
    await openChat();
    await page.getByText('说明.md', { exact: true }).first().click();
    await page.getByRole('button', { name: 'Enter full screen', exact: true }).click();
    const floating = page.locator('[data-floating-chat]');
    const composer = floating.getByRole('textbox', { name: 'Work with Codex', exact: true });
    const draft = 'Floating CLI fixture.\nRetain this second line.';
    await composer.fill(draft);
    await floating.getByRole('button', { name: 'Expand text input', exact: true }).click();
    await composer.press('End'); await composer.press('Enter');
    const before = (await app.control.request<RpcPage<TurnSummary>>('thread/turns/list', { threadId: thread.id, itemsView: 'full' })).data.length;
    await floating.getByRole('button', { name: 'Expand floating chat', exact: true }).click();
    await floating.getByRole('region', { name: 'Conversation', exact: true }).getByText('文件预览验收', { exact: true }).waitFor();
    await floating.getByRole('button', { name: 'Minimize floating chat', exact: true }).click();
    await floating.getByRole('button', { name: 'Restore floating chat', exact: true }).click();
    assert.match(await composer.innerText(), /Retain this second line/);
    assert.equal((await app.control.request<RpcPage<TurnSummary>>('thread/turns/list', { threadId: thread.id, itemsView: 'full' })).data.length, before);
    await composer.press('Control+Enter');
    await waitUntil(async () => (await app!.control.request<RpcPage<TurnSummary>>('thread/turns/list', { threadId: thread.id, itemsView: 'full' })).data.filter(turn => turn.status === 'completed').length > before);
    const turns = (await app.control.request<RpcPage<TurnSummary>>('thread/turns/list', { threadId: thread.id, itemsView: 'full' })).data;
    assert.ok(turns.some(turn => turn.items.some(item => item.type === 'userMessage' && JSON.stringify(item.content).includes('Floating CLI fixture.'))));
    await page.waitForFunction(() => !document.querySelector('[data-floating-chat] [data-codex-composer]')?.textContent?.trim());
    await page.screenshot({ path: join(output, 'floating-chat-real-cli.png') });
    checks.push('real CLI receives Ctrl+Enter from the expanded floating input; Enter, minimize and restore preserve a single unsent draft and one backend turn');
  }
  assert.deepEqual(errors, []);
  const download = await fetch(app.url + '/api/files/download?' + new URLSearchParams({ path: join(files, '大文档.docx') }));
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), await readFile(join(files, '大文档.docx')));
  checks.push('Large Word download preserves the original bytes');
  report.ok = true;
} catch (error) {
  report.ok = false; report.failure = String(error); process.exitCode = 1;
  if (page && !page.isClosed()) { await page.screenshot({ path: join(output, 'failure.png') }); await writeFile(join(output, 'failure.txt'), await page.locator('body').ariaSnapshot()); }
} finally {
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  await writeFile(join(output, 'backend.log'), backendLog);
  await browser?.close(); await app?.close();
  if (child.pid) { child.kill('SIGTERM'); if (child.exitCode == null) await once(child, 'exit'); }
  await new Promise<void>(done => provider.close(() => done()));
  await rm(root, { recursive: true, force: true });
  console.log(JSON.stringify(report));
}
