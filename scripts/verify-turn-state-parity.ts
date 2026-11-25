// Build first; run with flock /tmp/agents-workbench-heavy.lock.
// Every request uses a disposable protocol peer, with no account or real daemon.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import type { ThreadItemSummary } from '../lib/codex-protocol.ts';
import { record } from '../src/native/protocol.ts';
import { createNativeWorkbench } from '../src/native/server.ts';
import { agentItem, createFakeCodex, fixtureThread, fixtureTurn } from '../test/fake-codex.ts';

const narrow = process.argv.includes('--narrow-dark');
const output = resolve(process.env.AGENTS_TURN_STATE_EVIDENCE ?? '.local/turn-state-parity' + (narrow ? '-narrow' : ''));
const root = await mkdtemp('/tmp/yard-turn-state-');
await mkdir(output, { recursive: true });
const fake = await createFakeCodex(root);
const threadId = '00000000-0000-4000-8000-000000000318';
const prompt = (id: string, text: string): ThreadItemSummary => ({ id, type: 'userMessage', content: [{ type: 'text', text, text_elements: [] }] });
let turn = fixtureTurn('initial-active', [prompt('initial-prompt', 'Synthetic turn state fixture')], 'inProgress');
const thread = fixtureThread(threadId, root, { name: 'Isolated turn state parity', status: { type: 'active', activeFlags: [] },
  path: join(root, threadId + '.jsonl'), turns: [turn] });
fake.threads.set(threadId, thread);
const collaborationMode = (mode: 'plan' | 'default') => ({ mode, settings: { model: 'fixture-model', reasoning_effort: 'high', developer_instructions: null } });
fake.threadModes.set(threadId, collaborationMode('plan'));
fake.handlers.set('initialize', () => ({ userAgent: 'codex-tui/0.169.1 (Linux)' }));
fake.handlers.set('getAuthStatus', () => ({ authMethod: 'apikey', authToken: null, requiresOpenaiAuth: false }));
fake.handlers.set('account/gatewayOAuth/read', () => ({ providerId: 'fixture', providerName: 'Fixture', required: false, status: null, error: null }));
fake.handlers.set('thread/resume', params => ({ ...fake.defaultResult('thread/resume', params), turnsBackwardsCursor: '0', itemsBackwardsCursor: '0' }));
// Public summaries can omit activity. Keep the plan only in the full saved
// read, so terminal refresh also exercises TurnStream's observed-state merge.
let omitPlanSummaries = true;
fake.handlers.set('thread/turns/list', params => {
  const turns = [...thread.turns].reverse(), offset = Number(params.cursor ?? 0), end = offset + Number(params.limit ?? 25);
  return { data: turns.slice(offset, end).map(saved => ({ ...saved,
    itemsView: params.itemsView ?? 'full', items: params.itemsView === 'notLoaded' ? [] : params.itemsView === 'summary' && omitPlanSummaries
      ? saved.items.filter(item => item.type === 'userMessage' || item.type === 'agentMessage') : saved.items,
  })), nextCursor: end < turns.length ? String(end) : null, backwardsCursor: String(offset) };
});
fake.handlers.set('thread/settings/update', params => {
  if (params.collaborationMode) {
    fake.threadModes.set(threadId, structuredClone(params.collaborationMode));
    fake.broadcast({ method: 'thread/settings/updated', params: { threadId, threadSettings: {
      model: 'fixture-model', reasoningEffort: 'high', collaborationMode: params.collaborationMode,
    } } });
  }
  return fake.defaultResult('thread/settings/update', params);
});
let failSend: 'known' | 'uncertain' | undefined;
fake.handlers.set('turn/start', params => {
  if (failSend) {
    const failure = failSend; failSend = undefined;
    throw Object.assign(new Error(failure === 'known' ? 'Fixture submission rejected' : 'Fixture submission result unknown'),
      { data: { uncertain: failure === 'uncertain' } });
  }
  const result = fake.defaultResult('turn/start', params);
  turn = thread.turns.at(-1)!;
  setImmediate(() => fake.broadcast({ method: 'turn/started', params: { threadId, turn } }));
  return result;
});
const app = await createNativeWorkbench({ port: 0, dataDir: join(root, 'data'), workspace: root, socketPath: fake.socketPath,
  codexHome: join(root, 'codex'), sourceWorkspace: true, hostCatalog: { hosts: [], projects: [], assignments: {} },
  httpFetch: async () => new Response('Offline fixture', { status: 503 }) });
const browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ??
  join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'), headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const context = await browser.newContext({ viewport: narrow ? { width: 390, height: 844 } : { width: 1440, height: 1100 },
  colorScheme: narrow ? 'dark' : 'light', reducedMotion: 'reduce', hasTouch: narrow, isMobile: narrow });
await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.url });
const page = await context.newPage();
page.setDefaultTimeout(10_000);
const checks: string[] = [], errors: string[] = [];
const report: Record<string, unknown> = { checks, errors, sourceWorkspace: true, reference: 'Codex App 26.1013.40934',
  backend: 'disposable protocol peer reporting CLI 0.169.1', realDaemonUsed: false, narrow };
page.on('pageerror', error => errors.push(error.message));
const transcript = page.getByRole('region', { name: 'Conversation', exact: true });
const controls = page.locator('[data-source-plan-implementation]');
function notify(method: string, params: Record<string, unknown> = {}) {
  fake.broadcast({ method, params: { threadId, turnId: turn.id, ...params } });
}
function finish(item: ThreadItemSummary) {
  turn.items.push(item);
  notify('item/started', { item }); notify('item/completed', { item });
}
function complete() {
  turn.status = 'completed'; thread.status = { type: 'idle' };
  notify('turn/completed', { turn }); notify('thread/status/changed', { status: thread.status });
}
async function snapshot(name: string) {
  await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled', caret: 'hide' });
  await writeFile(join(output, name + '.aria.txt'), await page.locator('body').ariaSnapshot());
}
async function openHookStats(turnId: string) {
  const more = transcript.locator('[data-message-navigation-turn=' + JSON.stringify(turnId) + ']')
    .getByRole('button', { name: 'More actions', exact: true }).last();
  await more.click();
  await page.getByRole('menuitem', { name: 'Hook stats', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Hook stats', exact: true });
  await dialog.waitFor();
  const bounds = (await dialog.boundingBox())!, viewport = page.viewportSize()!;
  assert.ok(Math.abs(bounds.x + bounds.width / 2 - viewport.width / 2) <= 1, 'Hook stats is centered');
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= viewport.height, 'Hook stats fits the viewport');
  return { more, dialog };
}
async function offerPlan(id: string) {
  turn = fixtureTurn(id, [prompt(id + '-prompt', 'Plan fixture: ' + id)], 'inProgress');
  thread.turns.push(turn); thread.status = { type: 'active', activeFlags: [] };
  fake.threadModes.set(threadId, collaborationMode('plan'));
  fake.broadcast({ method: 'thread/settings/updated', params: { threadId, threadSettings: {
    model: 'fixture-model', effort: 'high', collaborationMode: collaborationMode('plan'),
  } } });
  notify('turn/started', { turn });
  finish({ id: id + '-plan', type: 'plan', text: '# ' + id + '\n\nUse the isolated fixture directory.' });
  complete();
  await controls.getByRole('button', { name: 'Yes, implement this plan', exact: true }).waitFor();
}
async function checkApproval(id: string, params: Record<string, unknown>, label: string, expected: unknown) {
  fake.broadcast({ id, method: 'item/commandExecution/requestApproval', params: { threadId, turnId: turn.id,
    itemId: id + '-command', startedAtMs: Date.now(), environmentId: null, cwd: root, ...params } });
  const card = page.locator('[data-source-command-approval]');
  await card.getByRole('button', { name: 'Approval options', exact: true }).click();
  await page.getByRole('menu', { name: 'Approval options', exact: true }).getByRole('menuitem', { name: label, exact: true }).click();
  const reply = await fake.waitFor(message => message.id === id && message.method === undefined);
  assert.deepEqual(record(reply.result).decision, expected);
  fake.broadcast({ method: 'serverRequest/resolved', params: { threadId, requestId: id } });
  await card.waitFor({ state: 'hidden' });
}
try {
  await page.goto(app.url + '/?initialRoute=' + encodeURIComponent('/local/' + threadId), { waitUntil: 'commit' });
  await transcript.getByText('Synthetic turn state fixture', { exact: true }).waitFor({ timeout: 30_000 });
  const sidebar = page.locator('[data-app-shell-sidebar-trigger][aria-expanded="true"]:visible').first();
  if (narrow && await sidebar.isVisible()) await sidebar.click();
  notify('turn/plan/updated', { explanation: 'Fixture progress explanation', plan: [
    { step: 'Read the fixture', status: 'completed' }, { step: 'Build the fixture', status: 'inProgress' }, { step: 'Check the fixture', status: 'pending' },
  ] });
  const progress = page.getByText('Step 2 / 3', { exact: true });
  await progress.waitFor();
  if (narrow) await progress.tap(); else await progress.hover();
  const steps = page.getByRole('region', { name: 'Plan progress', exact: true });
  await steps.getByText('Build the fixture', { exact: true }).waitFor();
  assert.equal(await steps.locator('li[data-status="completed"]').count(), 1);
  assert.equal(await steps.locator('li[data-status="inProgress"]').count(), 1);
  assert.equal(await steps.locator('li[data-status="pending"]').count(), 1);
  await snapshot('plan-progress');
  await page.mouse.move(2, 2); await progress.press('Tab');
  checks.push('Structured plan progress exposes completed, active and pending steps above the composer');

  const compaction = { id: 'compaction-fixture', type: 'contextCompaction' };
  notify('item/started', { item: compaction, startedAtMs: Date.now() });
  await transcript.getByText('Compacting context', { exact: true }).waitFor();
  await snapshot('compacting');
  turn.items.push(compaction); notify('item/completed', { item: compaction });
  await transcript.getByText('Context automatically compacted', { exact: true }).waitFor();
  checks.push('Compaction distinguishes its active and completed lifecycle');

  const exec = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['printf'] } };
  await checkApproval('exec-amendment', { command: 'printf fixture', proposedExecpolicyAmendment: ['printf'],
    availableDecisions: ['accept', exec, 'decline'] }, 'Allow similar commands', exec);
  const network = { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'fixture.test', action: 'allow' } } };
  await checkApproval('network-amendment', { command: null, networkApprovalContext: { host: 'fixture.test', protocol: 'https' },
    proposedNetworkPolicyAmendments: [{ host: 'fixture.test', action: 'allow' }], availableDecisions: ['accept', network, 'decline'] },
  'Allow connections to fixture.test', network);
  checks.push('Command-prefix and network policy menu actions return the exact offered decision objects');

  const hook = { id: 'tool-hook', eventName: 'preToolUse', source: 'project', status: 'running', entries: [], completedAt: null };
  notify('hook/started', { run: hook });
  notify('hook/completed', { run: { ...hook, status: 'blocked', completedAt: 10,
    entries: [{ kind: 'error', text: 'Fixture hook blocked this command.' }, { kind: 'context', text: 'MODEL_ONLY_HOOK_CONTEXT' }] } });
  notify('hook/completed', { run: { ...hook, id: 'failed-hook', status: 'failed', completedAt: 11 } });
  notify('hook/completed', { run: { ...hook, id: 'stopped-hook', status: 'stopped', completedAt: 12 } });
  notify('hook/completed', { run: { ...hook, id: 'completed-hook', source: 'cloudManagedConfig', status: 'completed', completedAt: 13,
    entries: [{ kind: 'warning', text: 'Fixture informational hook output.' }] } });
  notify('hook/started', { run: { ...hook, id: 'cleanup-hook', eventName: 'stop' } });
  notify('hook/completed', { run: { ...hook, id: 'stop-hook', eventName: 'stop', status: 'completed', completedAt: 20,
    entries: [{ kind: 'feedback', text: 'Fixture hook feedback is visible.' }] } });
  await transcript.locator('.yard-source-hook-feedback').getByText('Fixture hook feedback is visible.', { exact: true }).waitFor();
  assert.equal(await transcript.locator('[data-source-hook-results]').count(), 0);
  assert.equal(await transcript.getByText(/^(Running hooks|\d+ hooks? ran)$/).count(), 0);
  assert.equal(await transcript.getByRole('button', { name: 'More actions', exact: true }).count(), 0,
    'A completed Hook cannot publish statistics while its turn is still active');
  assert.equal(await page.getByText('Fixture hook blocked this command.', { exact: true }).count(), 0);
  assert.equal(await page.getByText('MODEL_ONLY_HOOK_CONTEXT', { exact: true }).count(), 0);
  notify('model/rerouted', { fromModel: 'fixture-from', toModel: 'HIDDEN_OTHER_REROUTE', reason: 'other' });
  notify('model/rerouted', { fromModel: 'fixture-from', toModel: 'fixture-safe', reason: 'highRiskCyberActivity' });
  await transcript.locator('[data-source-model-rerouted]').filter({ hasText: 'fixture-safe' }).waitFor();
  assert.equal(await page.getByText('HIDDEN_OTHER_REROUTE', { exact: false }).count(), 0);
  checks.push('Active turns have no inline Hook statistics; Stop feedback remains visible and reroute notices use the confirmed reason');

  const review = { reviewId: 'approved-review', targetItemId: 'fixture-command', startedAtMs: Date.now(),
    action: { type: 'command', source: 'unifiedExec', command: 'printf fixture', cwd: root },
    review: { status: 'inProgress', riskLevel: null, userAuthorization: null, rationale: null } };
  notify('item/guardianApprovalReview/started', review);
  await transcript.getByText('Reviewing approval', { exact: true }).waitFor();
  notify('item/guardianApprovalReview/completed', { ...review, completedAtMs: Date.now(), review: { ...review.review, status: 'approved' } });
  await transcript.getByText('Reviewing approval', { exact: true }).waitFor({ state: 'hidden' });
  notify('item/autoApprovalReview/completed', { ...review, reviewId: 'denied-review', completedAtMs: Date.now(),
    review: { ...review.review, status: 'denied', rationale: 'Fixture action was not requested.' } });
  await transcript.getByText('Automatic approval review rejected this action', { exact: true }).waitFor();
  await transcript.getByText('Fixture action was not requested.', { exact: true }).waitFor();
  await snapshot('hook-review-reroute');
  checks.push('Actual review events show progress and denial rationale; approved reviews disappear from Work');

  const planText = '# Visible proposed plan\n\nBuild only inside the fixture directory.';
  finish({ id: 'initial-plan', type: 'plan', text: planText }); complete();
  const card = transcript.getByRole('article', { name: 'Plan', exact: true }).last();
  await card.getByText('Visible proposed plan', { exact: true }).waitFor();
  const { more: hookMore, dialog: hookStats } = await openHookStats(turn.id);
  assert.deepEqual(await hookStats.locator('dd').allTextContents(), ['5', '1', '1']);
  assert.equal(await hookStats.locator('details').count(), 5, 'Unfinished cleanup is excluded');
  await hookStats.locator('[data-status="blocked"] summary').click();
  await hookStats.getByText('Fixture hook blocked this command.', { exact: true }).waitFor();
  await hookStats.locator('[data-status="failed"] summary').click();
  await hookStats.getByText('The hook did not provide error details', { exact: true }).waitFor();
  await hookStats.locator('[data-status="stopped"] summary').click();
  await hookStats.getByText('The hook did not provide a stop reason', { exact: true }).waitFor();
  await hookStats.locator('[data-status="completed"]').filter({ hasText: 'Admin' }).locator('summary').click();
  await hookStats.getByText('Message', { exact: true }).waitFor();
  await hookStats.getByText('Fixture informational hook output.', { exact: true }).waitFor();
  assert.equal(await page.getByText('MODEL_ONLY_HOOK_CONTEXT', { exact: true }).count(), 0);
  await snapshot('hook-stats');
  notify('hook/completed', { run: { ...hook, id: 'cleanup-hook', eventName: 'stop', status: 'completed', completedAt: 21 } });
  await page.waitForFunction(() => document.querySelector('[data-source-hook-stats] dd')?.textContent === '6');
  notify('hook/completed', { run: { ...hook, id: 'cleanup-hook', eventName: 'stop', status: 'completed', completedAt: 21 } });
  await page.keyboard.press('Escape');
  await hookStats.waitFor({ state: 'hidden' });
  await page.waitForFunction(button => document.activeElement === button, await hookMore.elementHandle());
  checks.push('Completed turns without a reply expose Hook stats from More actions: finished-only counts, all four outcomes, output labels, hidden context and late cleanup');
  assert.equal(await card.getAttribute('data-message-navigation-id'), JSON.stringify([turn.id, 'initial-plan']));
  const summaryButton = page.getByRole('button', { name: 'Summary', exact: true });
  const summary = page.getByRole('complementary', { name: 'Conversation summary', exact: true });
  if (await summaryButton.getAttribute('aria-expanded') !== 'true') await summaryButton.click();
  const index = summary.getByRole('navigation', { name: 'Plan navigation', exact: true });
  await index.getByRole('heading', { name: 'Plan', exact: true }).waitFor();
  await index.getByRole('button', { name: 'Go to plan: Visible proposed plan', exact: true }).click();
  await snapshot('plan-summary-index');
  await summaryButton.click(); await summary.waitFor({ state: 'hidden' });
  await summaryButton.click();
  await index.getByRole('button', { name: 'Go to plan: Visible proposed plan', exact: true }).waitFor();
  assert.equal(await page.getByRole('navigation', { name: 'Plan navigation', exact: true }).count(), 1);
  if (narrow) { await summaryButton.click(); await summary.waitFor({ state: 'hidden' }); }
  checks.push('The Plan index shares the Summary card, survives closing and reopening, and uses the shared navigation anchor');
  await controls.getByText('Implement this plan?', { exact: true }).waitFor();
  await card.getByRole('button', { name: 'Copy plan', exact: true }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), planText);
  const downloading = page.waitForEvent('download');
  await card.getByRole('button', { name: 'Download plan', exact: true }).click();
  const download = await downloading;
  assert.equal(download.suggestedFilename(), 'plan.md');
  assert.equal(await readFile((await download.path())!, 'utf8'), planText);
  await card.getByRole('button', { name: 'Expand plan', exact: true }).click();
  const expandedPlan = page.getByRole('dialog', { name: 'Expanded plan', exact: true });
  await expandedPlan.getByRole('heading', { name: 'Visible proposed plan', exact: true }).waitFor();
  await expandedPlan.getByRole('button', { name: 'Close plan', exact: true }).click();
  await expandedPlan.waitFor({ state: 'hidden' });
  await snapshot('completed-plan');
  const implementation = controls.getByRole('button', { name: 'Yes, implement this plan', exact: true });
  failSend = 'known';
  await implementation.click();
  await controls.getByText('Fixture submission rejected', { exact: true }).waitFor();
  assert.equal(await implementation.isEnabled(), true);
  const beforeImplement = fake.calls('turn/start').length;
  await implementation.evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
  const implemented = (await fake.waitForCall('turn/start', beforeImplement + 1))!;
  assert.equal(fake.calls('turn/start').length, beforeImplement + 1);
  assert.equal(implemented.params.turnTrigger, 'plan_implementation');
  assert.equal(record(implemented.params.collaborationMode).mode, 'default');
  assert.equal(record(record(implemented.params.collaborationMode).settings).model, 'fixture-model');
  assert.ok(JSON.stringify(implemented.params.input).includes(planText.replaceAll('\n', '\\n')));
  await controls.waitFor({ state: 'hidden' });
  finish({ ...agentItem('implemented-answer', 'Implementation fixture completed.'), phase: 'final_answer' }); complete();
  notify('hook/completed', { run: { ...hook, id: 'reply-hook', status: 'completed', completedAt: 22 } });
  const { dialog: replyHookStats } = await openHookStats(turn.id);
  assert.deepEqual(await replyHookStats.locator('dd').allTextContents(), ['1', '0', '0']);
  await replyHookStats.getByRole('button', { name: 'Close', exact: true }).click();
  await replyHookStats.waitFor({ state: 'hidden' });
  checks.push('A completed assistant reply shares its existing More actions menu with Hook stats');
  checks.push('Completed plans have copy, Markdown download and expanded-view actions; implementation retries known failure and starts once with default mode atomically');

  await offerPlan('feedback-plan');
  await controls.getByRole('textbox', { name: 'Plan feedback', exact: true }).fill('Use a smaller fixture.');
  const beforeFeedback = fake.calls('turn/start').length;
  await controls.getByRole('button', { name: 'Send feedback', exact: true }).click();
  const feedback = (await fake.waitForCall('turn/start', beforeFeedback + 1))!;
  assert.equal(feedback.params.turnTrigger, 'plan_feedback');
  assert.ok(JSON.stringify(feedback.params.input).includes('Use a smaller fixture.'));
  assert.equal(record(feedback.params.collaborationMode ?? fake.threadModes.get(threadId)).mode, 'plan');
  await controls.waitFor({ state: 'hidden' });
  finish({ ...agentItem('feedback-answer', 'Feedback fixture completed.'), phase: 'final_answer' }); complete();
  await offerPlan('dismiss-plan');
  const beforeDismiss = fake.calls('turn/start').length;
  await controls.getByRole('button', { name: 'Dismiss plan', exact: true }).click();
  await controls.waitFor({ state: 'hidden' });
  assert.equal(fake.calls('turn/start').length, beforeDismiss);
  assert.equal(record(fake.calls('thread/settings/update').at(-1)?.params.collaborationMode).mode, 'default');
  checks.push('Plan feedback retains plan mode; dismiss changes the next mode without sending');

  notify('hook/completed', { turnId: null, run: { ...hook, id: 'admission-hook', eventName: 'userPromptSubmit', status: 'blocked', completedAt: 30,
    entries: [{ kind: 'feedback', text: 'Fixture admission feedback.' }] } });
  await transcript.getByText('Hook blocked this prompt', { exact: true }).waitFor();
  await transcript.getByText('Fixture admission feedback.', { exact: true }).waitFor();
  checks.push('A Hook with no allocated turn ID retains its blocking feedback');

  await offerPlan('uncertain-plan');
  failSend = 'uncertain';
  const beforeUnknown = fake.calls('turn/start').length;
  await controls.getByRole('button', { name: 'Yes, implement this plan', exact: true }).click();
  await page.getByText('Delivery is unknown. Check the conversation before sending again.', { exact: true }).waitFor();
  const submitButtons = controls.getByRole('button');
  for (const button of await submitButtons.all()) assert.equal(await button.isDisabled(), true);
  await submitButtons.evaluateAll(buttons => buttons.forEach(button => (button as HTMLButtonElement).click()));
  assert.equal(fake.calls('turn/start').length, beforeUnknown + 1);
  await snapshot('uncertain-submission');
  checks.push('Unknown delivery locks every plan action and cannot create a duplicate turn');

  // A matching canonical receipt resolves the held implementation without a
  // second request. The following proposal then exercises feedback separately.
  fake.defaultResult('turn/start', fake.calls('turn/start').at(-1)!.params);
  turn = thread.turns.at(-1)!;
  notify('turn/started', { turn });
  finish({ ...agentItem('unknown-recovered-answer', 'Unknown implementation was received.'), phase: 'final_answer' }); complete();
  await controls.waitFor({ state: 'hidden' });
  await offerPlan('uncertain-feedback-plan');
  const feedbackText = 'Keep the feedback pending until its canonical receipt.';
  await controls.getByRole('textbox', { name: 'Plan feedback', exact: true }).fill(feedbackText);
  failSend = 'uncertain';
  const beforeUnknownFeedback = fake.calls('turn/start').length;
  await controls.getByRole('button', { name: 'Send feedback', exact: true }).click();
  await controls.getByText('Delivery is unknown. Check the conversation before sending again.', { exact: true }).waitFor();
  assert.equal(fake.calls('turn/start').at(-1)?.params.turnTrigger, 'plan_feedback');
  await controls.getByRole('textbox', { name: 'Plan feedback', exact: true }).waitFor();
  assert.equal(await controls.getByRole('textbox', { name: 'Plan feedback', exact: true }).inputValue(), feedbackText);
  omitPlanSummaries = false;
  await page.reload({ waitUntil: 'commit' });
  if (narrow) {
    const sidebar = page.locator('[data-app-shell-sidebar-trigger][aria-expanded="true"]:visible').first();
    if (await sidebar.isVisible()) await sidebar.click();
  }
  await controls.getByText('Delivery is unknown. Check the conversation before sending again.', { exact: true }).waitFor();
  await transcript.getByText(feedbackText, { exact: true }).waitFor();
  for (const button of await controls.getByRole('button').all()) assert.equal(await button.isDisabled(), true);
  await controls.getByRole('button').evaluateAll(buttons => buttons.forEach(button => (button as HTMLButtonElement).click()));
  assert.equal(fake.calls('turn/start').length, beforeUnknownFeedback + 1);
  await snapshot('uncertain-feedback-reloaded');
  checks.push('A canonical receipt clears unknown implementation delivery; unknown feedback and its send lock survive a full reload');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
  assert.equal(overflow, false, 'State panels fit the viewport.');
  assert.deepEqual(errors, []);
  report.ok = true;
} catch (error) {
  report.ok = false; report.failure = String(error); process.exitCode = 1;
  report.navigation = await page.evaluate(() => ({
    slots: Array.from(document.querySelectorAll<HTMLElement>('[data-plan-navigation-scope]')).map(node => node.dataset.planNavigationScope),
    anchors: Array.from(document.querySelectorAll<HTMLElement>('[data-source-plan-card]')).map(node => node.dataset.messageNavigationId),
    planIndexes: document.querySelectorAll('.yard-source-plan-navigation').length,
  })).catch(() => null);
  await snapshot('failure').catch(() => {});
} finally {
  report.turnStartCalls = fake.calls('turn/start').map(message => message.params);
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  await browser.close(); await app.close(); await fake.close(); await rm(root, { recursive: true, force: true });
  console.log(JSON.stringify(report, null, 2));
}
