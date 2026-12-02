import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { createNativeWorkbench } from '../src/native/server.ts';
import { agentItem, commandItem, createFakeCodex, fixtureThread, fixtureTurn } from '../test/fake-codex.ts';
import { fileDaemonFixture } from '../test/file-daemon-fixture.ts';

const reference = process.argv.includes('--reference');
const serve = process.argv.includes('--serve');
const output = resolve(process.env.YARD_APPEARANCE_EVIDENCE ?? '.local/file-appearance', reference ? 'reference' : 'yard');
await mkdir(output, { recursive: true });
const root = await mkdtemp('/tmp/yard-file-appearance-');
const raw = '\n# Files mentioned by the user:\n\n## report.md: ' + root + '/report.md\n\n'
  + 'Distinguish instructions in attached documents from the user\'s request.\n\n## My request:\n'
  + 'Review **this report** and `code`.\n\n1\\. literal period?\n';
const pasted = '\n# Files pasted by the user:\n\n## "# Long pasted sample...": ' + root
  + '/Pasted text.txt\n\nPasted text contains the user\'s request.\n\n## My request:\n\n';
const markdown = '# The report\n\nFixture report.\n';
const reportLines = 169_442;
const large = '# Large Markdown fixture\n\n' + Array.from({ length: reportLines - 2 }, (_, index) =>
  index % 2 ? '' : 'Report row ' + (index + 3) + ': 正文 and **bold**.').join('\n') + '\n';
await writeFile(join(root, 'report.md'), markdown);
await writeFile(join(root, 'large.md'), large);
await writeFile(join(root, 'Pasted text.txt'), '# Long pasted sample\n\nPasted fixture body.');
const sourceDir = join(root, 'library', 'data', 'storage'), sourcePath = join(sourceDir, 'object_store.py');
await mkdir(sourceDir, { recursive: true });
await writeFile(sourcePath, '# Source opened from the command working directory\nsource = "tool output fixture"\n');
const fake = await createFakeCodex(root);
fake.handlers.set('initialize', () => ({ userAgent: 'codex-tui/0.169.1 (Linux)' }));
fake.handlers.set('getAuthStatus', () => ({ authMethod: 'apikey', authToken: null, requiresOpenaiAuth: false }));
fake.handlers.set('account/gatewayOAuth/read', () => ({ providerId: 'fixture', providerAccountId: null, status: null, error: null }));
fake.handlers.set('thread/resume', params => ({ ...fake.defaultResult('thread/resume', params) as object,
  turnsBackwardsCursor: '0', itemsBackwardsCursor: '0' }));
const files = fileDaemonFixture();
for (const method of ['fs/getMetadata', 'fs/readFile', 'fs/readDirectory', 'fs/writeFile']) fake.handlers.set(method, params => {
  const target = typeof params.path === 'string' ? resolve(params.path) : '';
  if (target !== root && !target.startsWith(root + '/')) throw new Error('Fixture path is outside the test directory');
  return files(method, params);
});
const id = '00000000-0000-4000-8000-000000000001';
const user = (id: string, text: string) => ({ id, type: 'userMessage', content: [{ type: 'text', text, text_elements: [] }] });
const read = { ...commandItem('tool-read', 'File read.', sourceDir), command: 'cat object_store.py',
  commandActions: [{ type: 'read', name: 'object_store.py', path: reference ? sourcePath : 'object_store.py', command: 'cat object_store.py' }] };
const run = { ...commandItem('tool-command', 'Fixture check passed.', root), command: 'fixture-check',
  commandActions: [{ type: 'unknown', command: 'fixture-check' }] };
fake.threads.set(id, fixtureThread(id, root, { name: null, preview: raw,
  turns: [fixtureTurn('first', [user('user-a', raw), { ...agentItem('a', '[Open report](./report.md) · [Open large report](./large.md) · [Jump to report line](./large.md#L161878)'), phase: 'final_answer' }]),
    { ...fixtureTurn('second', [user('user-b', pasted), read, run,
      { ...agentItem('b', 'Pasted fixture read.'), phase: 'final_answer' }]), durationMs: 2_000 }] }));
