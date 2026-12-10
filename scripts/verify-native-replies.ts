// Pinned renderer comparison and interaction coverage using disposable conversations.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Locator } from 'playwright-core';
import { createNativeWorkbench } from '../src/native/server.ts';
import { hiddenMessageDirectives } from '../src/workspace/message-directives.ts';
import { agentItem, createFakeCodex, fixtureThread, fixtureTurn } from '../test/fake-codex.ts';
import { fileDaemonFixture } from '../test/file-daemon-fixture.ts';

const reference = process.argv.includes('--reference'), narrow = process.argv.includes('--narrow');
const followupOnly = process.argv.includes('--followup-only');
const summaryOnly = !reference && process.argv.includes('--summary-loading');
const output = resolve(process.env.AGENTS_NATIVE_REPLIES_EVIDENCE ?? '.local/native-replies/' + (reference ? 'reference' : summaryOnly ? 'summary' : 'source') + (narrow ? '-narrow' : '') + (followupOnly ? '-followup' : ''));
await mkdir(output, { recursive: true });
const root = await mkdtemp('/tmp/yard-native-replies-');
const template = join(root, 'artifact-template-report');
await mkdir(join(template, 'assets'), { recursive: true });
await Promise.all([
  cp('vendor/codex-app/26.1013.40934/webview/assets/project-brief-e08b85749970.docx', join(root, '成稿 #1%.docx')),
  cp('vendor/codex-app/26.1013.40934/webview/assets/project-brief-e08b85749970.docx', join(template, 'assets/reference.docx')),
  writeFile(join(template, 'SKILL.md'), '---\nname: artifact-template-report\ndescription: Report template\n---\n\n# Template instructions\n'),
  writeFile(join(root, 'main.ts'), 'const first = 1;\nconst second = 2;\nconst third = 3;\nconst fourth = 4;\nconst last = 5;'),
  writeFile(join(root, 'chart #1%.html'), '<!doctype html><h1>Interactive reference</h1><button onclick="this.textContent=\'Clicked\'">Interact</button>'),
]);
const id = '00000000-0000-4000-8000-000000000001', childId = '00000000-0000-4000-8000-000000000002';
const followup = '- :codex-followup[重写第 **3、4 章**]{prompt="  重写报告第 3、4 章。  "}\n- :codex-followup[No prompt]{prompt=" "}\n\n`:codex-followup[Example]{prompt="Literal"}`';
const answer = followupOnly ? '# Native reply fixture\n\n' + followup : ['# Native reply fixture',
  '成稿已完成：:codex-file-citation{path="' + root + '/成稿 #1%.docx" purpose="output"}',
  ':codex-file-citation{path="' + root + '/main.ts" purpose="source" line_range_start="2" line_range_end="4"}',
  '旧式定位：【' + root + '/main.ts†L5】',
  ':::github-details{summary="Review details"}\n**Nested finding**\n\n[Code location](' + root + '/main.ts#L2-L4)\n:::',
  ':::task-stub{title="Check the report"}\nReview the report and its references.\n:::',
  ':artifact-template{artifact_kind="document" display_name="Report template" skill_directory="' + template + '" skill_name="artifact-template-report"}',
  '::page-preview{page_id="' + childId + '" block_id="block-1"}',
  '[@Documents](plugin://documents@fixture) | [@Fixture app](app://connector_fixture) | [Child conversation](thread://' + childId + ') | [Page](page://' + childId + ')',
  '[$Report skill](' + template + '/SKILL.md) | [Resource](mcp-resource://fixture/file%3A%2F%2F%2Freport.txt) | [Site](sites-project://site-fixture)',
  '[Related ChatGPT](chatgpt-conversation://fixture-123)',
  ...[...hiddenMessageDirectives].map(name => '::' + name + '{title="Hidden control marker"}'),
  '## Interactive visualization', '::codex-inline-vis{path="' + root + '/chart #1%.html" mode="wide"}',
].join('\n\n');
const fake = await createFakeCodex(root);
let summaryScans = 0;
let releaseScan!: () => void;
const pauseScan = () => new Promise<void>(resolve => { releaseScan = resolve; });
let summaryScanGate = pauseScan();
if (summaryOnly) fake.handlers.set('thread/turns/list', async params => {
  if (params.threadId === id && params.limit === 50 && params.itemsView === 'summary') {
    summaryScans++;
    await summaryScanGate;
  }
  return fake.defaultResult('thread/turns/list', params);
});
fake.handlers.set('initialize', () => ({ userAgent: 'codex-tui/0.169.1 (Linux)' }));
fake.handlers.set('getAuthStatus', () => ({ authMethod: 'apikey', authToken: null, requiresOpenaiAuth: false }));
fake.handlers.set('account/gatewayOAuth/read', () => ({ providerId: 'fixture', providerAccountId: null, status: null, error: null }));
fake.handlers.set('thread/resume', params => ({ ...fake.defaultResult('thread/resume', params) as object, turnsBackwardsCursor: '0', itemsBackwardsCursor: '0' }));
fake.handlers.set('skills/list', () => ({ data: [{ cwd: root, skills: [{ name: 'artifact-template-report', description: 'Report template', path: join(template, 'SKILL.md'), enabled: true, scope: 'user' }], errors: [] }] }));
fake.handlers.set('plugin/installed', () => ({ marketplaces: [{ name: 'fixture', path: root, plugins: [{ id: 'documents@fixture', name: 'documents', installed: true, enabled: true }] }] }));
fake.handlers.set('plugin/read', () => ({ plugin: { summary: { name: 'documents', installed: true, enabled: true, interface: { displayName: 'Documents' } }, description: 'Plugin details fixture.' } }));
fake.handlers.set('app/list', () => ({ data: [{ id: 'connector_fixture', name: 'Fixture app', description: 'App details fixture.', isAccessible: true, isEnabled: true }], nextCursor: null }));
fake.handlers.set('mcpServer/resource/read', () => ({ contents: [{ uri: 'file:///report.txt', text: 'Resource content fixture.' }], originCallId: null }));
const files = fileDaemonFixture();
for (const method of ['fs/getMetadata', 'fs/readFile', 'fs/readDirectory']) fake.handlers.set(method, params => files(method, params));
fake.threads.set(id, fixtureThread(id, root, { name: 'Native reply fixture', turns: [fixtureTurn('saved', [{ ...agentItem('answer', answer), phase: 'final_answer' }])] }));
fake.threads.set(childId, fixtureThread(childId, root, { name: 'Child conversation', turns: [fixtureTurn('child', [agentItem('child-answer', 'Child thread opened.')])] }));
const dataDir = join(root, 'data');
await mkdir(dataDir);
await writeFile(join(dataDir, 'native-state.json'), JSON.stringify({ globals: { 'yard-plugin-network': { cloudEnabled: true, proxyUrl: '' } } }));
if (process.env.AGENTS_TEST_CONFIGURATION_SNAPSHOT) await cp(process.env.AGENTS_TEST_CONFIGURATION_SNAPSHOT, join(dataDir, 'configuration-snapshot'), { recursive: true });
const app = await createNativeWorkbench({ port: 0, dataDir, workspace: root, socketPath: fake.socketPath, codexHome: join(root, 'codex'), sourceWorkspace: !reference,
  hostCatalog: { hosts: [], projects: [], assignments: {} }, httpFetch: async () => new Response('Offline fixture', { status: 503 }) });
const browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'),
  headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: narrow ? { width: 390, height: 844 } : { width: 1440, height: 1100 }, colorScheme: narrow ? 'dark' : 'light', reducedMotion: 'reduce' });
page.setDefaultTimeout(15_000);
const errors: string[] = [], checks: string[] = [];
page.on('pageerror', error => errors.push(error.message));
const transcript = reference ? page.getByRole('region').first() : page.getByRole('region', { name: 'Conversation', exact: true });
const route = app.url + '/?initialRoute=' + encodeURIComponent('/local/' + id);
async function style(locator: Locator) {
  return locator.evaluate(element => {
    const s = getComputedStyle(element), b = element.getBoundingClientRect();
    return { color: s.color, background: s.backgroundColor, radius: s.borderRadius, border: s.borderColor,
      borderWidth: s.borderWidth, padding: s.padding, fontSize: s.fontSize, lineHeight: s.lineHeight,
      fontWeight: s.fontWeight, gap: s.gap, height: b.height, width: b.width };
  });
}
const report: Record<string, unknown> = { reference, narrow, uiReference: '26.1013.40934', fixtureProtocol: '0.169.1', errors, checks };
try {
  if (followupOnly && reference) {
    // Enable the pinned App's experiment only in this offline comparison.
    await page.route('**/sites-end-resource-b11586198b69.js', async route => {
      const response = await route.fetch(), body = await response.text();
      const flag = 'd.get(`clickable_followups_enabled`,!1)';
      assert.equal(body.split(flag).length, 2);
      await route.fulfill({ response, body: body.replace(flag, 'true') });
    });
  }
  if (followupOnly && !reference) await page.route('**/assets/{sites-end-resource-*,inline-followup-markdown-*,schema-181dc017779e}*.js', route => route.abort());
  if (process.env.AGENTS_TEST_MASKED_APP) {
    assert.deepEqual(await readdir(process.env.AGENTS_TEST_MASKED_APP), []);
    report.desktopInstallationUnavailable = true;
  }
  await page.goto(route, { waitUntil: 'commit' });
  await transcript.getByRole('heading', { name: 'Native reply fixture', exact: true }).waitFor({ timeout: 60_000 });
  if (summaryOnly) {
    const summaryPanel = page.getByRole('complementary', { name: 'Conversation summary', exact: true });
    const loadingOutputs = summaryPanel.getByRole('status', { name: 'Loading outputs', exact: true });
    const loadingSources = summaryPanel.getByRole('status', { name: 'Loading conversation sources', exact: true });
    const summaryToggle = page.getByRole('button', { name: 'Summary', exact: true });
    const outputFile = summaryPanel.getByRole('button', { name: '成稿 #1%.docx', exact: true });
    if (narrow) await summaryToggle.click();
    await loadingOutputs.waitFor();
    await loadingSources.waitFor();
    assert.ok(await loadingOutputs.evaluate(node => node.parentElement?.tagName === 'HEADER'));
    assert.ok(await loadingSources.evaluate(node => node.parentElement?.tagName === 'HEADER'));
    await fake.waitFor(message => message.method === 'thread/turns/list' && message.params?.limit === 50);
    assert.equal(summaryScans, 1);
    await summaryPanel.screenshot({ path: join(output, 'summary-initial-loading.png') });
    releaseScan();
    await loadingOutputs.waitFor({ state: 'detached' });
    await loadingSources.waitFor({ state: 'detached' });
    await outputFile.waitFor();
    const settledHeight = (await summaryPanel.boundingBox())?.height;
    summaryScanGate = pauseScan();
    await summaryToggle.click();
    await summaryPanel.waitFor({ state: 'detached' });
    await summaryToggle.click();
    await fake.waitFor(message => message.method === 'thread/turns/list' && message.params?.limit === 50 &&
      fake.calls('thread/turns/list').filter(call => call.params?.limit === 50).length >= 2);
    assert.equal(await loadingOutputs.count(), 0);
    assert.equal(await loadingSources.count(), 0);
    assert.equal(await outputFile.isVisible(), true);
    assert.equal((await summaryPanel.boundingBox())?.height, settledHeight);
    releaseScan();
    checks.push('Summary shares one initial scan, shows progress in the headers and keeps its height and ready files during a slow background refresh');
  } else if (followupOnly) await verifyFollowup();
  else await verifyReplies();
  assert.deepEqual(errors, []);
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report.error = String(error); await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  await writeFile(join(output, 'failure.html'), await page.content());
  await page.screenshot({ path: join(output, 'failure.png') }); throw error;
} finally {
  await browser.close(); await app.close(); await fake.close(); await rm(root, { recursive: true, force: true });
}

