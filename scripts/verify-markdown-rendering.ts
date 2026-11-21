// Disposable protocol fixtures; run under /tmp/agents-workbench-heavy.lock.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { createNativeWorkbench } from '../src/native/server.ts';
import { agentItem, createFakeCodex, fixtureThread, fixtureTurn } from '../test/fake-codex.ts';
import { fileDaemonFixture } from '../test/file-daemon-fixture.ts';

const reference = process.argv.includes('--reference');
const probe = process.argv.includes('--probe');
const narrow = process.argv.includes('--narrow');
const output = resolve(process.env.AGENTS_MARKDOWN_EVIDENCE ?? '.local/markdown-rendering/' + (reference ? 'reference' : 'source') + (narrow ? '-narrow' : ''));
await mkdir(output, { recursive: true });
const root = await mkdtemp('/tmp/yard-markdown-');
await mkdir(join(root, 'data'));
const diagram = 'flowchart LR\n  A[Start] --> B[Finish]';
const table = '| Name | Count |\n| :--- | ---: |\n| Alpha | 42 |';
const superscripts = 'HTML exponent: x<sup>2</sup>; caret exponent: y^3^; literal: `z^4^ <sup>5</sup>`.';
const markdownDocument = '---\ntitle: Metadata fixture\ntags: [one, two]\nauthor:\n  name: Ada\n---\n'
  + '# Preview heading\n\n**Preview bold**\n\n' + superscripts + '\n\n' + table + '\n\n![Local picture](./picture.svg)\n\n```mermaid\n' + diagram + '\n```';
await writeFile(join(root, 'report.md'), markdownDocument);
await writeFile(join(root, 'page.html'), '<!doctype html><meta charset="utf-8"><h1>HTML preview</h1><button onclick="this.textContent=\'Clicked\'">Click fixture</button>');
await writeFile(join(root, 'picture.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="24"><rect width="48" height="24" fill="green"/></svg>');
const answer = ['# Rendering fixture', 'A &amp; B<br>Next line.', superscripts, '- [x] Done\n- [ ] Pending', table,
  '```ts\nconst answer = 42;\n```', '```mermaid\n' + diagram + '\n```',
  '```html\n<h1>Inline HTML</h1><button onclick="this.textContent=\'Clicked\'">Click code</button>\n```', '\\(x^2\\)\n\n\\[\\frac{1}{2}\\]',
  '[Open Markdown](./report.md)\n\n[Open HTML](./page.html)'].join('\n\n');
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
const app = await createNativeWorkbench({ port: 0, dataDir: join(root, 'data'), workspace: root, socketPath: fake.socketPath,
  codexHome: join(root, 'codex'), sourceWorkspace: !reference,
  hostCatalog: { hosts: [], projects: [], assignments: {} }, httpFetch: async () => new Response('Offline fixture', { status: 503 }) });
const browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ??
  join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'), headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: narrow ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
  colorScheme: narrow ? 'dark' : 'light', reducedMotion: 'reduce' });
page.setDefaultTimeout(10_000);
const errors: string[] = [], checks: string[] = [];
const consoleErrors: string[] = [];
const navigations: string[] = [];
const report: Record<string, unknown> = { reference, narrow, errors, checks, consoleErrors };
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 1000)); });
page.on('framenavigated', frame => { if (frame !== page.mainFrame()) navigations.push(frame.url()); });
const transcript = page.getByRole('region', { name: 'Conversation', exact: true });
const route = app.url + '/?initialRoute=' + encodeURIComponent('/local/' + id);
async function openChat() {
  await page.goto(route, { waitUntil: 'commit' });
  if (reference) {
    await page.locator('#app-shell-sidebar').getByRole('button', { name: 'Markdown rendering fixture', exact: true }).first().waitFor({ timeout: 40_000 });
    for (const button of await page.getByRole('button', { name: /^Close (?:page.html|report.md) tab$/ }).all()) {
      if (await button.isVisible()) await button.click();
    }
    await page.locator('#app-shell-sidebar').getByRole('button', { name: 'Markdown rendering fixture', exact: true }).first().click();
  }
  await transcript.getByRole('heading', { name: 'Rendering fixture' }).waitFor({ timeout: 40_000 });
}
try {
  await openChat();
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
    if (!reference) assert.ok(await page.evaluate(async () => (await document.fonts.load('16px KaTeX_Main')).length > 0));
    await transcript.locator(reference ? '[data-code-block-source]' : '[data-code-block-source] .hljs-keyword').first().waitFor();
    const diagram = transcript.getByRole('img', { name: 'Mermaid diagram', exact: true });
    await (reference ? diagram : diagram.locator('svg')).waitFor();
    checks.push('Entities, line breaks, task lists, code, Mermaid and inline/block math render');
    if (!reference) {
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
    const modes = reference ? page.getByRole('group', { name: 'HTML 显示方式' }) : page.getByRole('group', { name: '文件显示方式' });
    await modes.getByRole('button', { name: '源码', exact: true }).click();
    await modes.getByRole('button', { name: '预览', exact: true }).click();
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
      await metadata.getByText('Metadata fixture', { exact: true }).waitFor();
      assert.match(await metadata.innerText(), /one[\s\S]*two[\s\S]*name: Ada/);
      assert.deepEqual(await preview.locator('sup').allTextContents(), ['2', '3']);
      assert.deepEqual(await preview.locator('h2').allTextContents(), ['Metadata']);
      assert.equal(await preview.locator('hr').count(), 0);
      checks.push('File frontmatter renders as separate metadata with nested YAML and superscript body content');
    }
    checks.push('Markdown files render headings, tables and relative SVG images' + (reference ? '' : ' plus Mermaid diagrams'));
  }
  await page.screenshot({ path: join(output, 'markdown-ready.png') });
  if (!reference && !probe) {
    await page.getByRole('button', { name: 'New tab', exact: true }).last().click();
    await page.locator('.yard-new-tab-card').filter({ hasText: /^Files$/ }).click();
    await page.getByRole('list', { name: 'Workspace files' }).getByRole('button', { name: 'report.md', exact: true }).click();
    await page.getByRole('heading', { name: 'Preview heading', exact: true }).waitFor();
    await page.getByRole('region', { name: 'File preview', exact: true }).getByRole('img', { name: 'Mermaid diagram', exact: true }).locator('svg').waitFor();
    const modes = page.getByRole('group', { name: '文件显示方式', exact: true });
    await modes.getByRole('button', { name: '源码', exact: true }).click();
    await page.locator('.yard-source-file-text:visible').getByText(/# Preview heading/).waitFor();
    assert.equal(await page.locator('.yard-source-file-text:visible').textContent(), markdownDocument);
    await modes.getByRole('button', { name: '预览', exact: true }).click();
    await page.getByRole('heading', { name: 'Preview heading', exact: true }).waitFor();
    checks.push('Files opened through the right-side file browser share rich Markdown and source modes');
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
  report.ok = true;
} catch (error) {
  report.ok = false; report.failure = String(error); process.exitCode = 1;
  report.navigations = navigations;
  report.frames = await Promise.all(page.frames().map(async frame => ({ url: frame.url(), body: await frame.locator('body').innerText().catch(String) })));
  await page.screenshot({ path: join(output, 'failure.png') });
} finally {
  await writeFile(join(output, 'page.txt'), await page.locator('body').ariaSnapshot());
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  await browser.close(); await app.close(); await fake.close(); await rm(root, { recursive: true, force: true });
  console.log(JSON.stringify(report));
}
