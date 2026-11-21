// Hold /tmp/agents-workbench-heavy.lock. Only disposable chats and browser state.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import type { Page } from 'playwright-core';
import { createNativeWorkbench } from '../src/native/server.ts';
import { agentItem, createFakeCodex, fixtureThread, fixtureTurn } from '../test/fake-codex.ts';

const root = await mkdtemp('/tmp/yard-gestures-');
const output = resolve(process.env.AGENTS_SIDEBAR_GESTURES_EVIDENCE ?? '.local/sidebar-gestures');
await mkdir(output, { recursive: true });
const fake = await createFakeCodex(root);
fake.handlers.set('initialize', () => ({ userAgent: 'codex-tui/0.169.1 (Linux)' }));
fake.handlers.set('account/gatewayOAuth/read', () => ({ providerId: 'fixture', providerName: 'Fixture', required: false, status: null, error: null }));
for (let index = 0; index < 40; index++) {
  const id = '00000000-0000-4000-8000-' + String(index).padStart(12, '0');
  fake.threads.set(id, fixtureThread(id, root, { name: `Gesture chat ${index}`, updatedAt: 1_700_001_000 - index,
    turns: [fixtureTurn('turn-' + index, [agentItem('answer-' + index,
      Array.from({ length: 45 }, (_, paragraph) => `Paragraph ${paragraph}: 侧栏拖动时保持对话宽度和原来的阅读位置。`).join('\n\n') +
      '\n\n```text\n' + 'horizontal_code_'.repeat(60) + '\n```')])] }));
}
const id = [...fake.threads.keys()][0]!;
const app = await createNativeWorkbench({ port: 0, sourceWorkspace: true, dataDir: join(root, 'data'),
  codexHome: join(root, 'codex'), workspace: root, socketPath: fake.socketPath,
  hostCatalog: { hosts: [], projects: [], assignments: {} },
  httpFetch: async () => new Response('Offline fixture', { status: 503 }) });
const browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ??
  join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'), headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const checks: string[] = [], errors: string[] = [];
const report: Record<string, unknown> = { checks, errors, realDaemonUsed: false, referenceUi: '26.1013.40934',
  platform: 'Chromium touch emulation; physical iPhone/Safari not exercised' };
let page: Page | undefined;