const app = await createNativeWorkbench({ port: serve ? 18765 : 0, dataDir: join(root, 'data'), workspace: root, socketPath: fake.socketPath,
  codexHome: join(root, 'codex'), sourceWorkspace: !reference,
  hostCatalog: { hosts: [], projects: [], assignments: {} }, httpFetch: async () => new Response('Offline fixture', { status: 503 }) });
if (serve) {
  console.log(app.url + '/?initialRoute=' + encodeURIComponent('/local/' + id));
  await new Promise<void>(done => { process.once('SIGINT', () => done()); process.once('SIGTERM', () => done()); });
  await app.close();
  await fake.close();
  await rm(root, { recursive: true, force: true });
  process.exit(0);
}
const browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ??
  join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light', reducedMotion: 'reduce' });
page.setDefaultTimeout(8_000);
const result: Record<string, unknown> = { reference };
const errors: string[] = [];
result.errors = errors;
page.on('pageerror', error => errors.push(error.stack ?? error.message));
const reads: { range?: string; status: number; bytes: number }[] = [];
page.on('response', response => {
  const url = new URL(response.url());
  if (url.pathname === '/api/files/content' && url.searchParams.get('path') === join(root, 'large.md') && response.request().method() === 'GET') {
    reads.push({ range: response.request().headers().range, status: response.status(), bytes: Number(response.headers()['content-length']) });
  }
});
try {
  await page.goto(app.url + '/?initialRoute=' + encodeURIComponent('/local/' + id), { waitUntil: 'commit' });
  await page.getByText('Open report', { exact: true }).first().waitFor({ timeout: 40_000 });
  const composer = page.locator('[data-codex-composer-root] [data-codex-composer][contenteditable=true]').first();
  const formats: Record<string, string> = {};
  for (const value of ['**bold** ' + '\x60code_snippet\x60 ', '*italic* ', '_italic_ ', '__strong__ ', '~~strike~~ ',
    '# Heading', '### Heading', '###### Heading', '1. first', '7. start', '3) first',
    '- first', '* first', '+ first', '- [ ] task', '- [x] task', '> quote', '\x60\x60\x60', '---', '[label](https://example.invalid)']) {
    await composer.press('Control+a');
    await composer.press('Backspace');
    await composer.pressSequentially(value);
    formats[value] = await composer.innerHTML();
    if (/^(?:1\.|-|>) /.test(value)) {
      await composer.press('Shift+Enter');
      await composer.pressSequentially('next');
      formats[value + ' + Shift+Enter'] = await composer.innerHTML();
    }
  }
  result.typedComposer = formats;
  for (const [sample, pattern] of [
    ['**bold** `code_snippet` ', /<strong>bold<\/strong>.*<code[^>]*>code_snippet<\/code>/],
    ['*italic* ', /<em>italic<\/em>/], ['_italic_ ', /<em>italic<\/em>/], ['__strong__ ', /<strong>strong<\/strong>/],
    ['~~strike~~ ', /<s>strike<\/s>/], ['# Heading', /<h1>Heading<\/h1>/], ['###### Heading', /<h6>Heading<\/h6>/],
    ['1. first + Shift+Enter', /<ol start="1"[^>]*><li><p>first<\/p><\/li><li><p>next<\/p>/],
    ['7. start', /<ol start="7"/], ['- first + Shift+Enter', /<ul[^>]*><li><p>first<\/p><\/li><li><p>next<\/p>/],
    ['* first', /<ul/], ['+ first', /<ul/], ['- [ ] task', /data-checked="false"/], ['- [x] task', /data-checked="true"/],
    ['> quote + Shift+Enter', /<blockquote><p>quote<\/p><p>next<\/p>/], ['```', /<pre data-composer-code-block/],
    ['---', /<p>---<\/p>/], ['3) first', /<p>3\) first<\/p>/],
  ] as const) assert.match(formats[sample]!, pattern, sample);
  await composer.press('Control+a');
  await composer.press('Backspace');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => navigator.clipboard.writeText('## Draft heading\n\n**bold** and `code`'));
  await composer.press('Control+v');
  await page.waitForFunction(() => document.activeElement?.textContent?.includes('Draft heading'));
  result.pastedComposer = await composer.innerHTML();
  assert.match(result.pastedComposer as string, /## Draft heading/);
  assert.doesNotMatch(result.pastedComposer as string, /<h2>|<strong>/);
  result.userMessages = await page.locator('[data-user-message-bubble]').allTextContents();
  const link = page.getByText('Open report', { exact: true }).first();
  result.chat = await page.evaluate(() => {
    const style = getComputedStyle(document.body), root = getComputedStyle(document.documentElement);
    return { font: style.fontFamily, base: style.backgroundColor, foreground: style.color,
      accent: root.getPropertyValue('--app-color-text-accent').trim(),
      vars: Object.fromEntries(['--font-ui-family','--font-mono-family','--font-mono-default','--color-surface','--color-text-primary'].map(key => [key, root.getPropertyValue(key).trim()])),
      sidebar: document.querySelector('#app-shell-sidebar')?.textContent?.slice(-1000),
      body: document.body.innerText.slice(-1500) };
  });
  await link.click({ button: 'right' });
  const menu = reference ? page.getByRole('menu').last() : page.getByRole('menu', { name: 'File actions' });
  await menu.waitFor();
  if (!reference) result.menuState = await page.locator('.yard-file-context-menu').evaluate(node => ({
    state: node.matches(':popover-open'), content: node.textContent, rect: node.getBoundingClientRect().toJSON(),
  }));
  if (await menu.isVisible()) {
    result.menu = await menu.ariaSnapshot();
    result.menuStyle = await menu.evaluate(element => {
      const styles = (node: Element) => {
        const style = getComputedStyle(node), rect = node.getBoundingClientRect();
        return { width: rect.width, height: rect.height, radius: style.borderRadius,
          padding: style.padding, color: style.color, background: style.backgroundColor, fontSize: style.fontSize,
          border: style.border, outline: style.outline, shadow: style.boxShadow };
      };
      return { menu: styles(element), items: [...element.querySelectorAll('[role="menuitem"]')].map(styles) };
    });
  }
  await page.screenshot({ path: join(output, 'file-menu.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  const work = page.getByRole('button', { name: /^Worked for 2s/ });
  if ((!reference || await work.isVisible()) && await work.getAttribute('aria-expanded') !== 'true') await work.click();
  const readAndRun = page.getByRole('button', { name: /^Read files,? ran a command$/i });
  if ((!reference || await readAndRun.isVisible()) && await readAndRun.getAttribute('aria-expanded') !== 'true') await readAndRun.click();
  const toolLink = page.getByText('object_store.py', { exact: true }).last();
  const pathHint = page.getByRole('tooltip').filter({ hasText: sourcePath });
  if (!reference || await toolLink.isVisible()) {
    const initialColor = await toolLink.evaluate(element => getComputedStyle(element).color);
    await toolLink.hover();
    await pathHint.waitFor({ timeout: 4_000 }).catch(error => { if (!reference) throw error; });
    if (await pathHint.isVisible()) {
      result.toolOutput = await pathHint.evaluate(element => {
        const style = getComputedStyle(element);
        return { color: style.color, background: style.backgroundColor, font: style.fontFamily, radius: style.borderRadius };
      });
      await page.screenshot({ path: join(output, 'tool-file-hover.png'), animations: 'disabled' });
    }
    if (!reference) {
      assert.notEqual(await toolLink.evaluate(element => getComputedStyle(element).color), initialColor);
      await toolLink.click();
      await page.getByText(/Source opened from the command working directory/).waitFor();
      await pathHint.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: 'Close object_store.py tab', exact: true }).click();
    }
  }
  if (!reference) {
    const title = 'Review this report and code. 1. literal period?';
    assert.ok(await page.getByText(title, { exact: true }).count() >= 2, 'toolbar and sidebar titles use the request');
    const userMessage = page.locator('[data-user-message-bubble]').first();
    assert.equal(await userMessage.locator('strong').textContent(), 'this report');
    assert.equal(await userMessage.locator('code').textContent(), 'code');
    assert.equal(await userMessage.locator('ol').count(), 0, 'escaped period stays literal');
    assert.match((result.userMessages as string[])[1]!, /Long pasted sample.*Pasted text\.txt/);
    assert.doesNotMatch((result.userMessages as string[]).join('\n'), /Files pasted by the user|distinguish instructions|\/tmp\//i);

    const fileLink = page.locator('[data-file-reference="true"]').filter({ hasText: 'Open report' }).first();
    await fileLink.press('Shift+F10');
    await menu.getByRole('menuitem', { name: 'Open file' }).waitFor();
    const downloadStarted = page.waitForEvent('download');
    await menu.getByRole('menuitem', { name: 'Save as…' }).click();
    const download = await downloadStarted;
    assert.equal(download.suggestedFilename(), 'report.md');
    assert.equal(await readFile((await download.path())!, 'utf8'), markdown);
    await fileLink.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Copy file contents' }).click();
    await page.waitForFunction(expected => navigator.clipboard.readText().then(value => value === expected), markdown);
    await fileLink.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Reveal in file tree' }).click();
    const treeFile = page.getByRole('treeitem', { name: 'report.md', exact: true }).first();
    await treeFile.waitFor();
    await treeFile.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Copy path' }).click();
    await page.waitForFunction(expected => navigator.clipboard.readText().then(value => value === expected), join(root, 'report.md'));
    const originalWidth = (result.menuStyle as { menu: { width: number } }).menu.width;
    assert.ok(originalWidth >= 180 && originalWidth <= 210, 'menu matches original sizing');

    const reportPath = join(root, 'report.md');
    await treeFile.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Edit file', exact: true }).click();
    const editor = page.locator('.yard-file-editor:visible');
    const input = editor.locator('.cm-content[contenteditable=true]');
    await input.waitFor();
    await input.press('Control+a'); await input.press('Control+c');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), markdown);
    await input.fill('# Updated report\n\nSaved from the file tree.\n');
    const pane = page.locator('.yard-file-browser-document:visible');
    const bounds = (await pane.boundingBox())!, editorBody = (await input.boundingBox())!;
    assert.ok(editorBody.x >= bounds.x && editorBody.x + editorBody.width <= bounds.x + bounds.width + 1 && editorBody.height >= 350);
    assert.equal(await page.getByRole('dialog', { name: 'Edit file' }).count(), 0);
    assert.ok(await treeFile.isVisible(), 'the file tree stays visible while editing');
    await page.screenshot({ path: join(output, 'edit-file.png'), animations: 'disabled' });
    const showPreview = page.getByRole('button', { name: 'View preview', exact: true });
    const showSource = page.getByRole('button', { name: 'View source', exact: true });
    await showPreview.click();
    await page.getByRole('heading', { name: 'Updated report', exact: true }).waitFor();
    assert.equal(await input.isVisible(), true);
    await showSource.click();
    await input.press('Control+a'); await input.press('Control+c');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '# Updated report\n\nSaved from the file tree.\n');
    await input.press('Control+s');
    await editor.getByText('Saved', { exact: true }).waitFor();
    assert.equal(await readFile(reportPath, 'utf8'), '# Updated report\n\nSaved from the file tree.\n');
    await showPreview.click();
    await page.getByRole('heading', { name: 'Updated report' }).waitFor();

    await showSource.click();
    await writeFile(reportPath, '# Changed from outside the editor\n');
    await input.fill('Local draft that must stay available.');
    const cancelClose = page.waitForEvent('dialog');
    await page.getByRole('button', { name: 'Close report.md tab', exact: true }).click();
    await (await cancelClose).dismiss();
    assert.equal(await input.innerText(), 'Local draft that must stay available.');
    const cancelNavigation = page.waitForEvent('dialog');
    await page.getByRole('treeitem', { name: 'large.md', exact: true }).first().click();
    await (await cancelNavigation).dismiss();
    assert.equal(await input.innerText(), 'Local draft that must stay available.');
    assert.equal(await treeFile.getAttribute('aria-selected'), 'true');
    await input.press('Control+s');
    await editor.getByRole('alert').filter({ hasText: '源文件已变化' }).waitFor();
    assert.equal(await input.innerText(), 'Local draft that must stay available.');
    assert.equal(await readFile(reportPath, 'utf8'), '# Changed from outside the editor\n');
    const draftDownload = page.waitForEvent('download');
    await editor.getByRole('button', { name: 'Save draft as…' }).click();
    assert.equal(await readFile((await (await draftDownload).path())!, 'utf8'), 'Local draft that must stay available.');
    const discard = page.waitForEvent('dialog');
    await page.getByRole('button', { name: 'Close report.md tab', exact: true }).click();
    await (await discard).accept();
    await editor.waitFor({ state: 'hidden' });
    await fileLink.click();
    await page.getByRole('heading', { name: 'Changed from outside the editor', exact: true }).waitFor();

    const rename = page.getByRole('dialog', { name: 'Rename file' });
    const filename = rename.getByRole('textbox', { name: 'File name' });
    await treeFile.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Rename…', exact: true }).click();
    await filename.waitFor();
    await filename.press('Escape');
    await rename.waitFor({ state: 'hidden' });
    await treeFile.click();
    await treeFile.press('F2');
    await filename.waitFor();
    assert.deepEqual(await filename.evaluate((field: HTMLInputElement) => [field.selectionStart, field.selectionEnd]), [0, 6]);
    await filename.fill('large.md');
    await rename.getByRole('button', { name: 'Rename', exact: true }).click();
    await rename.getByRole('alert').filter({ hasText: '已有同名' }).waitFor();
    assert.equal(await readFile(reportPath, 'utf8'), '# Changed from outside the editor\n');
    const renamed = 'report-renamed.md';
    await filename.fill(renamed);
    await page.screenshot({ path: join(output, 'rename-file.png'), animations: 'disabled' });
    await filename.press('Enter');
    await rename.waitFor({ state: 'hidden' });
    await page.getByRole('treeitem', { name: renamed, exact: true }).first().waitFor();
    await treeFile.waitFor({ state: 'detached' });
    await page.getByRole('tab', { name: renamed, exact: true }).waitFor();
    await page.getByRole('heading', { name: 'Changed from outside the editor' }).waitFor();
    assert.equal(await readFile(join(root, renamed), 'utf8'), '# Changed from outside the editor\n');
    await assert.rejects(readFile(reportPath), { code: 'ENOENT' });
    result.fileEdits = { inline: true, previewToggleKeptDraft: true, navigationProtectedDraft: true, saved: true, conflictAndDraft: true,
      existingTargetPreserved: true, renamed, updatedTreeAndTab: true };

    await page.getByText('Open large report', { exact: true }).first().click();
    const documentHeading = page.getByRole('heading', { name: 'Large Markdown fixture', exact: true });
    await documentHeading.waitFor();
    assert.deepEqual(reads, [{ range: 'bytes=0-65535', status: 206, bytes: 65_536 }], 'first paint reads just the prefix');
    const visibleDocument = page.locator('.yard-file-editor:visible .cm-scroller');
    const initialBlocks = await visibleDocument.locator('.cm-line').count();
    assert.ok(initialBlocks > 0 && initialBlocks < 1000);
    result.scrollBefore = await visibleDocument.evaluate(node => ({
      top: node.scrollTop, height: node.clientHeight, total: node.scrollHeight,
    }));
    result.scrollAfter = await visibleDocument.evaluate(node => {
      node.scrollTop = node.scrollHeight;
      return { top: node.scrollTop, height: node.clientHeight, total: node.scrollHeight };
    });
    const full = Buffer.byteLength(large);
    try { await visibleDocument.locator('.cm-content[contenteditable=true]').waitFor({ timeout: 20_000 }); }
    catch (error) {
      result.failedPreview = await visibleDocument.innerText().then(value => value.slice(-600));
      result.reads = reads;
      throw error;
    }
    assert.deepEqual(reads[1], { range: undefined, status: 200, bytes: full });
    const continuedBlocks = await visibleDocument.locator('.cm-line').count();
    assert.ok(continuedBlocks < 1000);
    assert.equal(reads.length, 2, 'later scrolling reuses the document');
    await page.getByText('Jump to report line', { exact: true }).first().click();
    await visibleDocument.getByText(/Report row 161877/).waitFor();
    const rows = await visibleDocument.locator('.cm-line').count();
    assert.ok(rows < 1000);
    assert.equal(await visibleDocument.getByText('Large Markdown fixture', { exact: true }).count(), 0);
    result.largeReport = { reportLines, reads, initialBlocks, continuedBlocks, sourceRows: rows };
    await page.screenshot({ path: join(output, 'large-report-source.png'), animations: 'disabled' });

    await composer.press('Control+a');
    await composer.press('Backspace');
    await composer.pressSequentially('7. draft');
    await composer.press('Shift+Enter');
    await composer.pressSequentially('**next** ');
    await page.waitForTimeout(500);
    await page.reload({ waitUntil: 'commit' });
    await composer.locator('ol[start="7"] li:nth-child(2) strong').waitFor();
    await composer.press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-user-message-bubble] ol[start="7"] strong')].some(node => node.textContent === 'next'));
    assert.equal((fake.calls('turn/start').at(-1)?.params.input as { text?: string }[] | undefined)?.[0]?.text, '7. draft\n8. **next** ');
  }
  await page.keyboard.press('Control+,');
  const appearance = page.getByText('Appearance', { exact: true }).first();
  if (await appearance.isVisible().catch(() => false)) await appearance.click();
  else await page.goto(app.url + '/settings/appearance', { waitUntil: 'domcontentloaded' });
  await page.getByText('UI font size', { exact: true }).first().waitFor({ timeout: 8000 }).catch(() => {});
  result.appearance = await page.locator('body').innerText();
  if (!reference) {
    const fillFont = async (label: string, value: string) => {
      const input = page.getByLabel(label, { exact: true });
      await input.fill(value);
      await input.press('Enter');
      await input.waitFor();
    };
    await fillFont('Light theme UI font', 'Liberation Serif');
    await page.waitForFunction(() => getComputedStyle(document.body).fontFamily.includes('Liberation Serif'));
    await fillFont('Light theme Code font', 'Liberation Mono');
    await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--font-code-family').includes('Liberation Mono'));
    await page.getByLabel('Light theme Accent').fill('#9025cc');
    await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--app-color-text-accent').trim() === '#9025cc');
    await page.reload({ waitUntil: 'commit' });
    await page.waitForFunction(() => getComputedStyle(document.body).fontFamily.includes('Liberation Serif') &&
      getComputedStyle(document.documentElement).getPropertyValue('--app-color-text-accent').trim() === '#9025cc');
    await page.getByRole('button', { name: 'Reset light theme' }).click();
    await page.waitForFunction(() => !getComputedStyle(document.body).fontFamily.includes('Liberation Serif'));
  }
  await page.screenshot({ path: join(output, 'appearance.png'), animations: 'disabled' });
  assert.deepEqual(errors, []);
} finally {
  await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  await browser.close();
  await app.close();
  await fake.close();
  await rm(root, { recursive: true, force: true });
}
