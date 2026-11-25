// Run under /tmp/agents-workbench-heavy.lock. No real model turn is submitted.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';
import { createNativeWorkbench } from '../src/native/server.ts';
import { agentItem, createFakeCodex, fixtureThread, fixtureTurn } from '../test/fake-codex.ts';
import { fileDaemonFixture } from '../test/file-daemon-fixture.ts';

const root = await mkdtemp('/tmp/aw-viz-');
const output = resolve(process.env.AGENTS_VISUALIZATION_EVIDENCE ?? '.local/visualization-verification');
await mkdir(output, { recursive: true });
const fake = await createFakeCodex(root);
let app: Awaited<ReturnType<typeof createNativeWorkbench>> | undefined;
let browser: Browser | undefined;
let page: Page | undefined;
const errors: string[] = [], consoleErrors: string[] = [], checks: string[] = [];
const report: Record<string, unknown> = { realDaemonUsed: false, checks, errors, consoleErrors };
const sourceWorkspace = process.argv.includes('--source-workspace');
report.renderer = sourceWorkspace ? 'React/TypeScript (reference 26.1013.40934)' : '26.1013.40934';
async function capture(name: string) {
  if (!page || page.isClosed()) return;
  await writeFile(join(output, name + '.txt'), await page.locator('body').ariaSnapshot());
  await page.screenshot({ path: join(output, name + '.png') });
  report.frames = page.frames().map(frame => frame.url());
  report.frameDetails = await Promise.all(page.frames().map(async frame => ({ url: frame.url(),
    dom: await frame.evaluate(() => ({ html: document.documentElement.outerHTML.slice(0,4000), ready: document.readyState })).catch(String) })));
}
try {
  if (process.env.AGENTS_TEST_MASKED_APP) { assert.deepEqual(await readdir(process.env.AGENTS_TEST_MASKED_APP), []); report.desktopInstallationUnavailable = true; }
  const threadId = '00000000-0000-4000-8000-000000000176';
  const path = join(root, 'interactive.html');
  await mkdir(join(root, 'notes'));
  const markdown = '# Embedded report\n\nBefore the diagram ![Report diagram](../interactive.html) after the diagram.\n\n'
    + '![Reference diagram][diagram]\n\n[diagram]: ../interactive.html\n\n'
    + '`![Literal diagram](../interactive.html)`';
  await writeFile(join(root, 'notes', 'report.md'), markdown);
  await writeFile(path, `<div id="verification-visualization" class="card">
<h2>交互可视化验收</h2><label for="amount">数量</label>
<input id="amount" type="range" min="1" max="10" value="2"><output id="total">20</output>
<button id="increase" class="btn">增加</button><button id="follow-up" class="btn">继续分析</button>
</div><script>
const root=document.getElementById('verification-visualization');
const amount=root.querySelector('#amount'),total=root.querySelector('#total');
function restore(){amount.value=window.openai.widgetState?.modelContent?.amount??2;total.textContent=String(Number(amount.value)*10)}
function update(){total.textContent=String(Number(amount.value)*10);window.openai.setWidgetState({modelContent:{amount:Number(amount.value)}}).catch(()=>{})}
restore();window.addEventListener('openai:set_globals',restore);
amount.addEventListener('input',update);
root.querySelector('#increase').addEventListener('click',()=>{amount.value=Number(amount.value)+1;update()});
root.querySelector('#follow-up').addEventListener('click',()=>window.openai.sendFollowUpMessage({prompt:'分析当前数量 '+amount.value,title:'继续分析'}));
</script>`);
  fake.handlers.set('initialize', () => ({ userAgent: 'codex-tui/0.163.0 (Linux)' }));
  fake.handlers.set('account/gatewayOAuth/read', () => ({ providerId: 'fixture', providerName: 'Fixture', required: false, status: null, error: null }));
  fake.handlers.set('thread/resume', params => ({ ...fake.defaultResult('thread/resume', params), turnsBackwardsCursor: '0', itemsBackwardsCursor: '0' }));
  const files = fileDaemonFixture();
  for (const method of ['fs/getMetadata', 'fs/readFile', 'fs/readDirectory']) fake.handlers.set(method, params => files(method, params));
  fake.threads.set(threadId, fixtureThread(threadId, root, { name: '交互可视化验收',
    turns: [fixtureTurn('visualization-turn', [agentItem('visualization-answer', '可视化开始\n\nvisualize' + JSON.stringify({ path, mode: 'wide' }) + '\n\n可视化结束\n\n[Open embedded report](./notes/report.md)')])] }));
  const dataDir = join(root, 'data');
  if (process.env.AGENTS_TEST_CONFIGURATION_SNAPSHOT) await cp(process.env.AGENTS_TEST_CONFIGURATION_SNAPSHOT, join(dataDir, 'configuration-snapshot'), { recursive: true });
  app = await createNativeWorkbench({ port: 0, dataDir, workspace: root, socketPath: fake.socketPath, codexHome: join(root, 'codex'), sourceWorkspace,
    hostCatalog: { hosts: [], projects: [], assignments: {} },
    httpFetch: async () => new Response('External telemetry disabled for fixture', { status: 503 }) });
  browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'),
    headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text().slice(0,1500)); });
  page.on('requestfailed', request => consoleErrors.push(request.url() + ': ' + request.failure()?.errorText));
  page.on('response', response => { if (response.status() >= 400) consoleErrors.push(response.status() + ' ' + response.url()); });
  await page.addLocatorHandler(page.getByRole('button', { name: '继续使用当前模型', exact: true }), async button => { await button.click(); });
  await page.goto(app.url + '/?initialRoute=' + encodeURIComponent('/local/' + threadId), { waitUntil: 'commit' });
  await page.getByText('可视化结束', { exact: true }).waitFor({ timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('[data-visualization-thread-frame] iframe:not(.invisible)') != null, undefined, { timeout: 30000 });
  const frame = page.frameLocator('[data-visualization-thread-frame] iframe');
  await frame.getByRole('heading', { name: '交互可视化验收' }).waitFor({ timeout: 60000 });
  await capture('01-rendered');
  checks.push('A normal visualize reference renders in the original chat component');
  await frame.getByRole('button', { name: '增加', exact: true }).click();
  await frame.locator('#total').filter({ hasText: '30' }).waitFor();
  checks.push('The button executes inside the sandbox');
  await frame.getByRole('slider', { name: '数量' }).fill('7');
  await frame.locator('#total').filter({ hasText: '70' }).waitFor();
  checks.push('The range input updates the visual');
  const frameElement = page.locator('[data-visualization-thread-frame] iframe');
  assert.equal(await frameElement.getAttribute('sandbox'), 'allow-scripts');
  const inner = await (await frameElement.elementHandle())?.contentFrame();
  assert.ok(inner);
  assert.equal(await inner.evaluate(() => { try { void top!.document.body; return false; } catch { return true; } }), true);
  checks.push('The visualization cannot access the Workbench document');
  assert.equal(await inner.evaluate(async () => { try { await fetch(location.origin + '/api/status'); return false; } catch { return true; } }), true);
  checks.push('The sandbox CSP blocks requests to Workbench APIs');
  await page.reload({ waitUntil: 'commit' });
  await frame.locator('#total').filter({ hasText: '70' }).waitFor({ timeout: 60000 });
  checks.push('Refresh restores interaction state through the renderer');
  // Change state after hydration: expanding must retain the latest value,
  // including globals updates before another reload.
  await frame.getByRole('button', { name: '增加', exact: true }).click();
  await frame.locator('#total').filter({ hasText: '80' }).waitFor();
  await frame.getByRole('heading', { name: '交互可视化验收' }).hover();
  await page.getByRole('button', { name: /^(?:展开可视化预览|Expand visualization)$/ }).click();
  await page.getByRole('dialog').waitFor();
  await capture('02-expanded');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await frame.locator('#total').filter({ hasText: '80' }).waitFor();
  checks.push('The wide preview expands and closes without losing state');
  await frame.getByRole('button', { name: '继续分析', exact: true }).click();
  await page.getByRole('dialog').waitFor();
  assert.equal(fake.calls('turn/start').length, 0);
  await capture('02-follow-up-confirmation');
  await page.keyboard.press('Escape');
  assert.equal(fake.calls('turn/start').length, 0);
  checks.push('Cancelling the follow-up leaves the conversation untouched');
  if (sourceWorkspace) {
    await frame.getByRole('button', { name: '继续分析', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.yard-source-visualization-confirm'));
    assert.equal(fake.calls('turn/start').length, 1);
    assert.equal(JSON.stringify(fake.calls('turn/start')[0]!.params).includes('分析当前数量 8'), true);
    checks.push('Confirming the follow-up submits exactly one turn to the same conversation');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.getByRole('button', { name: 'Expand visualization', exact: true }).click();
    await page.getByRole('dialog').waitFor();
    assert.notEqual(await page.getByRole('dialog').evaluate(dialog => getComputedStyle(dialog).backgroundColor), 'rgb(255, 255, 255)');
    await capture('02-dark-expanded');
    await page.keyboard.press('Escape');
    await frame.locator('#total').filter({ hasText: '80' }).waitFor();
    checks.push('Dark appearance and the latest widget state survive expansion');
    await page.getByRole('button', { name: 'Open embedded report', exact: true }).click();
    const preview = page.getByRole('region', { name: 'File preview', exact: true });
    await preview.getByRole('heading', { name: 'Embedded report', exact: true }).waitFor();
    const embedded = preview.frameLocator('iframe[title="Report diagram"]');
    await embedded.getByRole('heading', { name: '交互可视化验收' }).waitFor();
    await embedded.locator('#total').filter({ hasText: '80' }).waitFor();
    await preview.frameLocator('iframe[title="Reference diagram"]').getByRole('heading', { name: '交互可视化验收' }).waitFor();
    assert.equal(await preview.locator('p .yard-source-visualization').count(), 0);
    assert.equal((await preview.innerText()).includes('[diagram]:'), false);
    await preview.locator('code').getByText('![Literal diagram](../interactive.html)', { exact: true }).waitFor();
    checks.push('Markdown image and reference syntax embed HTML from the document directory, split paragraphs around frames, and leave code literal');
    await embedded.getByRole('button', { name: '增加', exact: true }).click();
    await embedded.locator('#total').filter({ hasText: '90' }).waitFor();
    const modes = preview.locator('.yard-file-toolbar');
    await modes.getByRole('button', { name: 'View source', exact: true }).click();
    await preview.locator('.yard-source-file-text:visible').waitFor();
    assert.equal((await preview.locator('.yard-source-file-text:visible .yard-source-line-content').allTextContents()).join('').replace(/\n$/, ''), markdown);
    await modes.getByRole('button', { name: 'View preview', exact: true }).click();
    await embedded.locator('#total').filter({ hasText: '90' }).waitFor();
    await preview.getByRole('region', { name: 'Report diagram', exact: true }).getByRole('button', { name: 'Expand visualization', exact: true }).click();
    await embedded.locator('#total').filter({ hasText: '90' }).waitFor();
    await page.keyboard.press('Escape');
    await embedded.locator('#total').filter({ hasText: '90' }).waitFor();
    const embeddedFrame = await (await preview.locator('iframe[title="Report diagram"]').elementHandle())?.contentFrame();
    assert.ok(embeddedFrame);
    assert.equal(await embeddedFrame.evaluate(() => { try { void top!.document.body; return false; } catch { return true; } }), true);
    checks.push('Embedded HTML keeps interaction state through source switches and expansion, preserves Markdown source and stays isolated from Yard');
    await embedded.getByRole('button', { name: '继续分析', exact: true }).click();
    assert.equal(fake.calls('turn/start').length, 1);
    await page.getByRole('dialog', { name: '继续分析', exact: true }).getByRole('button', { name: 'Confirm', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.yard-source-visualization-confirm'));
    assert.equal(fake.calls('turn/start').length, 2);
    assert.equal(fake.calls('turn/start')[1]!.params.threadId, threadId);
    assert.equal(JSON.stringify(fake.calls('turn/start')[1]!.params).includes('分析当前数量 9'), true);
    checks.push('An embedded follow-up asks for confirmation and targets the document’s owning conversation');
    await capture('03-markdown-embed');
    await page.getByRole('button', { name: 'Close report.md tab', exact: true }).click();
    await page.getByRole('button', { name: 'Open embedded report', exact: true }).click();
    await embedded.locator('#total').filter({ hasText: '90' }).waitFor();
    await page.getByRole('button', { name: 'New tab', exact: true }).last().click();
    await page.locator('.yard-new-tab-card').filter({ hasText: /^Files$/ }).click();
    await page.getByRole('treeitem', { name: 'notes', exact: true }).click();
    await page.getByRole('treeitem', { name: 'report.md', exact: true }).click();
    await embedded.locator('#total').filter({ hasText: '90' }).waitFor();
    checks.push('Reopening Markdown and opening it through the right-side file browser restore the same HTML widget state');
    await page.setViewportSize({ width: 402, height: 874 });
    const hideSidebar = page.getByRole('button', { name: 'Hide sidebar', exact: true });
    if (await hideSidebar.isVisible()) await hideSidebar.click();
    await page.waitForFunction(() => [...document.querySelectorAll('iframe[title="Report diagram"]')].some(frame => {
      const box = frame.getBoundingClientRect();
      return box.width > 0 && box.left >= -1 && box.right <= innerWidth + 1;
    }));
    await embedded.getByRole('heading', { name: '交互可视化验收' }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await capture('04-markdown-embed-narrow');
    checks.push('Embedded HTML is visible in the 402px file preview without page overflow');
    await page.getByRole('button', { name: 'Toggle file tree', exact: true }).click();
    await page.getByRole('button', { name: 'Close right sidebar', exact: true }).click();
  }
  await page.setViewportSize({ width: 402, height: 874 });
  await capture('03-mobile');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  checks.push('402px layout has no horizontal overflow');
  await rm(path);
  await page.reload({ waitUntil: 'commit' });
  await page.getByText(/^(?:可视化内部发生错误|An error occurred inside the visualization)$/).waitFor({ timeout: 60000 });
  await page.getByText('可视化结束', { exact: true }).waitFor();
  await capture('04-missing-file');
  checks.push('An unavailable source displays the original error and keeps the chat readable');
  assert.deepEqual(errors, []);
  report.ok = true;
} catch (error) {
  report.ok = false; report.failure = String(error);
  await capture('failure').catch(() => {});
  throw error;
} finally {
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  await browser?.close(); await app?.close(); await fake.close();
  await rm(root, { recursive: true, force: true });
  console.log('Visualization evidence:', output);
}