async function settled(open: boolean) {
  await page!.waitForFunction(open => {
    const root = document.querySelector<HTMLElement>('.yard-source-frame')!;
    const sidebar = root.querySelector<HTMLElement>('.yard-source-sidebar')!;
    const workspace = root.querySelector<HTMLElement>('.yard-source-workspace:not([hidden])')!;
    const target = open ? sidebar.getBoundingClientRect().width : 0;
    return root.dataset.appShellSidebarOpen === String(open) && !root.hasAttribute('data-yard-sidebar-dragging') &&
      Math.abs(workspace.getBoundingClientRect().left - root.getBoundingClientRect().left - target) < .5 &&
      !root.getAnimations({ subtree: true }).some(animation => animation.playState === 'running');
  }, open);
}
async function metrics() {
  return page!.evaluate(() => {
    const root = document.querySelector<HTMLElement>('.yard-source-frame')!;
    const workspace = root.querySelector<HTMLElement>('.yard-source-workspace:not([hidden])')!;
    const sidebar = root.querySelector<HTMLElement>('.yard-source-sidebar')!;
    const transcript = root.querySelector<HTMLElement>('.yard-source-transcript');
    return { width: root.getBoundingClientRect().width, main: workspace.getBoundingClientRect().width,
      offset: workspace.getBoundingClientRect().left - root.getBoundingClientRect().left,
      sidebar: sidebar.getBoundingClientRect().width, sidebarRight: sidebar.getBoundingClientRect().right,
      editor: root.querySelector('.yard-source-composer')!.getBoundingClientRect().width,
      scroll: transcript?.scrollTop ?? 0, height: transcript?.scrollHeight ?? 0,
      overflow: document.documentElement.scrollWidth > innerWidth + 1 };
  });
}
async function touch() {
  const cdp = await page!.context().newCDPSession(page!);
  return {
    start: (x: number, y = 260) => cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 0 }] }),
    move: (x: number, y = 260) => cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y, id: 0 }] }),
    end: () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }),
    cancel: () => cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }),
    close: () => cdp.detach(),
  };
}
async function stopScrolling(selector: string) {
  await page!.locator(selector).evaluate(node => new Promise<void>(resolve => {
    let previous = node.scrollTop, still = 0;
    const frame = () => {
      still = Math.abs(node.scrollTop - previous) < .1 ? still + 1 : 0;
      previous = node.scrollTop;
      if (still >= 4) resolve(); else requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }));
}

try {
  for (const width of [320, 402, 600, 767]) {
    page = await browser.newPage({ viewport: { width, height: 874 }, isMobile: true, hasTouch: true });
    page.on('pageerror', error => errors.push(error.stack ?? error.message));
    await page.goto(app.url + '/?initialRoute=' + encodeURIComponent('/local/' + id), { waitUntil: 'commit' });
    const editor = page.getByRole('textbox', { name: 'Work with Codex', exact: true });
    await editor.waitFor({ timeout: 30000 });
    await page.getByText('Paragraph 44:', { exact: false }).waitFor();
    await editor.fill('Draft retained through sidebar gestures');
    await page.locator('.yard-source-transcript').evaluate(node => { node.scrollTop = 240; });
    await settled(false);
    const initial = await metrics(), url = page.url();
    const sidebar = await page.locator('#app-shell-sidebar').elementHandle();
    assert.ok(Math.abs(initial.sidebar / initial.width - .82) < .005);
    const finger = await touch();
    await finger.start(35); await finger.move(135);
    const middle = await metrics();
    assert.ok(Math.abs(middle.offset - 100) < 2, `drag follows the finger: ${JSON.stringify(middle)}`);
    assert.ok(Math.abs(middle.sidebarRight - middle.offset) < 2);
    assert.ok(Math.abs(middle.main - initial.main) < .5 && Math.abs(middle.editor - initial.editor) < .5);
    if (width === 402) await page.screenshot({ path: join(output, 'phone-dragging.png') });
    await finger.move(Math.min(width - 20, 35 + initial.sidebar * .7));
    const release = await metrics();
    await finger.end();
    if (width === 402) {
      const animations = await page.locator('.yard-source-workspace').evaluate(node => {
        const transitions = node.getAnimations();
        for (const animation of transitions) { animation.pause(); animation.currentTime = 0; }
        return transitions.length;
      });
      assert.ok(animations > 0, 'release animates from the finger position');
      assert.ok(Math.abs((await metrics()).offset - release.offset) < 1, 'release starts without a position jump');
      await page.locator('.yard-source-workspace').evaluate(node => { for (const animation of node.getAnimations()) animation.play(); });
    }
    await settled(true);
    const opened = await metrics();
    assert.ok(Math.abs(opened.offset - initial.sidebar) < .5 && Math.abs(opened.main - initial.main) < .5);
    assert.equal(opened.height, initial.height, 'message wrapping stays unchanged');
    assert.ok(Math.abs(opened.scroll - initial.scroll) < 1, 'opening retains the reading position');
    assert.equal(opened.overflow, false);
    assert.equal(await editor.count(), 0, 'covered conversation is excluded from keyboard/accessibility navigation');
    assert.ok(await page.getByRole('button', { name: 'Hide sidebar', exact: true }).isVisible());
    await page.screenshot({ path: join(output, `${width}-open.png`) });
    // Start on a real conversation row: a horizontal drag must not select it.
    const row = await page.locator('#app-shell-sidebar [data-app-action-sidebar-thread-row]').first().boundingBox();
    assert.ok(row);
    const resumed = fake.calls('thread/resume').length;
    await finger.start(Math.min(row.x + row.width - 20, 220), row.y + row.height / 2);
    await finger.move(25, row.y + row.height / 2); await finger.end(); await settled(false);
    assert.equal(page.url(), url); assert.equal(fake.calls('thread/resume').length, resumed);
    assert.equal(await editor.innerText(), 'Draft retained through sidebar gestures');
    assert.ok(await sidebar!.evaluate(node => node === document.querySelector('#app-shell-sidebar')));
    assert.ok(Math.abs((await metrics()).scroll - initial.scroll) < 1);
    checks.push(`${width}px: 82% sidebar; finger-tracked push keeps message/composer width, scroll, draft and DOM; swipe on a row does not navigate`);

    await finger.start(35); await finger.move(55); await page.waitForTimeout(130); await finger.end(); await settled(false);
    await finger.start(35); await finger.move(135); await finger.cancel(); await settled(false);
    checks.push(`${width}px: short drag returns; canceled gesture restores the closed state`);
    if (width === 402) {
      await finger.start(70); await finger.move(110); await finger.end(); await settled(true);
      await finger.start(180); await finger.move(140); await finger.end(); await settled(false);
      checks.push('402px: short fast flicks open and close by velocity; settling continues from the release position');
    }
    await page.getByRole('button', { name: 'Show sidebar', exact: true }).tap(); await settled(true);
    await page.locator('.yard-source-sidebar-dismiss').tap(); await settled(false);
    await page.getByRole('button', { name: 'Show sidebar', exact: true }).tap(); await settled(true);
    await page.keyboard.press('Escape'); await settled(false);
    checks.push(`${width}px: button, exposed conversation and Escape all close/open the sidebar`);

    if (width === 402) {
      const transcript = page.locator('.yard-source-transcript');
      await transcript.evaluate(node => { node.scrollTop = 100; });
      await finger.start(150, 420);
      for (let step = 1; step <= 8; step++) { await finger.move(152, 420 - step * 18); await page.waitForTimeout(20); }
      await finger.end();
      await page.waitForFunction(() => document.querySelector('.yard-source-transcript')!.scrollTop > 150);
      assert.equal(await page.locator('.yard-source-frame').getAttribute('data-app-shell-sidebar-open'), 'false');
      checks.push('402px: native vertical conversation scrolling does not open the sidebar');
      await stopScrolling('.yard-source-transcript');
      await page.getByRole('button', { name: 'Show sidebar', exact: true }).tap(); await settled(true);
      const nav = page.locator('.yard-source-nav');
      await nav.evaluate(node => { node.scrollTop = 0; });
      await finger.start(145, 560);
      for (let step = 1; step <= 8; step++) { await finger.move(143, 560 - step * 22); await page.waitForTimeout(20); }
      await finger.end();
      await page.waitForFunction(() => document.querySelector('.yard-source-nav')!.scrollTop > 30);
      assert.equal(await page.locator('.yard-source-frame').getAttribute('data-app-shell-sidebar-open'), 'true');
      checks.push('402px: native vertical chat-list scrolling does not close the sidebar');
      await stopScrolling('.yard-source-nav');
      await page.locator('.yard-source-sidebar-dismiss').tap(); await settled(false);

      await finger.start(100, 260);
      await page.evaluate(() => window.getSelection()?.selectAllChildren(document.querySelector('.yard-source-transcript p')!));
      await finger.move(200, 260); await finger.end(); await settled(false);
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      checks.push('402px: text selected after touch-down keeps its native selection gesture');
      await editor.fill('Input selection stays editable');
      const input = await editor.boundingBox(); assert.ok(input);
      await finger.start(input.x + 25, input.y + 12); await finger.move(input.x + 125, input.y + 12); await finger.end();
      await settled(false); checks.push('402px: horizontal editing in the composer does not open the sidebar');
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      const code = transcript.locator('[data-code-block-source]').last();
      await code.scrollIntoViewIfNeeded();
      const codeBox = await code.boundingBox(); assert.ok(codeBox);
      await code.evaluate(node => { node.scrollLeft = 80; });
      await finger.start(80, codeBox.y + 15); await finger.move(200, codeBox.y + 15); await finger.end(); await settled(false);
      checks.push('402px: horizontal code scrolling does not open the sidebar');

      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.getByRole('button', { name: 'Show sidebar', exact: true }).tap(); await settled(true);
      assert.equal(await page.locator('.yard-source-workspace').evaluate(node => getComputedStyle(node).transitionDuration), '0s');
      await page.locator('.yard-source-sidebar-dismiss').tap(); await settled(false);
      await page.evaluate(() => { document.documentElement.style.zoom = '1.25'; });
      await page.getByRole('button', { name: 'Show sidebar', exact: true }).tap(); await settled(true);
      const zoomed = await metrics();
      assert.ok(Math.abs(zoomed.sidebar / zoomed.width - .82) < .005);
      await page.locator('.yard-source-sidebar-dismiss').tap(); await settled(false);
      await page.evaluate(() => { document.documentElement.style.zoom = ''; });
      checks.push('402px: reduced motion disables settling animation; zoom retains the 82% width');
    }
    await finger.close(); await page.close(); page = undefined;
  }
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(app.url, { waitUntil: 'commit' });
  await page.locator('.yard-source-main').waitFor();
  assert.ok(await page.getByRole('separator', { name: 'Resize sidebar', exact: true }).isVisible());
  const desktop = await metrics();
  assert.ok(Math.abs(desktop.main + desktop.sidebar - desktop.width) < 1);
  await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
  await page.getByRole('button', { name: 'Show sidebar', exact: true }).click();
  checks.push('Desktop retains its resizable sidebar and normal two-column layout');
  assert.deepEqual(errors, []); report.ok = true;
} catch (error) {
  report.ok = false; report.failure = String(error);
  if (page) {
    report.url = page.url();
    report.metrics = await metrics().catch(() => undefined);
    await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
    await writeFile(join(output, 'failure.txt'), await page.locator('body').ariaSnapshot()).catch(() => {});
  }
  throw error;
} finally {
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser.close(); await app.close(); await fake.close(); await rm(root, { recursive: true, force: true });
  console.log(JSON.stringify(report));
}
