import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createNativeWorkbench } from '../src/native/server.ts';
import { chromium } from 'playwright-core';
import { createFakeCodex, fixtureThread, fixtureTurn, agentItem } from '../test/fake-codex.ts';
import { fileDaemonFixture } from '../test/file-daemon-fixture.ts';
const out = resolve('.local/ui-parity-items');
await mkdir(out, { recursive: true });
const root = await mkdtemp('/tmp/yard-parity-audit-');
const parentId = '00000000-0000-4000-8000-000000001523';
const doc = join(root, 'report.md');
await writeFile(doc, '# Synthetic report\n\nA file from an earlier turn.');
const user = (id: string, text: string) => ({ id, type: 'userMessage', content: [{ type: 'text', text, text_elements: [] }] });
const turns = Array.from({ length: 12 }, (_, i) => fixtureTurn('history-' + i, [user('prompt-' + i, 'Question ' + i),
  { ...agentItem('answer-' + i, i === 0 ? 'Original file: [Report](' + doc + ')' : 'Answer ' + i), phase: 'final_answer' }]));
const parent = fixtureThread(parentId, root, { name: 'UI parity audit', turns, path: join(root, 'parent.jsonl') });
const fake = await createFakeCodex(root);
fake.handlers.set('thread/inject_items', () => ({}));
fake.threads.set(parentId, parent);
fake.handlers.set('initialize', () => ({ userAgent: 'codex-tui/0.169.1 (Linux)' }));
fake.handlers.set('getAuthStatus', () => ({ authMethod: 'apikey', authToken: null, requiresOpenaiAuth: false }));
fake.handlers.set('account/read', () => ({ account: { type: 'apiKey' }, requiresOpenaiAuth: false }));
fake.handlers.set('account/gatewayOAuth/read', () => ({ providerId: 'fixture', providerName: 'Fixture', required: false, status: null, error: null }));
fake.handlers.set('thread/resume', p => ({ ...fake.defaultResult('thread/resume', p) as object, turnsBackwardsCursor: '0', itemsBackwardsCursor: '0' }));
const files = fileDaemonFixture();
for (const method of ['fs/getMetadata', 'fs/readFile', 'fs/readDirectory']) fake.handlers.set(method, p => files(method, p));
fake.handlers.set('thread/turns/list', params => {
  const descending = (fake.threads.get(String(params.threadId))?.turns ?? []).slice().reverse();
  const start = params.cursor == null ? 0 : Number(params.cursor);
  const limit = Number(params.limit || 2), end = Math.min(descending.length, start + limit);
  return { data: descending.slice(start, end).map(turn => ({ ...turn, itemsView: params.itemsView ?? 'full',
    items: params.itemsView === 'notLoaded' ? [] : params.itemsView === 'summary' ? turn.items.filter(item =>
      item.type === 'userMessage' || item.type === 'agentMessage' && item.phase !== 'commentary') : turn.items })),
    nextCursor: end < descending.length ? String(end) : null, backwardsCursor: String(start) };
});
let releaseStart!: () => void;
const startGate = new Promise<void>(r => { releaseStart = r; });
let pendingUser: any, newThread: any, newTurn: any;
let rejectNextSidechat = false;
let nextSidechatGate: Promise<void> | undefined, releaseSidechat = () => {};
let unknownNextSidechat = false, unknownNextFork = false;
function holdSidechat() { nextSidechatGate = new Promise<void>(resolve => { releaseSidechat = resolve; }); }
fake.handlers.set('turn/start', async params => {
  if (rejectNextSidechat && fake.threads.get(String(params.threadId))?.attachedToThreadId) {
    rejectNextSidechat = false; throw Object.assign(new Error('Fixture rejected first send; retry is safe'), { code: -32600 });
  }
  const result = fake.defaultResult('turn/start', params) as any;
  newThread = fake.threads.get(String(params.threadId))!;
  newTurn = newThread.turns.at(-1)!;
  pendingUser = newTurn.items[0]; newTurn.items = [];
  fake.broadcast({ method: 'turn/started', params: { threadId: newThread.id, turn: { ...newTurn, items: [] } } });
  await startGate;
  const gate = nextSidechatGate; nextSidechatGate = undefined;
  if (gate) await gate;
  if (unknownNextSidechat && newThread.attachedToThreadId) {
    unknownNextSidechat = false;
    throw Object.assign(new Error('Fixture delivery result unknown'), { data: { uncertain: true } });
  }
  return { ...result, turn: { ...newTurn, items: [] } };
});
fake.handlers.set('thread/fork', params => {
  if (unknownNextFork) {
    unknownNextFork = false;
    throw Object.assign(new Error('Fixture creation result unknown'), { data: { uncertain: true } });
  }
  const result = fake.defaultResult('thread/fork', params) as any;
  const child = fake.threads.get(result.thread.id)!;
  child.attachedToThreadId = params.attachToSource ? params.threadId : null;
  child.ephemeral = params.ephemeral === true;
  child.turns = []; child.name = fake.threads.get(String(params.threadId))!.name;
  return { ...result, thread: { ...child, turns: [] } };
});
const app = await createNativeWorkbench({ port: 0, dataDir: join(root, 'data'), workspace: root,
  socketPath: fake.socketPath, codexHome: join(root, 'codex'), sourceWorkspace: true,
  hostCatalog: { hosts: [], projects: [], assignments: {} }, httpFetch: async () => new Response('Offline fixture', { status: 503 }) });
const browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'),
  headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'no-preference' });
page.setDefaultTimeout(10_000);
const errors: string[] = [], report: Record<string, any> = { fixture: 'disposable fake daemon; no real user state' };
page.on('pageerror', e => errors.push(e.message));
async function navigate(id: string) { await page.evaluate(id => window.postMessage({ type: 'navigate-to-route', path: '/local/' + id }, location.origin), id); }
async function capture(name: string) {
  await page.screenshot({ path: join(out, name + '.png'), animations: 'disabled' });
  await writeFile(join(out, name + '.aria.txt'), await page.locator('body').ariaSnapshot());
}
async function panelFrames(action: () => Promise<void>) {
  await page.evaluate(() => {
    (window as any).panelFrames = [];
    let n = 0;
    const frame = () => {
      const node = document.querySelector<HTMLElement>('.yard-source-sidechat');
      const main = document.querySelector<HTMLElement>('.yard-source-main');
      const s = node && getComputedStyle(node);
      (window as any).panelFrames.push({ time: performance.now(), hidden: node?.hidden ?? true,
        width: node?.getBoundingClientRect().width ?? 0, x: node?.getBoundingClientRect().x ?? 0,
        mainWidth: main?.getBoundingClientRect().width, animation: s?.animationName, duration: s?.transitionDuration,
        transform: s?.transform, animations: node?.getAnimations({ subtree: false }).length ?? 0 });
      if (++n < 32) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  await action(); await page.waitForTimeout(600);
  return page.evaluate(() => (window as any).panelFrames);
}
try {
  await page.goto(app.url, { waitUntil: 'commit' });
  const editor = page.getByRole('textbox', { name: /^(Work with Codex|Do anything)$/ }).first();
  await editor.waitFor({ timeout: 40_000 });
  const prompt = 'New conversation prompt remains visible';
  await editor.fill(prompt); await editor.press('Enter'); await fake.waitForCall('turn/start');
  const transcript = page.getByRole('region', { name: 'Conversation', exact: true });
  await transcript.locator('[data-preparing-message]').getByText(prompt, { exact: true }).waitFor();
  await editor.fill('HOME_NEXT_DRAFT_DURING_SEND');
  releaseStart(); await page.waitForURL(url => decodeURIComponent(url.href).includes('/local/' + newThread.id));
  await transcript.locator('.yard-source-thinking').waitFor();
  assert.equal(await page.locator('.yard-source-main').getByRole('textbox', { name: 'Work with Codex', exact: true }).innerText(), 'HOME_NEXT_DRAFT_DURING_SEND');
  assert.equal(await transcript.getByText(prompt, { exact: true }).count(), 1);
  await capture('01-home-prompt-kept-during-thinking');
  newTurn.items.push(pendingUser);
  fake.broadcast({ method: 'item/completed', params: { threadId: newThread.id, turnId: newTurn.id, item: pendingUser } });
  await page.waitForFunction(() => !document.querySelector('[data-preparing-message]'));
  assert.equal(await transcript.getByText(prompt, { exact: true }).count(), 1);
  newTurn.status = 'completed'; newThread.status = { type: 'idle' };
  fake.broadcast({ method: 'turn/completed', params: { threadId: newThread.id, turn: newTurn } });
  report.newConversation = 'prompt stayed visible across empty turn receipt; canonical receipt deduplicated';
  const homeId = newThread.id;
  await navigate(parentId); await transcript.getByText('Answer 11', { exact: true }).waitFor();
  const summary = page.getByRole('complementary', { name: 'Conversation summary', exact: true });
  await summary.getByRole('button', { name: 'report.md', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Go to message 1', exact: true }).click();
  await transcript.getByRole('button', { name: 'Report', exact: true }).waitFor();
  assert.equal(await summary.getByRole('button', { name: 'report.md', exact: true }).count(), 1);
  await page.reload({ waitUntil: 'commit' });
  await summary.getByRole('button', { name: 'report.md', exact: true }).waitFor();
  report.summary = 'old output discovered without transcript pagination; kept after navigation and refresh';
  const main = page.locator('.yard-source-main');
  const mainEditor = main.getByRole('textbox', { name: 'Work with Codex', exact: true, includeHidden: true });
  await mainEditor.fill('MAIN_DRAFT_SURVIVES_TABS');
  await summary.getByRole('button', { name: 'report.md', exact: true }).click();
  const pane = page.getByRole('complementary', { name: 'Output preview', exact: true });
  await pane.getByRole('heading', { name: 'Synthetic report', exact: true }).waitFor();
  await pane.getByRole('button', { name: 'Enter full screen', exact: true }).click();
  const mainTab = pane.getByRole('tab', { name: parent.name!, exact: true });
  await mainTab.waitFor(); assert.equal(await mainEditor.isVisible(), true);
  assert.equal(await mainEditor.innerText(), 'MAIN_DRAFT_SURVIVES_TABS');
  assert.equal(await mainEditor.evaluate(e => e.closest('[inert]') !== null), false);
  await mainTab.click(); assert.equal(await transcript.isVisible(), true);
  assert.equal(await mainEditor.innerText(), 'MAIN_DRAFT_SURVIVES_TABS');
  await mainTab.press('ArrowRight');
  assert.equal(await pane.getByRole('tab', { name: 'report.md', exact: true }).getAttribute('aria-selected'), 'true');
  assert.equal(await transcript.isVisible(), false); assert.equal(await mainEditor.isVisible(), true);
  await capture('02-full-file-main-tab-and-composer');
  await pane.getByRole('button', { name: 'Exit full screen', exact: true }).click();
  await page.getByRole('button', { name: 'Close report.md tab', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.yard-source-sidechat')?.getAnimations().length);
  report.fullWidth = 'main tab and keyboard navigation reuse the original transcript and draft; full file retains composer';
  report.motion = { open: await panelFrames(() => page.getByRole('button', { name: 'Open right sidebar', exact: true }).click()),
    close: await panelFrames(() => page.getByRole('button', { name: 'Close right sidebar', exact: true }).click()) };
  for (const key of ['open', 'close']) {
    assert.ok(new Set(report.motion[key].map((frame: any) => frame.x)).size >= 3, key + ' has intermediate positions');
    assert.ok(new Set(report.motion[key].map((frame: any) => frame.mainWidth)).size >= 3, key + ' coordinates main width');
  }
  await page.getByRole('button', { name: 'Open right sidebar', exact: true }).click();
  await page.getByRole('button', { name: 'Close right sidebar', exact: true }).click();
  await page.getByRole('button', { name: 'Open right sidebar', exact: true }).click();
  await page.waitForFunction(() => {
    const node = document.querySelector<HTMLElement>('.yard-source-sidechat');
    return node?.dataset.panelOpen === 'true' && !node.getAnimations().length && !node.inert;
  });
  const forksBefore = fake.calls('thread/fork').length;
  await page.getByRole('button', { name: 'Side chat', exact: true }).click();
  const side = page.getByRole('complementary', { name: 'Side chat', exact: true });
  await side.getByRole('textbox', { name: 'Work with Codex', exact: true }).waitFor();
  assert.equal(fake.calls('thread/fork').length, forksBefore);
  await side.getByRole('button', { name: 'Enter full screen', exact: true }).click();
  assert.equal(await mainEditor.isVisible(), false);
  await side.getByRole('textbox', { name: 'Work with Codex', exact: true }).focus();
  await page.keyboard.press('Control+1');
  assert.equal(await side.getByRole('tab', { name: parent.name!, exact: true }).evaluate(e => document.activeElement === e), true);
  assert.equal(await mainEditor.innerText(), 'MAIN_DRAFT_SURVIVES_TABS');
  await side.getByRole('tab', { name: 'Side chat', exact: true }).click();
  await side.getByRole('button', { name: 'Exit full screen', exact: true }).click();
  await side.getByRole('button', { name: 'Close Side chat tab', exact: true }).click();
  assert.equal(fake.calls('thread/fork').length, forksBefore);
  await page.reload({ waitUntil: 'commit' }); await transcript.getByText('Answer 11', { exact: true }).waitFor();
  assert.equal(await page.locator('[data-attached-thread-id]').count(), 0);
  await page.getByRole('button', { name: 'Open right sidebar', exact: true }).click();
  await page.getByRole('button', { name: 'Side chat', exact: true }).click();
  const sideEditor = side.getByRole('textbox', { name: 'Work with Codex', exact: true });
  await sideEditor.fill('FIRST_SIDECHAT_MESSAGE'); rejectNextSidechat = true; await sideEditor.press('Enter');
  await side.getByRole('alert').filter({ hasText: 'Fixture rejected first send' }).waitFor();
  assert.equal(fake.calls('thread/fork').length, forksBefore + 1);
  assert.equal(await sideEditor.innerText(), 'FIRST_SIDECHAT_MESSAGE');
  const child = [...fake.threads.values()].find(thread => thread.attachedToThreadId === parentId)!;
  assert.equal(child.name, 'FIRST_SIDECHAT_MESSAGE', 'The first prompt provides the initial saved title before a model reply');
  fake.defaultResult('thread/name/set', { threadId: child.id, name: 'User-selected sidechat title' });
  await sideEditor.press('Enter');
  await side.getByRole('region', { name: 'Side chat conversation', exact: true }).getByText('FIRST_SIDECHAT_MESSAGE', { exact: true }).waitFor();
  assert.equal(fake.calls('thread/fork').length, forksBefore + 1);
  assert.equal(child.name, 'User-selected sidechat title', 'Retrying the first send preserves a title already chosen by the user');
  assert.equal(fake.calls('turn/start').filter(call => call.params.threadId === child.id).length, 2);
  assert.equal(child.ephemeral, false);
  await capture('03-sidechat-first-send-and-retry');
  report.sidechat = 'opening and cancelling made no fork; first send persisted; rejected send kept input and reused child on retry';
  async function closeSidechat() {
    await side.locator('.yard-source-labeled-tab[data-active="true"] > [data-app-shell-tab-close-button]').click();
    await page.waitForFunction(() => !document.querySelector('.yard-source-sidechat [role=tabpanel]'));
  }
  async function openDraft() {
    await page.getByRole('button', { name: 'Open right sidebar', exact: true }).click();
    await page.getByRole('button', { name: 'Side chat', exact: true }).click();
    await sideEditor.waitFor();
  }
  async function openKnownChild(id: string) {
    const group = summary.getByRole('button', { name: 'Side chats', exact: true });
    if (await group.getAttribute('aria-expanded') === 'false') await group.click();
    await summary.locator('[data-attached-thread-id="' + id + '"]').click();
  }
  async function headerSidechat() {
    await page.getByRole('button', { name: 'Chat actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'New side chat', exact: true }).click();
  }
  const draftScope = 'sidechat-draft:local:' + parentId;
  async function seedAttachment() {
    await page.evaluate(({ scope, path }) => {
      const atoms = JSON.parse(localStorage.getItem('native-atoms') ?? '{}');
      atoms['yard-recovered-composer-files-v1'] = { ...atoms['yard-recovered-composer-files-v1'],
        [scope]: [{ name: 'report.md', path, image: false }] };
      localStorage.setItem('native-atoms', JSON.stringify(atoms));
    }, { scope: draftScope, path: doc });
  }
  await closeSidechat(); await seedAttachment(); await openDraft(); holdSidechat();
  await sideEditor.fill('SIDECHAT_DELAYED_FIRST');
  let startCount = fake.calls('turn/start').length;
  await sideEditor.press('Enter'); await fake.waitForCall('turn/start', startCount + 1);
  await sideEditor.fill('NEXT_DRAFT_DURING_FIRST_SEND'); releaseSidechat();
  await side.getByRole('region', { name: 'Side chat conversation', exact: true }).getByText('SIDECHAT_DELAYED_FIRST', { exact: true }).waitFor();
  assert.equal(await sideEditor.innerText(), 'NEXT_DRAFT_DURING_FIRST_SEND');
  assert.equal(await side.locator('[data-attachment-id]').count(), 0);
  await capture('04-sidechat-next-draft-migrated');
  report.sidechatNextDraft = 'input typed while the first send awaited its reply followed the promoted child; submitted attachment was consumed';
  await closeSidechat(); await openDraft(); holdSidechat();
  await sideEditor.fill('CLOSED_IN_FLIGHT_ORIGINAL'); startCount = fake.calls('turn/start').length;
  await sideEditor.press('Enter'); await fake.waitForCall('turn/start', startCount + 1);
  const inFlightForks = fake.calls('thread/fork').length;
  await closeSidechat(); await openDraft();
  assert.equal(await side.locator('button[type=submit]').isDisabled(), true);
  await sideEditor.fill('NEXT_DRAFT_AFTER_REOPEN'); await sideEditor.press('Enter');
  assert.equal(fake.calls('thread/fork').length, inFlightForks);
  releaseSidechat();
  await side.getByRole('region', { name: 'Side chat conversation', exact: true }).getByText('CLOSED_IN_FLIGHT_ORIGINAL', { exact: true }).waitFor();
  assert.equal(await sideEditor.innerText(), 'NEXT_DRAFT_AFTER_REOPEN');
  report.sidechatInFlightReopen = 'closing beyond the exit animation and reopening during first send reused its pending operation and promoted the reopened surface with the later draft';
  await closeSidechat(); await seedAttachment(); await openDraft();
  rejectNextSidechat = true;
  await sideEditor.fill('REJECTED_SIDECHAT_REOPEN_INPUT'); await sideEditor.press('Enter');
  await side.getByRole('alert').filter({ hasText: 'Fixture rejected first send' }).waitFor();
  const rejectedChild = [...fake.threads.values()].at(-1)!;
  await sideEditor.evaluate(editor => { (window as any).beforeQuickReopen = editor; });
  await side.getByRole('button', { name: 'Close Side chat tab', exact: true }).click();
  await headerSidechat();
  assert.equal(await sideEditor.evaluate(editor => editor === (window as any).beforeQuickReopen), true);
  assert.equal(await side.getByRole('tab', { name: 'Side chat', exact: true }).count(), 1);
  assert.equal(await sideEditor.innerText(), 'REJECTED_SIDECHAT_REOPEN_INPUT');
  await closeSidechat();
  await openKnownChild(rejectedChild.id);
  await sideEditor.waitFor();
  assert.equal(await sideEditor.innerText(), 'REJECTED_SIDECHAT_REOPEN_INPUT');
  assert.equal(await page.evaluate(id => {
    const atoms = JSON.parse(localStorage.getItem('native-atoms') ?? '{}');
    return atoms['yard-recovered-composer-files-v1']?.[id]?.[0]?.name;
  }, rejectedChild.id), 'report.md');
  await closeSidechat(); await openDraft(); holdSidechat(); unknownNextSidechat = true;
  await sideEditor.fill('UNKNOWN_DELIVERY_ORIGINAL');
  startCount = fake.calls('turn/start').length;
  await sideEditor.press('Enter'); await fake.waitForCall('turn/start', startCount + 1);
  const unknownChild = newThread, unknownTurn = newTurn, unknownUser = pendingUser;
  await sideEditor.fill('NEXT_DRAFT_AFTER_UNKNOWN');
  await navigate(homeId); await transcript.getByText(prompt, { exact: true }).waitFor(); releaseSidechat();
  await page.waitForFunction(id => {
    const atoms = JSON.parse(localStorage.getItem('native-atoms') ?? '{}');
    return atoms['composer-prompt-drafts-v1']?.['unknown-delivery:' + id]?.deliveryUnknown === 'delivery';
  }, unknownChild.id);
  await navigate(parentId); await openKnownChild(unknownChild.id);
  await side.getByRole('alert').filter({ hasText: 'Delivery is unknown' }).waitFor();
  assert.equal(await sideEditor.innerText(), 'NEXT_DRAFT_AFTER_UNKNOWN');
  const unknownStarts = fake.calls('turn/start').length;
  await sideEditor.press('Enter'); await side.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit());
  assert.equal(fake.calls('turn/start').length, unknownStarts);
  await page.reload({ waitUntil: 'commit' });
  await openKnownChild(unknownChild.id);
  await side.getByRole('alert').filter({ hasText: 'Delivery is unknown' }).waitFor();
  assert.equal(await sideEditor.innerText(), 'NEXT_DRAFT_AFTER_UNKNOWN');
  unknownTurn.items.push(unknownUser);
  fake.broadcast({ method: 'item/completed', params: { threadId: unknownChild.id, turnId: unknownTurn.id, item: unknownUser } });
  await side.getByRole('alert').filter({ hasText: 'Delivery is unknown' }).waitFor({ state: 'hidden' });
  assert.equal(await side.locator('button[type=submit]').isEnabled(), true);
  assert.equal(await side.getByRole('region', { name: 'Side chat conversation', exact: true }).getByText('UNKNOWN_DELIVERY_ORIGINAL', { exact: true }).count(), 1);
  await capture('05-unknown-sidechat-receipt-restored');
  report.sidechatRecovery = 'known rejection retained text and attachments on child reopen; unknown delivery survived switching parent and refresh, blocked duplicate send, and unlocked on the matching canonical receipt';
  await closeSidechat(); await openDraft();
  unknownNextFork = true;
  await sideEditor.fill('UNKNOWN_CREATION_NOT_SENT'); await sideEditor.press('Enter');
  await side.getByRole('alert').filter({ hasText: 'Your message has not been sent' }).waitFor();
  const forkUnknownCount = fake.calls('thread/fork').length, sentUnknownCount = fake.calls('turn/start').length;
  await closeSidechat(); await openDraft();
  await side.getByRole('alert').filter({ hasText: 'Your message has not been sent' }).waitFor();
  assert.equal(await sideEditor.innerText(), 'UNKNOWN_CREATION_NOT_SENT');
  await sideEditor.press('Enter'); await side.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit());
  assert.equal(fake.calls('thread/fork').length, forkUnknownCount);
  assert.equal(fake.calls('turn/start').length, sentUnknownCount);
  await page.reload({ waitUntil: 'commit' }); await transcript.getByText('Answer 11', { exact: true }).waitFor();
  await openDraft();
  await side.getByRole('alert').filter({ hasText: 'Your message has not been sent' }).waitFor();
  assert.equal(await sideEditor.innerText(), 'UNKNOWN_CREATION_NOT_SENT');
  await side.getByRole('button', { name: 'Retry creating side chat', exact: true }).click();
  assert.equal(await sideEditor.innerText(), 'UNKNOWN_CREATION_NOT_SENT');
  assert.equal(fake.calls('thread/fork').length, forkUnknownCount);
  await sideEditor.press('Enter');
  await side.getByRole('region', { name: 'Side chat conversation', exact: true }).getByText('UNKNOWN_CREATION_NOT_SENT', { exact: true }).waitFor();
  assert.equal(fake.calls('thread/fork').length, forkUnknownCount + 1);
  assert.equal(fake.calls('turn/start').length, sentUnknownCount + 1);
  report.sidechatCreationUnknown = 'stable parent draft retained unsent input and creation-unknown lock through close, reopen and refresh; explicit Retry restored editing without sending, then a deliberate send created once';
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: 'Close right sidebar', exact: true }).click();
  assert.equal(await page.locator('.yard-source-sidechat').evaluate(e => getComputedStyle(e).transitionDuration), '0s');
  await page.setViewportSize({ width: 600, height: 900 });
  await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
  await page.getByRole('button', { name: 'Open right sidebar', exact: true }).click();
  assert.equal(await mainEditor.isVisible(), false);
  assert.equal(await mainEditor.evaluate(e => e.closest('[inert]') !== null), true);
  await page.getByRole('button', { name: 'Close right sidebar', exact: true }).click();
  assert.equal(await mainEditor.isVisible(), true);
  report.accessibility = 'reduced-motion has no transition; closed and narrow covered controls are inert; rapid reversal stays open';
  await navigate(homeId); await transcript.getByText(prompt, { exact: true }).waitFor();
  assert.deepEqual(errors, []); report.pageErrors = errors; report.completed = true;
  await writeFile(join(out, 'result.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ newConversation: report.newConversation, summary: report.summary, fullWidth: report.fullWidth,
    sidechat: report.sidechat, accessibility: report.accessibility, pageErrors: errors, completed: true }, null, 2));
} catch (error) {
  report.error = String(error); report.pageErrors = errors;
  await writeFile(join(out, 'result.json'), JSON.stringify(report, null, 2)); await capture('failure'); throw error;
} finally { releaseStart(); releaseSidechat(); await browser.close(); await app.close(); await fake.close(); await rm(root, { recursive: true, force: true }); }
