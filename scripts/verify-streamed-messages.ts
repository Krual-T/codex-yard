// Real app-server + loopback Responses + disposable hooks/configuration. No account.
// Run after building: flock /tmp/agents-workbench-heavy.lock node scripts/verify-streamed-messages.ts
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import type { Browser, Page as BrowserPage } from 'playwright-core';
import { CodexConnection } from '../lib/codex.ts';
import type { Page, RpcMessage, ThreadItemSummary, ThreadSummary, TurnSummary } from '../lib/codex-protocol.ts';
import { record } from '../src/native/protocol.ts';
import { createNativeWorkbench } from '../src/native/server.ts';
import { createCliResponsesFixture } from './cli-responses-fixture.ts';

const first = 'STREAM_FIRST_REPLY: the first assistant block remains readable.';
const commentary = 'STREAM_WORK_PROGRESS: checking the synthetic multi-message fixture.';
const secondPrefix = 'STREAM_SECOND_REPLY: the second assistant block';
const followupPrompt = 'Continue from the completed answer.';
const secondEnding = secondPrefix + ' finishes after the browser recovery checks.';
const second = secondEnding + '\n\n- :codex-followup[Continue the fixture]{prompt="' + followupPrompt + '"}';
const prompt = 'STREAM_USER_PROMPT: produce the synthetic two-part reply.';
const feedback = 'STREAM_STOP_FEEDBACK: continue with the second assistant block.';
const root = await mkdtemp('/tmp/yard-streamed-messages-');
const codexHome = join(root, 'codex'), dataDir = join(root, 'data');
const output = resolve(process.env.AGENTS_STREAMED_MESSAGES_EVIDENCE ?? '.local/streamed-messages');
await Promise.all([mkdir(codexHome), mkdir(dataDir), mkdir(output, { recursive: true })]);
await writeFile(join(dataDir, 'projects.json'), JSON.stringify([{ name: 'Streamed messages fixture', path: root }]));
let releaseSecond!: () => void;
const secondGate = new Promise<void>(resolve => { releaseSecond = resolve; });
const providerBodies: string[] = [];
const provider = await createCliResponsesFixture(body => {
  providerBodies.push(body);
  return providerBodies.length === 1 ? { text: first, commentary } :
    { text: second, split: { offset: secondPrefix.length, wait: secondGate } };
});
await writeFile(join(codexHome, 'config.toml'), `model = "gpt-5.2-codex"
model_provider = "fixture"
approval_policy = "never"
sandbox_mode = "danger-full-access"
[features]
code_mode = false
[model_providers.fixture]
name = "Streamed messages fixture"
base_url = "http://127.0.0.1:${provider.port}/v1"
wire_api = "responses"
requires_openai_auth = false
`, { mode: 0o600 });
const hookFile = join(root, 'stop-once.mjs');
await writeFile(hookFile, `import {readFile,writeFile} from 'node:fs/promises';
let input='';for await(const chunk of process.stdin) input+=chunk;
const event=JSON.parse(input);
if(event.hook_event_name==='Stop') {
 const marker=${JSON.stringify(join(root, 'stopped-once'))};
 try {await readFile(marker);} catch {
  await writeFile(marker,'1');
  console.log(JSON.stringify({decision:'block',reason:${JSON.stringify(feedback)}}));
 }
}
`);
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
await writeFile(join(codexHome, 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command',
  command: quote(process.execPath) + ' ' + quote(hookFile) }] }] } }));
const socketPath = join(root, 'backend.sock');
const child = spawn(process.env.AGENTS_TEST_CODEX_BIN ?? 'codex', ['app-server', '--listen', 'unix://' + socketPath], {
  cwd: root, env: { PATH: process.env.PATH, CODEX_HOME: codexHome, HOME: root, LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '', spawnError: Error | undefined;
child.on('error', error => { spawnError = error; });
for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log = (log + String(chunk)).slice(-64000); });
let app: Awaited<ReturnType<typeof createNativeWorkbench>> | undefined, browser: Browser | undefined, page: BrowserPage | undefined;
let threadId = '', turnId = '';
const cliEvents: RpcMessage[] = [], browserRequests: { method: string; params: Record<string, unknown>; at: number; phase: unknown }[] = [];
const browserNotifications: unknown[] = [], checks: string[] = [], errors: string[] = [];
const report: Record<string, unknown> = { renderer: 'React source workspace', appReference: '26.1013.40934', checks, errors };
async function until(check: () => boolean, name: string) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (check()) return;
    if (spawnError || child.exitCode !== null) throw spawnError ?? new Error(log || 'Fixture CLI exited');
    await delay(100);
  }
  throw new Error('Timed out: ' + name);
}
async function capture(name: string) {
  if (!page || page.isClosed()) return;
  await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled', caret: 'hide' });
  await writeFile(join(output, name + '.aria.txt'), await page.locator('body').ariaSnapshot());
}
type Observation = { first: boolean; second: boolean; ordered: boolean; answers: string[] };
type MonitoredWindow = Window & { streamMonitor?: { observer: MutationObserver; enabled: boolean; states: Observation[];
  violations: Observation[]; seenFirst: boolean; seenSecond: boolean } };
