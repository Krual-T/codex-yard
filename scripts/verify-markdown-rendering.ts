// Disposable protocol fixtures; run under /tmp/agents-workbench-heavy.lock.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Locator } from 'playwright-core';
import { createNativeWorkbench } from '../src/native/server.ts';
import { agentItem, createFakeCodex, fixtureThread, fixtureTurn } from '../test/fake-codex.ts';
import { fileDaemonFixture } from '../test/file-daemon-fixture.ts';
import { networkScopeKey } from '../src/workspace/document-network-model.ts';

const reference = process.argv.includes('--reference');
const probe = process.argv.includes('--probe');
const diagramOnly = process.argv.includes('--diagram-only');
const viewportWidth = Number(process.argv.find(value => value.startsWith('--width='))?.slice('--width='.length)
  ?? (process.argv.includes('--narrow') ? 390 : 1440));
const narrow = viewportWidth < 768;
const output = resolve(process.env.AGENTS_MARKDOWN_EVIDENCE ?? '.local/markdown-rendering/' + (reference ? 'reference' : 'source') + (narrow ? '-narrow' : ''));
await mkdir(output, { recursive: true });
const root = await mkdtemp('/tmp/yard-markdown-');
const otherRoot = await mkdtemp('/tmp/yard-network-project-');
await writeFile(join(otherRoot, 'start.md'), '# Another project');
const temporaryOutputs = await mkdtemp('/tmp/yard-image-outputs-');
const originalPath = join(temporaryOutputs, 'original.svg');
await writeFile(originalPath, '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="48"><rect width="96" height="48" fill="purple"/></svg>');
await mkdir(join(root, 'data'));
const diagram = 'flowchart LR\n  A[Start] --> B[Finish]';
const table = '| Name | Count |\n| :--- | ---: |\n| Alpha | 42 |';
const superscripts = 'HTML exponent: x<sup>2</sup>; caret exponent: y^3^; literal: `z^4^ <sup>5</sup>`.';
const markdownDocument = '---\ntitle: Metadata fixture\ntags: [one, two]\nauthor:\n  name: Ada\ndescription: "**Rich property**"\nsources:\n  - resource: ./linked.md\n    title: Linked source\n---\n'
  + '# Preview heading\n\n**Preview bold**\n\n' + superscripts + '\n\n' + table + '\n\n![Local picture](./picture.svg)\n\n```mermaid\n' + diagram + '\n```';
await writeFile(join(root, 'report.md'), markdownDocument);
await writeFile(join(root, 'linked.md'), '# Linked document\n\n[Back](./report.md)');
await writeFile(join(root, 'example.ts'), 'const answer = 42;\n');
await mkdir(join(root, 'notes'));
await mkdir(join(root, 'empty'));
await writeFile(join(root, 'notes', 'intro.md'), '---\ntags: [graph]\nsources:\n  - resource: ./target.markdown\n---\n# Entry note\n\n[[dest]] [Missing](./missing.md)');
await writeFile(join(root, 'notes', 'target.markdown'), '---\ntitle: Destination\naliases: [dest]\ntags: [graph]\n---\n# Destination heading\n\n[Back](./intro.md)');
await writeFile(join(root, 'notes', 'orphan.md'), '# Orphan note');
await writeFile(join(root, 'page.html'), '<!doctype html><meta charset="utf-8"><h1>HTML preview</h1><button onclick="this.textContent=\'Clicked\'">Click fixture</button>');
await writeFile(join(root, 'picture.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="24"><rect width="48" height="24" fill="green"/></svg>');
const answer = ['# Rendering fixture', 'A &amp; B<br>Next line.', superscripts, '- [x] Done\n- [ ] Pending', table,
  '```ts\nconst answer = 42;\n```', '```mermaid\n' + diagram + '\n```',
  '```html\n<h1>Inline HTML</h1><button onclick="this.textContent=\'Clicked\'">Click code</button>\n```', '\\(x^2\\)\n\n\\[\\frac{1}{2}\\]',
  '[Open Markdown](./report.md)\n\n[Open HTML](./page.html)',
  ...(!reference ? ['[Open TS source](./example.ts)\n\n[Markdown line](./report.md:3)\n\n[Markdown range](./report.md#L11-L13)'] : []),
  ...(!reference ? ['![Temporary preview](' + originalPath + ')',
    '[Open temporary original](' + originalPath + ')',
    '[Open file URL original](' + pathToFileURL(originalPath).href + ')',
    '[Open sandbox original](sandbox:' + originalPath + ')',
    '[![Linked preview](' + originalPath + ')](' + originalPath + ')'] : [])].join('\n\n');
const fake = await createFakeCodex(root);
fake.handlers.set('initialize', () => ({ userAgent: 'codex-tui/0.169.1 (Linux)' }));
fake.handlers.set('getAuthStatus', () => ({ authMethod: 'apikey', authToken: null, requiresOpenaiAuth: false }));
fake.handlers.set('account/gatewayOAuth/read', () => ({ providerId: 'fixture', providerAccountId: null, status: null, error: null }));
fake.handlers.set('thread/resume', params => ({ ...fake.defaultResult('thread/resume', params) as object,
  turnsBackwardsCursor: '0', itemsBackwardsCursor: '0' }));
const files = fileDaemonFixture();
for (const method of ['fs/getMetadata', 'fs/readFile', 'fs/readDirectory']) fake.handlers.set(method, params => files(method, params));
const id = '00000000-0000-4000-8000-000000000001';
const thread = fixtureThread(id, root, { name: 'Markdown rendering fixture',
  turns: [...(reference ? [] : [fixtureTurn('setext', [agentItem('setext', 'Setext heading\n==============')]),
    fixtureTurn('entities', [agentItem('entities', 'Standalone &amp; entity.')]),
    fixtureTurn('escape', [agentItem('escape', 'Escaped\\.')])]),
    fixtureTurn('saved', [{ ...agentItem('saved-answer', answer), phase: 'final_answer' }])] });
fake.threads.set(id, thread);
const otherId = '00000000-0000-4000-8000-000000000002';
fake.threads.set(otherId, fixtureThread(otherId, otherRoot, { name: 'Other project', turns: [fixtureTurn('other', [agentItem('other-answer', '# Another project chat')])] }));
const app = await createNativeWorkbench({ port: 0, dataDir: join(root, 'data'), workspace: root, socketPath: fake.socketPath,
  codexHome: join(root, 'codex'), sourceWorkspace: !reference,
  hostCatalog: { hosts: [], projects: [], assignments: {} }, httpFetch: async () => new Response('Offline fixture', { status: 503 }) });
const browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ??
  join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: viewportWidth, height: narrow ? 844 : 1000 },
  colorScheme: narrow ? 'dark' : 'light', reducedMotion: 'reduce' });