async function verifyFollowup() {
  const button = transcript.getByRole('button', { name: '重写第 3、4 章', exact: true });
  const composer = page.locator('[data-codex-composer="true"]:visible, [contenteditable="true"][role="textbox"]:visible').last();
  await button.waitFor();
  assert.equal(await button.locator('strong').innerText(), '3、4 章');
  assert.equal(await transcript.getByRole('button', { name: 'No prompt' }).count(), 0);
  await transcript.getByText('No prompt', { exact: true }).waitFor();
  assert.equal(await transcript.locator('._InlineCode_1fgd0_2').innerText(), ':codex-followup[Example]{prompt="Literal"}');
  await button.scrollIntoViewIfNeeded();
  report.followup = await button.evaluate(element => {
    const s = getComputedStyle(element), icon = element.querySelector('svg')!, box = icon.getBoundingClientRect();
    return { color: s.color, display: s.display, fontSize: s.fontSize, lineHeight: s.lineHeight,
      radius: s.borderRadius, underline: s.textDecorationLine, decorationStyle: s.textDecorationStyle,
      decorationColor: s.textDecorationColor, thickness: s.textDecorationThickness, offset: s.textUnderlineOffset,
      width: element.getBoundingClientRect().width, iconWidth: box.width, iconHeight: box.height,
      iconSlotWidth: icon.parentElement!.getBoundingClientRect().width };
  });
  await page.screenshot({ path: join(output, 'followup.png') });
  await composer.fill('已有草稿。');
  await button.click();
  await composer.evaluate(element => { if (document.activeElement !== element) throw new Error('Composer did not receive focus'); });
  assert.equal(await composer.innerText(), '已有草稿。 重写报告第 3、4 章。');
  await button.press('Space');
  assert.equal(await composer.innerText(), '已有草稿。 重写报告第 3、4 章。 重写报告第 3、4 章。');
  await composer.press('ControlOrMeta+a');
  await composer.press('Backspace');
  assert.equal((await composer.innerText()).trim(), '');
  await button.press('Enter');
  assert.equal(await composer.innerText(), '重写报告第 3、4 章。');
  assert.equal(fake.calls('turn/start').length, 0);
  assert.equal(fake.calls('turn/steer').length, 0);
  checks.push('Inline label and literal code; pointer, Space and Enter append the trimmed prompt, focus the composer and never send');
}

