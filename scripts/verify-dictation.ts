// Run under /tmp/agents-workbench-heavy.lock. Only synthetic recognition events.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import type {} from '../test/dictation-browser-fixture.tsx';

const output = resolve(process.env.AGENTS_DICTATION_EVIDENCE ?? '.local/dictation-ui');
await mkdir(output, { recursive: true });
// Icons are deliberately empty geometry: this fixture never reads App assets.
const icons = Object.fromEntries(['asyncQuestion', 'questionChevron', 'closeSmall', 'pencil', 'back']
  .map(name => [name, { viewBox: '0 0 16 16', shapes: [] }]));
await build({ entryPoints: ['test/dictation-browser-fixture.tsx'], outfile: join(output, 'fixture.js'), bundle: true,
  format: 'esm', target: ['chrome120'], logLevel: 'warning', define: {
    'process.env.NODE_ENV': '"production"', __yardWorkspaceIcons: JSON.stringify(icons),
  } });
const server = createServer(async (request, response) => {
  if (request.url === '/fixture.js' || request.url === '/fixture.css') {
    response.writeHead(200, { 'Content-Type': request.url.endsWith('.js') ? 'text/javascript' : 'text/css' });
    response.end(await readFile(join(output, request.url.slice(1)))); return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html' });
  response.end('<!doctype html><html data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<link rel="stylesheet" href="/fixture.css"><style>body{margin:0;font:14px sans-serif}button{cursor:pointer}textarea{max-width:90%;min-width:40px}' +
    ':root{--color-surface:#fff;--color-text-primary:#181818;--color-text-tertiary:#777;--color-border:#aaa}' +
    '</style></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>');
});
await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
const url = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port;
let browser: Browser | undefined;
const errors: string[] = [], checks: string[] = [];
try {
  browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ??
    join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'), headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  const standalone = page.getByRole('region', { name: 'Standalone', exact: true });
  const mic = () => standalone.getByRole('button', { name: 'Dictate', exact: true });
  const draft = standalone.getByRole('textbox', { name: 'Standalone draft', exact: true });
  await mic().waitFor();
  assert.equal(await page.evaluate(() => window.dictationFixture.recognitions.length), 0);
  await mic().click();
  assert.equal(await page.evaluate(() => window.dictationFixture.recognitions.at(-1)!.starts), 1);
  await page.evaluate(() => window.dictationFixture.result('interim only', false));
  assert.equal(await draft.inputValue(), 'Typed draft');
  await standalone.getByText('interim only', { exact: true }).waitFor();
  await draft.fill('Typed during speech');
  await page.evaluate(() => window.dictationFixture.result('recognized sentence'));
  await page.waitForFunction(() => (document.querySelector('[aria-label="Standalone draft"]') as HTMLTextAreaElement)?.value === 'Typed during speech recognized sentence');
  await standalone.getByRole('button', { name: 'Stop dictation', exact: true }).click();
  assert.equal(await page.evaluate(() => window.dictationFixture.recognitions.at(-1)!.stops), 1);
  await page.evaluate(() => window.dictationFixture.end());
  await mic().waitFor();
  checks.push('Explicit click only; interim preview; latest concurrent typing retained; Stop completes naturally.');

  for (const button of ['Switch scope', 'Toggle disabled', 'Toggle mounted']) {
    await mic().click();
    await page.evaluate(() => window.dictationFixture.captureLate());
    await standalone.getByRole('button', { name: button, exact: true }).click();
    assert.equal(await page.evaluate(() => window.dictationFixture.recognitions.at(-1)!.aborts), 1, button);
    await page.evaluate(() => window.dictationFixture.emitLate('stale text'));
    assert.equal(await draft.inputValue(), 'Typed during speech recognized sentence');
    if (button !== 'Switch scope') await standalone.getByRole('button', { name: button, exact: true }).click();
  }
  await mic().click();
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange')); delete (document as unknown as { hidden?: boolean }).hidden; });
  assert.equal(await page.evaluate(() => window.dictationFixture.recognitions.at(-1)!.aborts), 1);
  checks.push('Changing scope, disabling, unmounting and hiding the page abort; queued results cannot reach another draft.');

  for (const [error, expected] of [['not-allowed', 'site settings'], ['network', 'could not connect'], ['no-speech', 'No speech was detected']]) {
    await mic().click();
    await page.evaluate(error => window.dictationFixture.error(error), error);
    await standalone.getByRole('alert').filter({ hasText: expected }).waitFor();
    await standalone.getByRole('button', { name: 'Dismiss dictation message', exact: true }).click();
  }
  checks.push('Permission denial, service connection failure and silence show actionable feedback and allow retry.');

  const request = page.locator('[data-source-input-request]');
  const requestDraft = request.getByRole('textbox');
  await mic().click();
  await requestDraft.fill('First typed');
  await request.getByRole('button', { name: 'Dictate', exact: true }).click();
  assert.equal(await page.evaluate(() => window.dictationFixture.recognitions.at(-2)!.aborts), 1, 'another input takes microphone ownership');
  await requestDraft.fill('Edited during dictation');
  await page.evaluate(() => window.dictationFixture.result('spoken answer'));
  await page.waitForFunction(() => (document.querySelector('[data-source-input-request] textarea') as HTMLTextAreaElement)?.value === 'Edited during dictation spoken answer');
  await page.evaluate(() => window.dictationFixture.captureLate());
  await request.getByRole('button', { name: 'Next question', exact: true }).click();
  assert.equal(await page.evaluate(() => window.dictationFixture.recognitions.at(-1)!.aborts), 1);
  await page.evaluate(() => window.dictationFixture.emitLate('belongs to previous question'));
  assert.equal(await requestDraft.inputValue(), '');
  await request.getByRole('button', { name: 'Previous question', exact: true }).click();
  assert.equal(await requestDraft.inputValue(), 'Edited during dictation spoken answer');
  await request.getByRole('button', { name: 'Next question', exact: true }).click();
  await request.getByRole('button', { name: 'Next question', exact: true }).click();
  assert.equal(await request.getByRole('button', { name: 'Dictate', exact: true }).count(), 0);
  assert.equal(await request.locator('input[type="password"]').count(), 1);
  checks.push('Question replies append to concurrent edits, retain per-question drafts, cancel on navigation and omit dictation for passwords.');

  const asyncPanel = page.locator('[data-source-async-question]');
  const asyncDraft = asyncPanel.getByRole('textbox');
  await asyncPanel.getByRole('radio', { name: 'Use preset', exact: true }).click();
  await asyncPanel.getByRole('button', { name: 'Dictate', exact: true }).click();
  assert.equal(await asyncPanel.getByRole('radio', { name: 'Use preset', exact: true }).getAttribute('aria-checked'), 'false');
  assert.equal(await asyncDraft.inputValue(), '', 'dictation begins a custom reply after choosing a preset');
  await page.evaluate(() => window.dictationFixture.end());
  await asyncDraft.fill('Async typed');
  await asyncPanel.getByRole('button', { name: 'Dictate', exact: true }).click();
  await asyncDraft.fill('Async concurrently edited');
  await page.evaluate(() => window.dictationFixture.result('async speech'));
  await page.waitForFunction(() => (document.querySelector('[data-source-async-question] textarea') as HTMLTextAreaElement)?.value === 'Async concurrently edited async speech');
  await page.evaluate(() => window.dictationFixture.captureLate());
  await asyncPanel.getByRole('button', { name: 'Next question', exact: true }).click();
  assert.equal(await page.evaluate(() => window.dictationFixture.recognitions.at(-1)!.aborts), 1);
  await page.evaluate(() => window.dictationFixture.emitLate('stale async speech'));
  assert.equal(await asyncDraft.inputValue(), '');
  checks.push('Async dictation clears preset selection, retains concurrent typing and aborts when the selected question changes.');

  const buffered = page.getByRole('region', { name: 'Buffered editor', exact: true });
  const bufferedDraft = buffered.getByRole('textbox', { name: 'Buffered draft', exact: true });
  await buffered.getByRole('button', { name: 'Dictate', exact: true }).click();
  await bufferedDraft.focus();
  await bufferedDraft.evaluate(element => {
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    const text = element.firstChild!.firstChild!;
    text.textContent = '中文草稿输入中';
    getSelection()!.collapse(text, text.textContent.length);
    window.dictationFixture.result('听写最终片段');
  });
  assert.equal(await bufferedDraft.innerText(), '中文草稿输入中');
  await bufferedDraft.evaluate(element => {
    const text = element.firstChild!.firstChild!;
    text.textContent = '中文草稿输入法确认';
    getSelection()!.collapse(text, text.textContent.length);
    element.dispatchEvent(new CompositionEvent('compositionend', { data: '输入法确认', bubbles: true }));
    element.dispatchEvent(new InputEvent('input', { inputType: 'insertFromComposition', bubbles: true }));
  });
  await page.waitForFunction(() => document.querySelector('[data-dictation-buffer-editor]')?.textContent === '中文草稿输入法确认听写最终片段');
  await bufferedDraft.evaluate(element => {
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    window.dictationFixture.result('不要串到另一个草稿');
  });
  await buffered.getByRole('button', { name: 'Switch buffered scope', exact: true }).click();
  assert.equal(await bufferedDraft.innerText(), '中文草稿');
  assert.equal(await page.evaluate(() => window.dictationFixture.recognitions.at(-1)!.aborts), 1);
  checks.push('With a real ProseMirror view, final speech waits for Chinese IME commit, then appends; changing editor ownership clears buffered speech.');

  await page.setViewportSize({ width: 390, height: 844 });
  await mic().click();
  const bounds = await standalone.locator('.yard-dictation-status').boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y >= 0, 'mobile popup fits viewport');
  await page.screenshot({ path: join(output, 'mobile-dictation.png') });
  await standalone.getByRole('button', { name: 'Cancel dictation', exact: true }).click();
  for (const [mode, expected] of [['unsupported', 'browser does not provide speech recognition'], ['insecure', 'HTTPS or localhost']]) {
    await page.goto(url + '/?' + mode);
    await mic().click();
    await standalone.getByRole('alert').filter({ hasText: expected }).waitFor();
    assert.equal(await page.evaluate(() => window.dictationFixture.recognitions.length), 0);
  }
  checks.push('At 390px the status popup fits; unsupported and insecure pages explain the prerequisite without accessing a microphone.');
  assert.deepEqual(errors, []);
} finally {
  await writeFile(join(output, 'result.json'), JSON.stringify({ checks, errors, realMicrophoneAccess: false }, null, 2));
  await browser?.close();
  await new Promise<void>(done => server.close(() => done()));
}
console.log(JSON.stringify({ checks, errors, evidence: output }, null, 2));