async function startMonitor() {
  await page!.evaluate(({ first, secondPrefix }) => {
    const win = window as MonitoredWindow;
    win.streamMonitor?.observer.disconnect();
    const state = { observer: undefined as unknown as MutationObserver, enabled: true, states: [] as Observation[],
      violations: [] as Observation[], seenFirst: false, seenSecond: false };
    function observe() {
      if (!state.enabled) return;
      const answers = [...document.querySelectorAll('.yard-source-agent-message')].map(node => node.textContent ?? '');
      const a = answers.findIndex(text => text.includes(first)), b = answers.findIndex(text => text.includes(secondPrefix));
      const next = { first: a >= 0, second: b >= 0, ordered: a >= 0 && b > a, answers };
      if (state.seenFirst && !next.first || state.seenSecond && (!next.second || !next.ordered)) state.violations.push(next);
      state.seenFirst ||= next.first; state.seenSecond ||= next.second;
      if (JSON.stringify(state.states.at(-1)) !== JSON.stringify(next)) state.states.push(next);
    }
    state.observer = new MutationObserver(observe);
    state.observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    win.streamMonitor = state; observe();
  }, { first, secondPrefix });
}
async function saveMonitor(name: string) {
  const observed = await page!.evaluate(() => {
    const state = (window as MonitoredWindow).streamMonitor;
    return state ? { states: state.states, violations: state.violations, seenFirst: state.seenFirst, seenSecond: state.seenSecond } : null;
  });
  await writeFile(join(output, name + '.dom.json'), JSON.stringify(observed, null, 2));
  assert.ok(observed?.seenFirst && observed.seenSecond, name + ': both assistant blocks were observed');
  assert.deepEqual(observed.violations, [], name + ': observed assistant blocks must remain present and ordered');
}
async function assertAnswers(text: string) {
  const answers = page!.locator('.yard-source-agent-message');
  await answers.filter({ hasText: first }).waitFor({ timeout: 20000 });
  await answers.filter({ hasText: text }).waitFor({ timeout: 20000 });
  const texts = await answers.allTextContents();
  assert.equal(texts.filter(value => value.includes(first)).length, 1, 'first assistant block occurs once');
  assert.equal(texts.filter(value => value.includes(text)).length, 1, 'second assistant block occurs once');
  assert.equal(await page!.getByText(first, { exact: true }).count(), 1, 'Work does not duplicate a top-level answer');
  assert.ok(texts.findIndex(value => value.includes(first)) < texts.findIndex(value => value.includes(text)), 'assistant blocks keep chronological order');
  assert.equal(await answers.filter({ hasText: commentary }).count(), 0, 'commentary belongs to Work');
}
async function historySnapshot(name: string) {
  const summary = await app!.control.request<Page<TurnSummary>>('thread/turns/list', {
    threadId, itemsView: 'summary', limit: 5, sortDirection: 'desc',
  });
  const full = await app!.control.request<Page<TurnSummary>>('thread/turns/list', {
    threadId, itemsView: 'full', limit: 5, sortDirection: 'desc',
  });
  const items: ThreadItemSummary[] = [];
  let cursor: string | null = null;
  const seen = new Set<string>();
  do {
    const page: Page<{ turnId: string; item: ThreadItemSummary }> = await app!.control.request('thread/items/list', {
      threadId, turnId, cursor, limit: 100, sortDirection: 'asc',
    });
    items.push(...page.data.filter(entry => entry.turnId === turnId).map(entry => entry.item));
    cursor = page.nextCursor;
    if (cursor != null) { assert.ok(!seen.has(cursor)); seen.add(cursor); }
  } while (cursor != null);
  const snapshot = { summary, full, items };
  await writeFile(join(output, name + '.cli-history.json'), JSON.stringify(snapshot, null, 2));
  return snapshot;
}
function historyReads() { return browserRequests.filter(request => request.method === 'thread/turns/list' && request.params.threadId === threadId).length; }
async function focusRefresh() {
  const before = historyReads();
  await page!.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
  await until(() => historyReads() > before, 'browser focus history refresh');
}
async function assertColdHistory(name: string, requestOffset: number) {
  const last = page!.locator('.yard-source-agent-message').filter({ hasText: secondEnding });
  const work = page!.locator('button.yard-source-turn-activity-toggle').first();
  await last.waitFor({ timeout: 20000 });
  await work.waitFor();
  assert.equal(await last.count(), 1);
  assert.equal(await work.getAttribute('aria-expanded'), 'false', 'saved Work starts collapsed');
  await focusRefresh();
  await last.waitFor();
  // Let the mount/focus effects run before measuring deferred item reads.
  await page!.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const itemReads = () => browserRequests.slice(requestOffset).filter(request => request.method === 'thread/items/list' &&
    request.params.threadId === threadId && request.params.turnId === turnId);
  assert.deepEqual(itemReads(), [], 'cold summary keeps full activity lazy until Work opens');
  assert.equal(await page!.getByText(first, { exact: true }).isVisible(), false, 'earlier replies wait inside collapsed Work');
  await capture(name + '-collapsed');
  await work.click();
  const workBody = page!.locator('.yard-source-turn-activity-body');
  const earlier = workBody.getByText(first, { exact: true });
  await earlier.waitFor({ timeout: 20000 });
  await workBody.getByText(commentary, { exact: true }).waitFor();
  assert.equal(await earlier.count(), 1, 'the earlier saved answer occurs once in Work');
  assert.equal(await page!.getByText(first, { exact: true }).count(), 1, 'the saved answer is not duplicated elsewhere');
  assert.equal(await page!.locator('.yard-source-agent-message').filter({ hasText: first }).count(), 0);
  assert.equal(await last.count(), 1);
  assert.ok(itemReads().length > 0, 'expanding Work reads complete CLI activity');
  const ordered = () => page!.evaluate(({ first, second }) => {
    const a = [...document.querySelectorAll('.yard-source-turn-activity-body article')].find(node => node.textContent?.includes(first));
    const b = [...document.querySelectorAll('.yard-source-agent-message')].find(node => node.textContent?.includes(second));
    return !!a && !!b && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  }, { first, second: secondEnding });
  assert.ok(await ordered(), 'the earlier Work reply stays before the latest top-level answer');
  await focusRefresh();
  await earlier.waitFor();
  await capture(name + '-expanded');
  await work.click();
  await earlier.waitFor();
  await workBody.getByText(commentary, { exact: true }).waitFor({ state: 'hidden' });
  await last.waitFor();
  assert.equal(await work.getAttribute('aria-expanded'), 'false');
  assert.equal(await page!.getByText(first, { exact: true }).count(), 1, 'the loaded answer remains visible once after collapsing Work');
  assert.ok(await ordered(), 'the loaded earlier answer keeps its position while Work is collapsed');
  await capture(name + '-loaded-collapsed');
  const reads = itemReads().length;
  await work.click();
  await earlier.waitFor();
  await workBody.getByText(commentary, { exact: true }).waitFor();
  assert.equal(await page!.getByText(first, { exact: true }).count(), 1, 'reexpanding Work does not duplicate the persistent answer');
  assert.equal(itemReads().length, reads, 'reexpanding Work reuses its loaded activity');
  await work.click();
  await earlier.waitFor();
  await workBody.getByText(commentary, { exact: true }).waitFor({ state: 'hidden' });
  checks.push(name + ': cold history shows the last answer immediately; expanding Work lazily restores the earlier answer and commentary once, in order; collapsing hides commentary and preserves the earlier answer without duplication.');
}
try {
  if (process.env.AGENTS_TEST_MASKED_APP) {
    assert.deepEqual(await readdir(process.env.AGENTS_TEST_MASKED_APP), []);
    report.desktopInstallationUnavailable = true;
  }
  for (let attempt = 0; ; attempt++) {
    try { await access(socketPath); break; }
    catch { if (attempt >= 200 || spawnError || child.exitCode !== null) throw spawnError ?? new Error(log || 'CLI listener timed out'); await delay(100); }
  }
  app = await createNativeWorkbench({ port: 0, publicOrigin: '', dataDir, codexHome, workspace: root, socketPath, sourceWorkspace: true,
    hostCatalog: { hosts: [], projects: [], assignments: {} }, httpFetch: async () => new Response('Offline fixture', { status: 503 }) });
  assert.ok(app.control instanceof CodexConnection);
  report.cli = app.control.server?.userAgent;
  app.control.on('message', message => { cliEvents.push(message); });
  const listed = await app.control.request<{ data: { hooks: { key: string; currentHash: string }[] }[] }>('hooks/list', { cwds: [root] });
  const hooks = listed.data.flatMap(entry => entry.hooks);
  assert.equal(hooks.length, 1, 'the disposable Stop hook is available');
  await app.control.request('config/batchWrite', { reloadUserConfig: true, edits: hooks.map(hook => ({
    keyPath: 'hooks.state.' + JSON.stringify(hook.key) + '.trusted_hash', value: hook.currentHash, mergeStrategy: 'upsert',
  })) }, { mutating: true });
  const { thread } = await app.control.request<{ thread: ThreadSummary }>('thread/start', { cwd: root, historyMode: 'paginated' }, { mutating: true });
  threadId = thread.id;
  await app.control.request('thread/name/set', { threadId, name: 'Streamed messages fixture' }, { mutating: true });
  browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'),
    headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  // Below the inline Summary breakpoint, its closed popover cannot prefetch
  // activity on reload and interfere with the conversation's lazy-read check.
  page = await browser.newPage({ viewport: { width: 1100, height: 1000 }, locale: 'en-US' });
  await page.route(/\/assets\/(?:sites-end-resource-|inline-followup-markdown-|schema-181dc017779e).*\.js$/, route => route.abort());
  page.on('pageerror', error => errors.push(error.message));
  page.on('websocket', socket => {
    socket.on('framesent', frame => {
      const value = record(JSON.parse(String(frame.payload))), request = record(value.request);
      if (typeof request.method === 'string') browserRequests.push({ method: request.method, params: record(request.params), at: Date.now(), phase: report.phase });
    });
    socket.on('framereceived', frame => {
      const value = record(JSON.parse(String(frame.payload))), message = record(value.message);
      if (typeof message.method === 'string' && record(message.params).threadId === threadId) browserNotifications.push(message);
    });
  });
  await page.addLocatorHandler(page.getByRole('button', { name: /^(Continue with current model|继续使用当前模型)$/ }), button => button.click());
  const url = app.url + '/?initialRoute=' + encodeURIComponent('/local/' + threadId);
  report.phase = 'opening';
  await page.goto(url, { waitUntil: 'commit' });
  const editor = page.getByRole('textbox', { name: 'Work with Codex', exact: true });
  await editor.waitFor({ timeout: 30000 });
  await startMonitor();
  report.phase = 'streaming';
  await editor.fill(prompt);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await assertAnswers(secondPrefix);
  const suggestion = page.getByRole('button', { name: 'Continue the fixture', exact: true });
  assert.equal(await suggestion.count(), 0);
  await until(() => cliEvents.some(message => message.method === 'turn/started' && record(message.params).threadId === threadId), 'real CLI turn start');
  turnId = String(record(record(cliEvents.find(message => message.method === 'turn/started' && record(message.params).threadId === threadId)!.params).turn).id);
  assert.equal(provider.requests, 2, 'one Stop feedback produces a second model response');
  assert.ok(providerBodies[1]?.includes(feedback), 'the real CLI sends Stop feedback to the provider');
  checks.push('Browser submission produces two separate assistant blocks in one real CLI turn, with the second held mid-stream.');
  const active = await historySnapshot('active');
  assert.equal(active.summary.data.find(turn => turn.id === turnId)?.status, 'inProgress');
  await capture('active-two-blocks');
  report.phase = 'active-focus';
  await focusRefresh();
  await assertAnswers(secondPrefix);
  await capture('active-focus-recovered');
  checks.push('Focus and visibility recovery preserve the completed first block and the streaming second block.');
  report.phase = 'completion';
  releaseSecond();
  await assertAnswers(secondEnding);
  await until(() => cliEvents.some(message => message.method === 'turn/completed' && record(message.params).threadId === threadId), 'real CLI completion');
  await focusRefresh();
  await assertAnswers(secondEnding);
  await suggestion.waitFor();
  await saveMonitor('stream-through-completion');
  const completed = await historySnapshot('completed');
  assert.equal(completed.full.data.length, 1, 'both replies belong to a single CLI turn');
  assert.equal(completed.full.data[0]?.id, turnId);
  assert.equal(completed.full.data[0]?.status, 'completed');
  const fullAnswers = completed.items.filter(item => item.type === 'agentMessage' && item.phase !== 'commentary');
  assert.deepEqual(fullAnswers.map(item => item.text), [first, second], 'complete history preserves both answers in order');
  const completedNotifications = cliEvents.filter(message => message.method === 'turn/completed' && record(message.params).threadId === threadId);
  report.completionNotifications = completedNotifications;
  report.completedSummaryAgentMessages = completed.summary.data[0]?.items.filter(item => item.type === 'agentMessage');
  report.completedHistoryAgentMessages = completed.items.filter(item => item.type === 'agentMessage');
  checks.push('Both blocks remain present through completion and terminal focus refresh; complete CLI history contains both in order.');
  report.phase = 'work';
  const work = page.locator('.yard-source-turn-activity-toggle').first();
  await work.waitFor();
  if (await work.getAttribute('aria-expanded') !== 'true') await work.click();
  await page.getByText(commentary, { exact: true }).waitFor();
  await assertAnswers(secondEnding);
  await capture('completed-work-expanded');
  checks.push('Commentary is readable inside Work while both answer blocks remain separate.');
  report.phase = 'reenter';
  // Outputs/Sources have their own full-history index. Close Summary so this
  // assertion measures the conversation's lazy Work read in isolation.
  const summaryToggle = page.getByRole('button', { name: 'Summary', exact: true });
  if (await summaryToggle.getAttribute('aria-expanded') === 'true') await summaryToggle.click();
  await page.evaluate(() => { const state = (window as MonitoredWindow).streamMonitor; if (state) state.enabled = false; });
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page.locator('.yard-source-agent-message').first().waitFor({ state: 'hidden' });
  const beforeReentryReads = browserRequests.length;
  await page.locator('[data-app-action-sidebar-thread-id="local:' + threadId + '"]:visible').first().click();
  await assertColdHistory('completed-reentered', beforeReentryReads);
  const beforeReloadReads = browserRequests.length;
  report.phase = 'reload';
  await page.reload({ waitUntil: 'commit' });
  await assertColdHistory('completed-reloaded', beforeReloadReads);
  const reloadReads = browserRequests.slice(beforeReloadReads);
  assert.ok(reloadReads.some(request => request.method === 'thread/turns/list' && request.params.threadId === threadId), 'fresh renderer reads saved CLI history');
  await suggestion.press('Enter');
  assert.equal(await editor.innerText(), followupPrompt);
  assert.equal(provider.requests, 2, 'clicking a loaded follow-up does not start or steer a turn');
  assert.equal(browserRequests.filter(request => request.method === 'turn/start' || request.method === 'turn/steer').length, 1);
  checks.push('A follow-up from saved real CLI history prefills the same composer without sending; pinned App follow-up resources are blocked.');
  assert.deepEqual(errors, []);
  report.phase = 'complete';
  report.ok = true;
} catch (error) {
  report.ok = false; report.failure = String(error);
  await capture('failure').catch(() => {});
  throw error;
} finally {
  releaseSecond();
  report.threadId = threadId; report.turnId = turnId; report.modelRequests = provider.requests;
  await Promise.all([
    writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2)),
    writeFile(join(output, 'cli-events.json'), JSON.stringify(cliEvents.filter(message => record(message.params).threadId === threadId), null, 2)),
    writeFile(join(output, 'browser-requests.json'), JSON.stringify(browserRequests, null, 2)),
    writeFile(join(output, 'browser-notifications.json'), JSON.stringify(browserNotifications, null, 2)),
    writeFile(join(output, 'provider-requests.json'), JSON.stringify(providerBodies.map(body => JSON.parse(body)), null, 2)),
    writeFile(join(output, 'daemon.log'), log),
  ]);
  await browser?.close(); await app?.close();
  if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
  provider.server.closeAllConnections();
  await new Promise<void>(resolve => provider.server.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
  console.log(JSON.stringify({ ok: report.ok, cli: report.cli, checks, failure: report.failure, output }));
}