async function verifyReplies() {
  const taskButton = transcript.getByRole('button', { name: /^(Use suggestion|使用建议)$/ });
  await taskButton.waitFor();
  const templateCard = transcript.getByRole('article', { name: 'Report template', exact: true });
  await templateCard.waitFor();
  const details = transcript.locator('details').filter({ hasText: 'Review details' });
  const summary = details.locator('summary');
  await summary.click();
  await details.getByText('Nested finding', { exact: true }).waitFor();
  await summary.click();
  assert.equal(await details.getByText('Nested finding', { exact: true }).isVisible(), false);
  checks.push('Nested Markdown details open and close');
  const body = await transcript.innerText();
  for (const name of hiddenMessageDirectives) assert.ok(!body.includes('::' + name), name);
  for (const name of ['codex-file-citation', 'artifact-template', 'task-stub', 'github-details', 'page-preview', 'codex-inline-vis']) assert.ok(!body.includes(':' + name + '{'), name);
  checks.push('All 19 registered directive names render or hide without leaking protocol text');
  const taskCard = taskButton.locator('xpath=../..');
  const taskRoot = taskCard;
  report.styles = { task: await style(taskRoot), taskButton: await style(taskButton),
    template: await style(templateCard.locator('.tortilla-result-chip')), templateButton: await style(templateCard.getByRole('button', { name: /^(Use|Use template|使用模板)$/ })),
    details: await style(details), summary: await style(summary),
    outputCard: await style(transcript.locator('[class~="group/resource-card"]').first().locator('..')) };
  if (!reference) await transcript.frameLocator('iframe').last().getByRole('button', { name: 'Interact', exact: true }).waitFor();
  await taskButton.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'reply-components.png') });
  if (!reference) {
    const closePreview = async () => {
      const close = page.getByRole('button', { name: 'Close right sidebar', exact: true });
      if (await close.isVisible()) await close.click();
    };
    const outputFile = page.locator('.yard-source-output-files').getByRole('button', { name: '成稿 #1%.docx', exact: true });
    const checkOutput = async () => {
      if (narrow) await page.getByRole('button', { name: 'Summary', exact: true }).click();
      await outputFile.waitFor();
      assert.equal(await page.locator('.yard-source-output-files').getByRole('button', { name: 'SKILL.md', exact: true }).count(), 0);
      if (narrow) await page.getByRole('button', { name: 'Summary', exact: true }).click();
    };
    await checkOutput();
    assert.equal(await transcript.getByRole('link', { name: 'Related ChatGPT', exact: true }).getAttribute('href'), 'https://chatgpt.com/c/fixture-123');
    const outputCard = transcript.locator('[data-native-output]');
    await outputCard.getByRole('button', { name: 'Open with', exact: true }).click();
    const menu = page.getByRole('menu', { name: 'Open 成稿 #1%.docx with', exact: true });
    await menu.getByRole('menuitem', { name: 'Preview in Yard', exact: true }).waitFor();
    await page.keyboard.press('End');
    await page.getByRole('menuitem', { name: 'Download', exact: true }).filter({ visible: true }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Download');
    const download = page.waitForEvent('download');
    await menu.getByRole('menuitem', { name: 'Download', exact: true }).click();
    assert.equal((await download).suggestedFilename(), '成稿 #1%.docx');
    await outputCard.getByRole('button', { name: 'Open 成稿 #1%.docx', exact: true }).click();
    await page.frameLocator('iframe[title="Word document"]:visible').locator('section.docx').first().waitFor({ timeout: 30_000 });
    await closePreview();
    checks.push('Output card opens the file and its keyboard-accessible menu downloads the original filename');
    await transcript.getByRole('button', { name: '成稿 #1%.docx', exact: true }).click();
    const word = page.frameLocator('iframe[title="Word document"]:visible');
    await word.locator('section.docx').first().waitFor({ timeout: 30_000 });
    await closePreview();
    checks.push('Native output citation populates Outputs and opens the actual Word document');
    await transcript.getByRole('button', { name: 'main.ts (lines 2–4)', exact: true }).first().click();
    await page.locator('[data-source-line="2"][data-selected-line="true"]').waitFor();
    assert.equal(await page.locator('[data-selected-line="true"]').count(), 3);
    await closePreview();
    await transcript.getByRole('button', { name: 'main.ts (line 5)', exact: true }).click();
    await page.locator('[data-source-line="5"][data-selected-line="true"]').waitFor();
    assert.equal(await page.locator('[data-selected-line="true"]').count(), 1);
    await closePreview();
    checks.push('Native and legacy code citations navigate to different ranges in the same file');
    await transcript.getByRole('button', { name: '$Report skill', exact: true }).click();
    await page.getByRole('heading', { name: 'Template instructions', exact: true }).waitFor();
    await closePreview();
    for (const [name, description] of [['@Documents', 'Plugin details fixture.'], ['@Fixture app', 'App details fixture.'], ['Resource', 'Resource content fixture.']] as const) {
      await transcript.getByRole('button', { name, exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByText(description, { exact: true }).waitFor();
      await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();
    }
    checks.push('Skill files, plugin/app details and MCP resource reads use the existing selected-host services');
    await templateCard.getByRole('button', { name: 'Open Report template', exact: true }).click();
    await page.getByRole('dialog', { name: 'Report template', exact: true }).getByRole('button', { name: 'View template', exact: true }).click();
    await page.frameLocator('iframe[title="Word document"]:visible').locator('section.docx').first().waitFor({ timeout: 30_000 });
    await closePreview();
    checks.push('Template detail dialog opens the actual reference document');
    await templateCard.getByRole('button', { name: 'Use template', exact: true }).click();
    const editor = page.getByRole('textbox', { name: 'Work with Codex', exact: true });
    await editor.filter({ hasText: 'artifact-template-report' }).waitFor();
    assert.equal(fake.messages.filter(request => request.method === 'turn/start').length, 0);
    checks.push('Template Use adds its skill to the draft without sending');
    const frame = transcript.frameLocator('iframe').last();
    await frame.getByRole('button', { name: 'Interact', exact: true }).click();
    await frame.getByRole('button', { name: 'Clicked', exact: true }).waitFor();
    checks.push('Native inline visualization loads and runs in the existing sandbox');
    await transcript.getByRole('link', { name: 'Child conversation', exact: true }).click();
    await transcript.getByText('Child thread opened.', { exact: true }).waitFor();
    await page.goto(route, { waitUntil: 'commit' });
    await transcript.getByRole('button', { name: 'Use suggestion', exact: true }).click();
    await page.getByRole('textbox', { name: 'Do anything', exact: true }).filter({ hasText: 'Review the report and its references.' }).waitFor();
    assert.equal(fake.messages.filter(request => request.method === 'turn/start').length, 0);
    checks.push('Thread mentions navigate and task suggestions create an editable new-chat draft without sending');
    await page.goto(route, { waitUntil: 'commit' });
    await transcript.getByRole('button', { name: '成稿 #1%.docx', exact: true }).waitFor();
    await checkOutput();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    checks.push('Reload restores rendering and Outputs without horizontal page overflow');
  }
}