await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
page.setDefaultTimeout(10_000);
const errors: string[] = [], checks: string[] = [];
const consoleErrors: string[] = [];
const navigations: string[] = [];
const report: Record<string, unknown> = { reference, narrow, viewportWidth, errors, checks, consoleErrors };
const legacyMarkdownRequests: string[] = [];
const markdownResponses = new Map<string, number>();
if (!reference) {
  await page.route(url => url.origin === app.url &&
    /^\/web-renderer-v\d+\/assets\/(?:highlight-code-|mermaid[.-]|chatgpt-mermaid-preview-actions-|katex-|KaTeX_)/i.test(url.pathname), async route => {
    legacyMarkdownRequests.push(new URL(route.request().url()).pathname);
    await route.abort('blockedbyclient');
  });
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.origin === app.url && url.pathname.startsWith('/source-markdown/')) markdownResponses.set(url.pathname, response.status());
  });
  report.legacyMarkdownRequests = legacyMarkdownRequests;
}
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 1000)); });
page.on('framenavigated', frame => { if (frame !== page.mainFrame()) navigations.push(frame.url()); });
const transcript = page.getByRole('region', { name: 'Conversation', exact: true });
const route = app.url + '/?initialRoute=' + encodeURIComponent('/local/' + id);
async function openChat() {
  await page.goto(route, { waitUntil: 'commit' });
  if (reference && !narrow) {
    await page.locator('#app-shell-sidebar').getByRole('button', { name: 'Markdown rendering fixture', exact: true }).first().waitFor({ timeout: 40_000 });
    for (const button of await page.getByRole('button', { name: /^Close (?:page.html|report.md) tab$/ }).all()) {
      if (await button.isVisible()) await button.click();
    }
    await page.locator('#app-shell-sidebar').getByRole('button', { name: 'Markdown rendering fixture', exact: true }).first().click();
  }
  await transcript.getByRole('heading', { name: 'Rendering fixture' }).waitFor({ timeout: 40_000 });
}

async function captureFlowchart() {
  const diagram = transcript.getByRole('img', { name: 'Mermaid diagram', exact: true });
  const graph = reference ? diagram : diagram.locator('svg');
  await graph.waitFor();
  if (diagramOnly) await writeFile(join(output, 'diagram.svg'), await graph.evaluate(element => element.outerHTML));
  report.flowchart = await graph.evaluate(element => {
    const { width, height } = element.getBoundingClientRect();
    const nodes = [...element.querySelectorAll('g.node')].map(node => {
      const rect = node.querySelector('rect')!;
      const text = node.querySelector('text')!;
      const shape = getComputedStyle(rect);
      const label = getComputedStyle(text);
      return { transform: node.getAttribute('transform'), fill: shape.fill, stroke: shape.stroke,
        radius: rect.getAttribute('rx') ?? shape.rx, height: rect.getAttribute('height'),
        font: label.fontFamily, size: label.fontSize, weight: label.fontWeight, text: label.fill };
    });
    const path = element.querySelector('path.flowchart-link[data-edge]')!;
    const arrow = element.querySelector('marker[id$="-pointEnd"] path')!;
    return { width, height, viewBox: element.getAttribute('viewBox'), nodes,
      path: path.getAttribute('d'), line: getComputedStyle(path).stroke,
      arrow: arrow.getAttribute('d'), arrowFill: getComputedStyle(arrow).fill };
  });
  await graph.screenshot({ path: join(output, 'diagram.png'), animations: 'disabled' });
  const match = process.env.AGENTS_FLOWCHART_REFERENCE;
  if (!reference && match) {
    const expected = JSON.parse(await readFile(match, 'utf8'));
    assert.equal(expected.reference && expected.ok && expected.viewportWidth === viewportWidth, true);
    assert.deepEqual(report.flowchart, expected.flowchart);
    checks.push('Flowchart geometry and styles match the App reference');
  }
  return graph;
}

async function captureDiagramSurface(graph: Locator) {
  const block = graph.locator('xpath=ancestor::*[@data-wide-markdown-block-kind="mermaid" or @data-mermaid-block][1]');
  await block.scrollIntoViewIfNeeded();
  await page.mouse.move(viewportWidth / 2, 6);
  report.diagramSurface = await block.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const box = (child: Element) => {
      const rect = child.getBoundingClientRect();
      const style = getComputedStyle(child);
      return { x: rect.x - bounds.x, y: rect.y - bounds.y, width: rect.width, height: rect.height,
        background: style.backgroundColor, border: style.borderTopWidth, radius: style.borderRadius, color: style.color,
        opacity: style.opacity };
    };
    const svg = element.querySelector('svg.flowchart')!;
    const actions = element.querySelector('[data-block-actions], [data-mermaid-actions], [data-code-block-controls]');
    let parent: Element | null = element;
    while (parent && getComputedStyle(parent).backgroundColor === 'rgba(0, 0, 0, 0)') parent = parent.parentElement;
    return { block: box(element), graph: box(svg), actions: actions && box(actions),
      backgrounds: { surface: parent && getComputedStyle(parent).backgroundColor, page: getComputedStyle(document.body).backgroundColor },
      buttons: [...element.querySelectorAll('button')].filter(button => button.getClientRects().length > 0).map(button => ({
        label: button.getAttribute('aria-label') ?? button.textContent, ...box(button),
      })) };
  });
  await block.screenshot({ path: join(output, 'mermaid-default.png'), animations: 'disabled' });
  await block.hover();
  await block.screenshot({ path: join(output, 'mermaid-hover.png'), animations: 'disabled' });
  const options = block.getByRole('button', { name: 'Diagram options', exact: true });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await options.click();
  const menu = page.getByRole('menu', { name: 'Diagram options', exact: true });
  await menu.waitFor();
  report.diagramMenu = await menu.ariaSnapshot();
  await menu.screenshot({ path: join(output, 'mermaid-options.png') });
  await menu.getByRole('menuitem', { name: 'Copy as code', exact: true }).click();
  await page.waitForFunction(async code => (await navigator.clipboard.readText()) === code, diagram);
  report.diagramClipboard = await page.evaluate(() => navigator.clipboard.readText());
  if (!reference) {
    await options.click();
    const download = page.waitForEvent('download');
    await menu.getByRole('menuitem', { name: 'Download image', exact: true }).click();
    const file = await download;
    assert.equal(file.suggestedFilename(), 'mermaid-diagram.png');
    await file.saveAs(join(output, 'mermaid-diagram.png'));
    const png = await readFile(join(output, 'mermaid-diagram.png'));
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    report.diagramDownload = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
    checks.push('Diagram options copy the Mermaid code and download a PNG');
  }
  await block.getByRole('button', { name: 'Expand diagram', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Image preview', exact: true });
  await dialog.waitFor();
  const preview = dialog.locator('img, svg.flowchart').first();
  await preview.evaluate(element => element instanceof HTMLImageElement ? element.decode() : undefined);
  report.diagramDialog = await dialog.ariaSnapshot();
  await page.screenshot({ path: join(output, 'mermaid-expanded.png'), animations: 'disabled' });
  if (!reference) {
    const width = await preview.evaluate(element => element.getBoundingClientRect().width);
    await dialog.getByRole('button', { name: 'Zoom in image', exact: true }).click();
    assert.ok(await preview.evaluate(element => element.getBoundingClientRect().width) > width);
  }
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  checks.push('Expand diagram opens the image preview and Escape closes it');
}

async function run() {
  await openChat();
  if (diagramOnly) {
    await captureDiagramSurface(await captureFlowchart());
    assert.deepEqual(errors, []);
    if (!reference) {
      assert.deepEqual(consoleErrors, []);
      assert.deepEqual(legacyMarkdownRequests, []);
    }
    checks.push('The conversation flowchart renders with its node and edge styles');
    return;
  }
  if (!reference && !probe) {
    const inline = transcript.getByRole('img', { name: 'Temporary preview', exact: true });
    await inline.scrollIntoViewIfNeeded();
    await inline.evaluate(image => (image as HTMLImageElement).decode());
    assert.equal(await inline.evaluate(image => (image as HTMLImageElement).naturalWidth), 96);
    await transcript.getByRole('button', { name: 'Temporary preview', exact: true }).click();
    const imagePreview = page.getByRole('dialog', { name: 'Image preview', exact: true });
    const enlarged = imagePreview.getByRole('img', { name: 'Temporary preview', exact: true });
    await enlarged.evaluate(image => (image as HTMLImageElement).decode());
    const initialWidth = await enlarged.evaluate(image => image.getBoundingClientRect().width);
    await imagePreview.getByRole('button', { name: 'Zoom in image', exact: true }).click();
    assert.ok(await enlarged.evaluate(image => image.getBoundingClientRect().width) > initialWidth);
    await imagePreview.getByRole('button', { name: 'Close image preview', exact: true }).click();
    await imagePreview.waitFor({ state: 'detached' });
    for (const label of ['Open temporary original', 'Open file URL original', 'Open sandbox original', 'Linked preview']) {
      await transcript.getByRole('button', { name: label, exact: true }).click();
      const original = page.getByRole('img', { name: 'original.svg', exact: true });
      await original.evaluate(image => (image as HTMLImageElement).decode());
      assert.equal(await original.evaluate(image => (image as HTMLImageElement).naturalWidth), 96);
      await page.getByRole('button', { name: 'Close original.svg tab', exact: true }).click();
    }
    assert.equal(await transcript.locator('[role="button"] button').count(), 0);
    checks.push('Temporary images render inline, open a zoomable preview and explicit absolute, file URL and sandbox links open their original outside the project');
    await page.screenshot({ path: join(output, 'temporary-image.png') });
    await openChat();
  }
  await transcript.locator('table').first().evaluate(element => element.scrollIntoView({ block: 'center' }));
  report.static = await transcript.evaluate(element => ({ text: element.textContent,
    checkboxes: [...element.querySelectorAll('input[type="checkbox"]')].map(input => (input as HTMLInputElement).checked),
    table: [...element.querySelectorAll('th,td')].map(cell => {
      const style = getComputedStyle(cell);
      return { text: cell.textContent, font: style.fontSize, padding: style.padding, border: style.border, align: style.textAlign };
    }), svg: element.querySelectorAll('[data-code-block] svg').length,
  }));
  await page.screenshot({ path: join(output, 'table.png') });
  if (reference) await transcript.locator('[data-markdown-copy-text*="flowchart"]').first().evaluate(element => element.scrollIntoView({ block: 'center' }));
  await transcript.getByText('Start', { exact: true }).first().waitFor({ timeout: probe ? 1500 : 15_000 }).catch(error => { if (!probe) throw error; });
  await writeFile(join(output, 'static.html'), await transcript.innerHTML());
  if (!probe) {
    assert.match(await transcript.innerText(), /A & B/);
    assert.equal(await transcript.locator(reference ? '[role="checkbox"][aria-checked="true"]' : 'input:checked').count(), 1);
    if (!reference) assert.ok(await transcript.locator('input[type="checkbox"]').first().evaluate(element => {
      const bounds = element.getBoundingClientRect(); return bounds.width >= 12 && bounds.height >= 12;
    }));
    assert.ok(await transcript.locator('.katex').count() >= 2);
    if (!reference) assert.ok(await page.evaluate(async () => (await document.fonts.load('16px YardKaTeX_Main')).length > 0));
    await transcript.locator(reference ? '[data-code-block-source]' : '[data-code-block-source] .hljs-keyword').first().waitFor();
    const graph = await captureFlowchart();
    checks.push('Entities, line breaks, task lists, code, Mermaid and inline/block math render');
    const code = transcript.locator('[data-code-block-source]').filter({ hasText: 'const answer = 42;' });
    const formula = transcript.locator('[data-math-source="x^2"] .katex').first();
    report.richContent = await Promise.all([code, formula, graph].map(locator => locator.evaluate(element => {
      const style = getComputedStyle(element), { width, height } = element.getBoundingClientRect();
      const accent = element.querySelector('.hljs-keyword, g.node rect');
      return { width, height, font: style.fontFamily, size: style.fontSize, color: style.color,
        ...(accent ? { accent: getComputedStyle(accent).color, fill: getComputedStyle(accent).fill } : {}) };
    })));
    for (const [name, locator] of [['code', code], ['formula', formula]] as const) {
      await locator.screenshot({ path: join(output, name + '.png'), animations: 'disabled' });
    }
    if (!reference) {
      await transcript.getByText('Open TS source', { exact: true }).click();
      const source = page.getByRole('region', { name: 'File source editor', exact: true });
      const keyword = source.locator('.cm-line span').filter({ hasText: /^const$/ }).first();
      await keyword.waitFor();
      assert.notEqual(await keyword.evaluate(node => getComputedStyle(node).color), await source.evaluate(node => getComputedStyle(node).color));
      await page.getByRole('button', { name: 'Close example.ts tab', exact: true }).click();
      checks.push('Code blocks and the editable text file preview use standalone syntax highlighters');
      assert.deepEqual(await transcript.locator('sup').allTextContents(), ['2', '3']);
      assert.ok(await transcript.locator('sup').first().evaluate(element => {
        const style = getComputedStyle(element), parent = getComputedStyle(element.parentElement!);
        return parseFloat(style.fontSize) < parseFloat(parent.fontSize) &&
          (style.verticalAlign === 'super' || parseFloat(style.top) < 0);
      }));
      assert.equal(await transcript.locator('code').filter({ hasText: 'z^4^ <sup>5</sup>' }).count(), 1);
      checks.push('HTML and caret superscripts render above the baseline while inline code stays literal');
      await transcript.getByRole('heading', { name: 'Setext heading', exact: true }).waitFor();
      await transcript.getByText('Standalone & entity.', { exact: true }).waitFor();
      await transcript.getByText('Escaped.', { exact: true }).waitFor();
      checks.push('Each message parses Markdown even without the usual heading, fence or table markers');
      const rectangle = transcript.getByRole('img', { name: 'Mermaid diagram', exact: true }).locator('g.node rect').first();
      const before = await rectangle.evaluate(element => getComputedStyle(element).fill);
      const theme = await page.evaluate(() => document.documentElement.dataset.theme);
      await page.evaluate(() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; });
      await page.waitForFunction(before => {
        const rectangle = document.querySelector('.yard-source-mermaid g.node rect');
        return rectangle && getComputedStyle(rectangle).fill !== before;
      }, before);
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await page.waitForFunction(before => {
        const rectangle = document.querySelector('.yard-source-mermaid g.node rect');
        return rectangle && getComputedStyle(rectangle).fill === before;
      }, before);
      const htmlBlock = transcript.locator('[data-code-block]').filter({ hasText: 'Inline HTML' });
      await htmlBlock.getByRole('button', { name: '预览', exact: true }).click();
      const preview = htmlBlock.frameLocator('iframe');
      await preview.getByRole('button', { name: 'Click code', exact: true }).click();
      await preview.getByRole('button', { name: 'Clicked', exact: true }).waitFor();
      await htmlBlock.getByRole('button', { name: '源码', exact: true }).click();
      await htmlBlock.getByRole('button', { name: '预览', exact: true }).click();
      await preview.getByRole('button', { name: 'Clicked', exact: true }).waitFor();
      checks.push('Mermaid follows theme changes; HTML code previews retain their state when toggled');
    }
  }
  await transcript.getByText('Open HTML', { exact: true }).click();
  const html = page.frameLocator('iframe[title="page.html"]');
  await html.getByRole('heading', { name: 'HTML preview' }).waitFor();
  await page.locator('iframe[title="page.html"]').evaluate(async element => {
    for (let parent: Element | null = element; parent; parent = parent.parentElement) {
      await Promise.all(parent.getAnimations().map(animation => animation.finished.catch(() => {})));
    }
  });
  const htmlButton = html.getByRole('button', { name: 'Click fixture' });
  await htmlButton.hover();
  await htmlButton.click();
  await html.getByRole('button', { name: 'Clicked' }).waitFor();
  report.html = true;
  checks.push('HTML file renders and executes inside its sandbox');
  if (!probe || reference) {
    const modes = reference ? page.getByRole('group', { name: 'HTML 显示方式' }) : page.getByRole('region', { name: 'File preview', exact: true }).locator('.yard-file-toolbar');
    await modes.getByRole('button', { name: reference ? '源码' : 'View source', exact: true }).click();
    await modes.getByRole('button', { name: reference ? '预览' : 'View preview', exact: true }).click();
    await html.getByRole('button', { name: 'Clicked' }).waitFor();
    assert.equal(await html.locator('body').evaluate(() => { try { return !!parent.document; } catch { return false; } }), false);
    checks.push('HTML preview survives source/preview switches');
  }
  await openChat();
  await transcript.getByText('Open Markdown', { exact: true }).click();
  await page.getByText('Preview heading', { exact: true }).waitFor({ timeout: probe ? 1500 : 15_000 }).catch(error => { if (!probe) throw error; });
  report.markdown = await page.getByText('Preview heading', { exact: true }).count();
  await page.screenshot({ path: join(output, 'markdown.png') });
  if (!probe) {
    const image = page.getByRole('img', { name: 'Local picture', exact: true });
    await image.evaluate(image => (image as HTMLImageElement).decode());
    assert.equal(await image.evaluate(image => (image as HTMLImageElement).naturalWidth), 48);
    if (!reference) await page.getByRole('region', { name: 'File preview', exact: true }).getByRole('img', { name: 'Mermaid diagram', exact: true }).locator('svg').waitFor();
    if (!reference) {
      const preview = page.getByRole('region', { name: 'File preview', exact: true });
      const metadata = preview.getByRole('region', { name: 'Metadata', exact: true });
      assert.equal(await metadata.isVisible(), false);
      await preview.locator('summary').filter({ hasText: '元数据' }).click();
      await metadata.getByText('Metadata fixture', { exact: true }).waitFor();
      assert.deepEqual(await metadata.locator('ul').first().locator('li').allTextContents(), ['one', 'two']);
      await metadata.locator('dl dl').getByText('Ada', { exact: true }).waitFor();
      await metadata.locator('strong').getByText('Rich property', { exact: true }).waitFor();
      await metadata.getByRole('button', { name: './linked.md', exact: true }).click();
      await page.getByRole('heading', { name: 'Linked document', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Close linked.md tab', exact: true }).click();
      assert.deepEqual(await preview.locator('sup').allTextContents(), ['2', '3']);
      assert.deepEqual(await preview.locator('h2').allTextContents(), []);
      assert.equal(await preview.locator('hr').count(), 0);
      await preview.locator('summary').filter({ hasText: '元数据' }).click();
      assert.equal(await metadata.isVisible(), false);
      checks.push('Frontmatter starts collapsed; lists, nested fields, Markdown and source links render when expanded');
    }
    checks.push('Markdown files render headings, tables and relative SVG images' + (reference ? '' : ' plus Mermaid diagrams'));
  }
  await page.screenshot({ path: join(output, 'markdown-ready.png') });
  if (!reference && !probe) {
    for (const [label, line, endLine] of [['Markdown line', 3, 3], ['Markdown range', 11, 13]] as const) {
      if (narrow) await page.getByRole('button', { name: 'Close report.md tab', exact: true }).click();
      await transcript.getByRole('button', { name: label, exact: true }).click();
      const preview = page.getByRole('region', { name: 'File preview', exact: true });
      const modes = preview.locator('.yard-file-toolbar');
      const content = preview.locator('.cm-content[contenteditable=true]:visible');
      await content.waitFor();
      const selectedText = markdownDocument.split('\n').slice(line - 1, endLine).join('\n');
      await content.focus(); await content.press('Control+c');
      await page.waitForFunction(expected => navigator.clipboard.readText().then(value => value === expected), selectedText);
      assert.equal(await modes.getByRole('button', { name: 'View preview', exact: true }).isVisible(), true);
      await modes.getByRole('button', { name: reference ? '预览' : 'View preview', exact: true }).click();
      await preview.getByRole('heading', { name: 'Preview heading', exact: true }).waitFor();
      const bold = preview.getByText('Preview bold', { exact: true });
      await bold.waitFor();
      assert.equal(await bold.evaluate(node => getComputedStyle(node).fontWeight), '600');
      await modes.getByRole('button', { name: reference ? '源码' : 'View source', exact: true }).click();
      await content.focus(); await content.press('Control+c');
      await page.waitForFunction(expected => navigator.clipboard.readText().then(value => value === expected), selectedText);
      await modes.getByRole('button', { name: reference ? '预览' : 'View preview', exact: true }).click();
      await preview.getByRole('heading', { name: 'Preview heading', exact: true }).waitFor();
    }
    checks.push('Markdown line and range links initially reveal source, render after selecting preview, and retain the selected range when returning to source');
    const exitFullScreen = page.getByRole('button', { name: 'Exit full screen', exact: true });
    if (!narrow && await exitFullScreen.isVisible()) await exitFullScreen.click();
    await page.getByRole('button', { name: 'New tab', exact: true }).last().click();
    await page.locator('.yard-new-tab-card').filter({ hasText: /^Files$/ }).click();
    const fileBrowser = page.locator('.yard-file-browser:visible');
    await page.getByRole('treeitem', { name: 'report.md', exact: true }).waitFor();
    if (viewportWidth === 1280) {
      const workspaceSplitter = page.getByRole('separator', { name: 'Resize workspace panes', exact: true });
      await workspaceSplitter.focus(); await workspaceSplitter.press('Home');
      for (let step = 0; step < 8; step++) await workspaceSplitter.press('ArrowLeft');
    }
    if (!narrow) {
      assert.equal(await fileBrowser.getAttribute('data-narrow'), 'false');
      assert.equal(await fileBrowser.locator('.yard-file-browser-document').isVisible(), true);
      const box = await fileBrowser.boundingBox();
      report.fileBrowserWidth = box?.width;
      if (viewportWidth === 1280) assert.ok(box && box.width < 520, 'Regression viewport exercises a desktop file pane below the old 520px cutoff');
      checks.push('A desktop file pane keeps the document area visible before opening a file, including below 520px');
    }
    await page.getByRole('treeitem', { name: 'report.md', exact: true }).click();
    await page.getByRole('heading', { name: 'Preview heading', exact: true }).waitFor();
    await page.getByRole('region', { name: 'File preview', exact: true }).getByRole('img', { name: 'Mermaid diagram', exact: true }).locator('svg').waitFor();
    const modes = page.getByRole('region', { name: 'File preview', exact: true }).locator('.yard-file-toolbar');
    await modes.getByRole('button', { name: reference ? '源码' : 'View source', exact: true }).click();
    const content = page.locator('.yard-file-editor:visible .cm-content[contenteditable=true]');
    await content.waitFor();
    await content.press('Control+a'); await content.press('Control+c');
    await page.waitForFunction(expected => navigator.clipboard.readText().then(value => value === expected), markdownDocument);
    await modes.getByRole('button', { name: reference ? '预览' : 'View preview', exact: true }).click();
    await page.getByRole('heading', { name: 'Preview heading', exact: true }).waitFor();
    checks.push('Files opened through the right-side file browser share rich Markdown and source modes');
    const fileTree = page.getByRole('complementary', { name: 'Workspace files', exact: true });
    assert.equal(await page.getByRole('tab', { name: 'report.md', exact: true }).last().isVisible(), true);
    const breadcrumb = page.getByRole('navigation', { name: 'File path', exact: true });
    assert.equal(await breadcrumb.getByRole('button', { name: 'report.md', exact: true }).getAttribute('title'), join(root, 'report.md'));
    await breadcrumb.getByRole('button', { name: root.split('/').at(-1)!, exact: true }).click();
    const folderPicker = page.getByRole('dialog', { name: 'Browse folder', exact: true });
    await folderPicker.getByRole('treeitem', { name: 'linked.md', exact: true }).click();
    await page.getByRole('heading', { name: 'Linked document', exact: true }).waitFor();
    await folderPicker.waitFor({ state: 'hidden' });
    if (narrow) await page.getByRole('button', { name: 'Toggle file tree', exact: true }).click();
    await fileTree.getByRole('treeitem', { name: 'report.md', exact: true }).click();
    await page.getByRole('heading', { name: 'Preview heading', exact: true }).waitFor();
    checks.push('Opened files rename the tab; the path breadcrumb opens a folder tree and selects a sibling document');
    if (narrow) {
      const treePane = fileBrowser.locator('.yard-file-tree-pane');
      assert.equal(await treePane.isVisible(), false);
      await page.setViewportSize({ width: 1280, height: 1000 });
      await treePane.waitFor();
      assert.equal(await fileBrowser.getAttribute('data-narrow'), 'false');
      await page.setViewportSize({ width: viewportWidth, height: 844 });
      await treePane.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: 'Toggle file tree', exact: true }).click();
      checks.push('Expanding a mobile viewport restores the desktop tree after automatic collapse; shrinking restores the mobile document view');
    }
    const fileRow = fileTree.getByRole('treeitem', { name: 'report.md', exact: true });
    report.fileTree = await fileRow.evaluate(element => {
      const style = getComputedStyle(element), box = element.getBoundingClientRect();
      return { font: style.fontFamily, size: style.fontSize, weight: style.fontWeight, height: box.height,
        gap: style.getPropertyValue('--trees-item-row-gap').trim(), shadow: element.getRootNode() instanceof ShadowRoot };
    });
    assert.deepEqual({ ...(report.fileTree as object), font: undefined }, { font: undefined, size: '13px', weight: '400', height: 28, gap: '5px', shadow: true });
    const toggle = page.getByRole('button', { name: 'Toggle file tree', exact: true });
    // Captured from the pinned App in light and dark appearance; dark blue is lighter.
    const selectedColor = await toggle.evaluate(element => {
      // Chromium can serialize an equivalent mixed color as color(srgb ...).
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d')!; context.fillStyle = getComputedStyle(element).color;
      context.fillRect(0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
    });
    assert.deepEqual(selectedColor, narrow ? [131, 195, 255] : [51, 156, 255]);
    const directoryIcon = fileTree.getByRole('treeitem', { name: 'notes', exact: true }).locator('[data-item-section="icon"] svg');
    assert.deepEqual(await directoryIcon.evaluate(icon => ({ width: icon.getAttribute('width'), height: icon.getAttribute('height'),
      symbol: icon.querySelector('use')?.getAttribute('href') })), { width: '12', height: '12', symbol: '#chevron-down-md-light-12' });
    checks.push('The active file-tree button uses the App blue, and directory rows use the pinned 12px chevron');
    assert.equal(await page.getByRole('group', { name: '文件显示方式', exact: true }).count(), 0);
    if (!narrow) {
      const document = await page.getByRole('region', { name: 'File preview', exact: true }).boundingBox();
      const tree = await fileTree.boundingBox();
      assert.ok(document && tree && document.x + document.width <= tree.x + 1);
      const handle = page.getByRole('separator', { name: 'Resize file tree', exact: true });
      await handle.focus(); await handle.press('ArrowRight');
      const resized = await fileTree.boundingBox();
      assert.ok(resized && resized.width <= tree.width - 9);
    }
    await page.getByRole('treeitem', { name: 'notes', exact: true }).click();
    await fileTree.getByRole('treeitem', { name: 'intro.md', exact: true }).waitFor();
    await fileTree.getByRole('treeitem', { name: 'intro.md', exact: true }).click();
    await page.getByRole('heading', { name: 'Entry note', exact: true }).waitFor();
    assert.equal(await breadcrumb.getByRole('button', { name: 'notes', exact: true }).count(), 1);
    assert.equal(await page.getByRole('tab', { name: 'intro.md', exact: true }).count(), 1);
    if (narrow) await page.getByRole('button', { name: 'Toggle file tree', exact: true }).click();
    assert.equal(await fileTree.getByRole('treeitem', { name: 'notes', exact: true }).getAttribute('aria-expanded'), 'true');
    await fileTree.getByRole('treeitem', { name: 'report.md', exact: true }).click();
    await page.getByRole('heading', { name: 'Preview heading', exact: true }).waitFor();
    if (narrow) await page.getByRole('button', { name: 'Toggle file tree', exact: true }).click();
    assert.equal(await fileTree.getByRole('treeitem', { name: 'notes', exact: true }).getAttribute('aria-expanded'), 'true');
    await page.screenshot({ path: join(output, 'file-tree.png') });
    checks.push('Pinned shadow-DOM tree keeps the right pane, lazy folder expansion, keyboard resizing and native 13px/400/28px/5px metrics');
    await page.getByRole('button', { name: '文档网络', exact: true }).click();
    const network = page.getByRole('region', { name: '文档网络', exact: true });
    const picker = network.getByRole('form', { name: '选择文档范围', exact: true });
    const statistics = network.locator('.yard-source-network-stats dd');
    if (!narrow) await page.getByRole('button', { name: 'Enter full screen', exact: true }).last().click();
    await picker.getByRole('heading', { name: '选择文档范围', exact: true }).waitFor();
    assert.equal(await picker.getByRole('checkbox', { name: /记住这个项目的选择/ }).isChecked(), true);
    await page.screenshot({ path: join(output, 'document-network-scope.png') });
    await picker.getByRole('button', { name: '打开文档网络', exact: true }).click();
    await network.getByRole('group', { name: '文档关系图', exact: true }).waitFor();
    await network.getByText('已记住', { exact: true }).waitFor();
    assert.equal(await network.getByRole('button', { name: '更改文档范围', exact: true }).innerText(), 'notes/');
    assert.deepEqual((await statistics.allTextContents()).slice(0, 5), ['3', '2', '1', '1', '1']);
    const graph = network.getByRole('group', { name: '文档关系图', exact: true });
    async function showSettings() {
      const button = network.getByRole('button', { name: '图谱设置', exact: true });
      if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
    }
    async function reopenNetwork(threadId = id) {
      await page.goto(app.url + '/?initialRoute=' + encodeURIComponent('/local/' + threadId), { waitUntil: 'commit' });
      await page.getByRole('heading', { name: threadId === id ? 'Rendering fixture' : 'Another project chat', exact: true }).waitFor();
      const openPanel = page.getByRole('button', { name: 'Open right sidebar', exact: true });
      if (await openPanel.count()) await openPanel.click();
      await page.getByRole('button', { name: 'New tab', exact: true }).last().click();
      await page.locator('.yard-new-tab-card').filter({ hasText: /^Files$/ }).click();
      await page.getByRole('button', { name: '文档网络', exact: true }).click();
    }
    const graphCanvas = graph.locator('canvas');
    await graph.locator('canvas[data-layout="ready"][data-nodes="3"]').waitFor();
    await network.getByRole('button', { name: '放大关系图', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="缩放比例"]')?.textContent === '125%');
    await network.getByRole('button', { name: '重置关系图', exact: true }).click();
    await graph.hover();
    await page.mouse.wheel(0, -100);
    await page.waitForFunction(() => Number.parseInt(document.querySelector('[aria-label="缩放比例"]')?.textContent ?? '0') > 100);
    await network.getByRole('button', { name: '重置关系图', exact: true }).click();
    if (await network.getByRole('button', { name: '图谱设置', exact: true }).getAttribute('aria-expanded') === 'true') {
      await network.getByRole('button', { name: '关闭图谱设置', exact: true }).click();
    }
    await showSettings();
    await network.locator('.yard-source-network-documents').getByRole('button', { name: /^Entry note/ }).click();
    await network.getByRole('button', { name: '当前页关联', exact: true }).click();
    await graph.locator('canvas[data-nodes="2"]').waitFor();
    await network.getByLabel('局部关系深度', { exact: true }).focus();
    await network.getByLabel('局部关系深度', { exact: true }).press('End');
    assert.equal(await network.getByLabel('局部关系深度', { exact: true }).inputValue(), '4');
    await network.getByRole('button', { name: '全局', exact: true }).click();
    await showSettings();
    await network.getByLabel('搜索文档网络', { exact: true }).fill('Orphan');
    await graph.locator('canvas[data-nodes="1"]').waitFor();
    await network.getByLabel('搜索文档网络', { exact: true }).fill('');
    await network.getByLabel('筛选文档', { exact: true }).selectOption('orphans');
    await graph.locator('canvas[data-nodes="1"]').waitFor();
    await network.getByLabel('筛选文档', { exact: true }).selectOption('all');
    await network.locator('.yard-network-settings-section > summary').filter({ hasText: /^分组$/ }).click();
    await network.getByLabel('文档分组方式', { exact: true }).selectOption('tag');
    assert.equal(await network.locator('.yard-network-group-legend li').count(), 2);
    await network.getByLabel('文档分组方式', { exact: true }).selectOption('none');
    await network.locator('.yard-network-settings-section > summary').filter({ hasText: /^显示$/ }).click();
    await network.getByLabel('显示链接箭头', { exact: true }).check();
    assert.equal(await network.getByLabel('显示链接箭头', { exact: true }).isChecked(), true);
    await network.getByLabel('显示文档名称', { exact: true }).uncheck();
    await graph.locator('canvas[data-labels="0"]').waitFor();
    await network.getByLabel('显示文档名称', { exact: true }).check();
    await network.locator('.yard-network-settings-section > summary').filter({ hasText: /^显示$/ }).click();
    await network.locator('.yard-network-settings-section > summary').filter({ hasText: /^分组$/ }).click();
    await network.locator('.yard-network-settings-section > summary').filter({ hasText: /^概况$/ }).click();
    await network.locator('.yard-source-network-documents').getByRole('button', { name: /^Destination/ }).click();
    const selection = network.getByRole('region', { name: '选中文档', exact: true });
    await selection.getByRole('heading', { name: '入链 1', exact: true }).waitFor();
    await selection.getByRole('heading', { name: '出链 1', exact: true }).waitFor();
    await page.screenshot({ path: join(output, 'document-network.png') });
    await network.getByRole('button', { name: '文档洞察', exact: true }).click();
    const insights = network.getByLabel('文档洞察', { exact: true });
    for (const name of ['内容分布', '主要入口', '待整理', '最近修改']) await insights.getByRole('region', { name, exact: true }).waitFor();
    await insights.getByText('目标缺失或不明确 1', { exact: true }).waitFor();
    assert.ok(await insights.getByRole('region', { name: '最近修改', exact: true }).locator('li').count() > 0);
    await page.screenshot({ path: join(output, 'document-insights.png') });
    await network.getByRole('button', { name: '关系图', exact: true }).click();
    const directoryReads = () => fake.messages.filter(message => message.method === 'fs/readDirectory').length;
    const beforeOpen = directoryReads();
    await selection.getByRole('button', { name: '打开文档', exact: true }).click();
    await page.getByRole('heading', { name: 'Destination heading', exact: true }).waitFor();
    if (narrow) await page.getByRole('button', { name: 'Toggle file tree', exact: true }).click();
    await page.getByRole('button', { name: '文档网络', exact: true }).click();
    await selection.getByRole('heading', { name: '入链 1', exact: true }).waitFor();
    assert.equal(directoryReads(), beforeOpen);
    await writeFile(join(root, 'notes', 'orphan.md'), '# Orphan note\n\n[Entry](./intro.md) #new-tag');
    await network.getByRole('button', { name: '刷新文档网络', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.yard-source-network-stats')?.textContent?.includes('文档间链接3'));
    assert.deepEqual((await statistics.allTextContents()).slice(0, 5), ['3', '3', '2', '0', '1']);
    await network.getByRole('button', { name: '更改文档范围', exact: true }).click();
    await picker.getByRole('navigation', { name: '文档范围路径', exact: true }).getByRole('button').first().click();
    await picker.getByRole('checkbox', { name: /记住这个项目的选择/ }).uncheck();
    await picker.getByRole('button', { name: '打开文档网络', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.yard-source-network-stats')?.textContent?.startsWith('文档5'));
    assert.deepEqual((await statistics.allTextContents()).slice(0, 5), ['5', '5', '4', '0', '1']);
    await network.getByText('仅此次', { exact: true }).waitFor();
    await reopenNetwork();
    await network.getByText('已记住', { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('.yard-source-network-stats')?.textContent?.startsWith('文档3'));
    assert.equal(await network.getByRole('button', { name: '更改文档范围', exact: true }).innerText(), 'notes/');
    await reopenNetwork(otherId);
    await picker.getByRole('heading', { name: '选择文档范围', exact: true }).waitFor();
    await picker.getByRole('button', { name: '打开文档网络', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.yard-source-network-stats')?.textContent?.startsWith('文档1'));
    await reopenNetwork();
    await page.waitForFunction(() => document.querySelector('.yard-source-network-stats')?.textContent?.startsWith('文档3'));
    const { readFile } = await import('node:fs/promises');
    const persisted = JSON.parse(await readFile(join(root, 'data', 'native-state.json'), 'utf8'));
    assert.equal(persisted.settings[networkScopeKey('local', root)], 'notes');
    assert.equal(persisted.settings[networkScopeKey('local', otherRoot)], '');
    checks.push('Directory choice is persisted per project through Yard settings; cold page restores it and a temporary override preserves the saved choice');
    checks.push('Worker and Canvas graph supports wheel zoom, local depth, groups, labels, arrows, search, backlinks and original documents; insights show actionable lists and file modification times');
    await network.getByRole('button', { name: '更改文档范围', exact: true }).click();
    await picker.getByRole('button', { name: '清除已保存的范围', exact: true }).click();
    assert.equal(await picker.getByText('已保存：notes/', { exact: true }).count(), 0);
    await picker.getByRole('navigation', { name: '文档范围路径', exact: true }).getByRole('button').first().click();
    await picker.getByRole('list', { name: '选择文档文件夹', exact: true }).getByRole('button', { name: 'empty', exact: true }).click();
    await picker.getByRole('checkbox', { name: /记住这个项目的选择/ }).uncheck();
    await picker.getByRole('button', { name: '打开文档网络', exact: true }).click();
    await network.getByText('此范围没有可读取的 Markdown 文档。', { exact: true }).waitFor();
    checks.push('Folders with no Markdown have a normal empty state');
  }
  // Reload clears file panels; deltas must update a table before item/turn completion.
  await openChat();
  const turn = fixtureTurn('streaming', [], 'inProgress');
  thread.turns.push(turn); thread.status = { type: 'active', activeFlags: [] };
  const item = { ...agentItem('streamed-table', ''), text: '', phase: 'final_answer' };
  turn.items.push(item);
  const send = (method: string, params: object) => fake.broadcast({ method, params: { threadId: id, turnId: turn.id, ...params } });
  send('thread/status/changed', { status: thread.status }); send('turn/started', { turn }); send('item/started', { item });
  const deltas = ['Name | Count\n:--- | ---:\n', 'First | 1\n', 'Second | 2'];
  for (const [index, delta] of deltas.entries()) {
    item.text += delta;
    send('item/agentMessage/delta', { itemId: item.id, delta });
    const rows = transcript.locator('table').last().locator('tbody tr');
    if (index) await rows.nth(index - 1).getByText(index === 1 ? 'First' : 'Second', { exact: true }).waitFor();
    else await transcript.locator('table').nth(1).locator('th').first().waitFor();
  }
  report.streamingTableBeforeCompletion = true;
  checks.push('Table header and rows update while the turn and item are still streaming');
  await page.screenshot({ path: join(output, 'streaming.png') });
  if (!probe && !reference) {
    const delta = '\n\n```mermaid\nflowchart LR\n A[Streaming] --> B[Rendered]\n';
    item.text += delta; send('item/agentMessage/delta', { itemId: item.id, delta });
    await transcript.locator('[data-code-block-source]:visible').getByText(/A\[Streaming\]/).waitFor();
    await transcript.getByRole('img', { name: 'Mermaid diagram', exact: true }).first().waitFor();
    assert.equal(await transcript.getByRole('img', { name: 'Mermaid diagram', exact: true }).count(), 1);
    item.text += '```'; send('item/agentMessage/delta', { itemId: item.id, delta: '```' });
    await transcript.getByRole('img', { name: 'Mermaid diagram', exact: true }).last().getByText('Streaming', { exact: true }).waitFor();
    checks.push('Streaming Mermaid stays readable until its fence closes, then renders before the turn completes');
  }
  send('item/completed', { item }); turn.status = 'completed'; thread.status = { type: 'idle' };
  send('turn/completed', { turn }); send('thread/status/changed', { status: thread.status });
  if (!probe) {
    assert.deepEqual(errors, []);
    if (!reference) assert.deepEqual(consoleErrors, []);
  }
  if (!reference && !probe) {
    assert.deepEqual(legacyMarkdownRequests, []);
    for (const pattern of [/\/code-highlight-/, /\/katex-[a-z\d]+\.js$/i, /\/katex-style-/, /\/fonts\/KaTeX_/, /\/mermaid-/]) {
      assert.ok([...markdownResponses].some(([path, status]) => pattern.test(path) && status === 200), 'Missing published Markdown asset: ' + pattern);
    }
    assert.ok([...markdownResponses.values()].every(status => status === 200 || status === 304));
    checks.push('Standalone engines, CSS and fonts succeed with all replaced App assets blocked');
  }
}

try {
  await run();
  report.ok = true;
} catch (error) {
  report.ok = false; report.failure = String(error); process.exitCode = 1;
  report.navigations = navigations;
  report.frames = await Promise.all(page.frames().map(async frame => ({ url: frame.url(), body: await frame.locator('body').innerText().catch(String) })));
  await page.screenshot({ path: join(output, 'failure.png') });
} finally {
  if (!reference) report.markdownResponses = Object.fromEntries(markdownResponses);
  await writeFile(join(output, 'page.txt'), await page.locator('body').ariaSnapshot());
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  await browser.close(); await app.close(); await fake.close();
  await Promise.all([rm(root, { recursive: true, force: true }), rm(otherRoot, { recursive: true, force: true }), rm(temporaryOutputs, { recursive: true, force: true })]);
  console.log(JSON.stringify(report));
}
