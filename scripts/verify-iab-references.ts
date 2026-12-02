// Run under /tmp/agents-workbench-heavy.lock. No browser plugin or user state.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import type {} from '../test/iab-references-browser-fixture.tsx';

const output = resolve(process.env.YARD_IAB_REFERENCES_EVIDENCE ?? '.local/iab-references');
await mkdir(output, { recursive: true });
await build({ entryPoints: ['test/iab-references-browser-fixture.tsx'], outfile: join(output, 'fixture.js'),
  bundle: true, format: 'esm', target: ['chrome120'], logLevel: 'warning', define: { 'process.env.NODE_ENV': '"production"' } });
const server = createServer(async (request, response) => {
  if (request.url === '/fixture.js') {
    response.writeHead(200, { 'Content-Type': 'text/javascript' }); response.end(await readFile(join(output, 'fixture.js'))); return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end('<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>body{margin:0;font:14px system-ui}main{padding:8px}button,input{font:inherit}output{display:block;overflow-wrap:anywhere}[role=option]{display:block;max-width:100%;overflow-wrap:anywhere}</style>' +
    '<div id="root"></div><script type="module" src="/fixture.js"></script></html>');
});
await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
const url = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port;
const checks: string[] = [], errors: string[] = [];
let browser: Browser | undefined, failure: string | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ??
    join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'), headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10_000);
  await page.goto(url);
  const options = page.getByRole('listbox', { name: 'References', exact: true }).getByRole('option');
  await options.filter({ hasText: '中文 [标签页]🙂 & value' }).waitFor();
  assert.equal(await options.count(), 2);
  await page.getByRole('button', { name: 'Add selected browser tab to chat', exact: true }).click();
  let snapshot = await page.evaluate(() => window.iabReferenceFixture.snapshot());
  const first = snapshot.inserted.at(-1)!;
  assert.equal(first.scope, 'fixture-session'); assert.equal(first.reference.kind, 'web');
  const original = snapshot.sessions.find(([session]) => session === 'fixture-session')![1].tabs[0]!;
  const query = new URLSearchParams(first.reference.path.split('?')[1]);
  assert.equal(query.get('mention'), 'tab-v1'); assert.equal(query.get('browserId'), 'fixture-session');
  assert.equal(query.get('tabId'), String(original.id)); assert.equal(query.get('title'), original.title); assert.equal(query.get('url'), original.url);
  checks.push('The real React Add selected browser tab button emits the exact session, tab ID, Unicode title and URL snapshot.');

  const nextUrl = 'https://example.test/navigated?q=%E4%B8%AD%E6%96%87&key=a%26b';
  await page.getByRole('textbox', { name: 'Browser URL', exact: true }).fill(nextUrl);
  await page.locator('form[aria-label="Browser navigation"]').getByRole('button', { name: 'Go', exact: true }).click();
  await options.filter({ hasText: '导航后🙂' }).waitFor();
  assert.equal(await options.filter({ hasText: '中文 [标签页]🙂 & value' }).count(), 0);
  const navigated = options.filter({ hasText: '导航后🙂' });
  const updated = new URLSearchParams((await navigated.getAttribute('data-reference-path'))!.split('?')[1]);
  assert.equal(updated.get('url'), nextUrl); assert.equal(updated.get('tabId'), '37');
  await navigated.click();
  snapshot = await page.evaluate(() => window.iabReferenceFixture.snapshot());
  assert.equal(new URLSearchParams(snapshot.inserted.at(-1)!.reference.path.split('?')[1]).get('url'), nextUrl);
  checks.push('Navigation replaces the old @ registry choice and its actual selectable option inserts the new URL.');

  await page.getByRole('button', { name: 'Close browser tab', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('[role=option]').length === 1);
  assert.equal(await options.innerText(), 'Retained tab');
  const beforeUnmount = await page.evaluate(() => window.iabReferenceFixture.snapshot());
  await page.getByRole('button', { name: 'Toggle panel', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('[role=option]').length === 0);
  await page.waitForTimeout(1700);
  snapshot = await page.evaluate(() => window.iabReferenceFixture.snapshot());
  assert.deepEqual(snapshot.sessions, beforeUnmount.sessions);
  assert.equal(snapshot.requests.length, beforeUnmount.requests.length);
  assert.equal(snapshot.requests.filter(request => request.operation === 'close').length, 1);
  checks.push('Closing one tab removes its candidate; unmount removes remaining candidates and stops polling while its backend tab survives.');

  await page.getByRole('button', { name: 'Toggle panel', exact: true }).click();
  await options.filter({ hasText: 'Retained tab' }).waitFor();
  await page.getByRole('button', { name: 'Switch scope', exact: true }).click();
  await options.filter({ hasText: 'Other session' }).waitFor();
  snapshot = await page.evaluate(() => window.iabReferenceFixture.snapshot());
  assert.deepEqual(snapshot.originalScope, []); assert.equal(await options.count(), 1);
  await page.setViewportSize({ width: 390, height: 844 });
  const add = page.getByRole('button', { name: 'Add selected browser tab to chat', exact: true });
  await add.click();
  snapshot = await page.evaluate(() => window.iabReferenceFixture.snapshot());
  assert.equal(snapshot.inserted.at(-1)!.scope, 'other-session');
  assert.equal(new URLSearchParams(snapshot.inserted.at(-1)!.reference.path.split('?')[1]).get('tabId'), '51');
  const bounds = await add.boundingBox(); assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390);
  await page.screenshot({ path: join(output, 'mobile-iab-reference.png') });
  checks.push('Switching scope clears the original registry; the 390px Add button stays reachable and targets the new session.');
  assert.deepEqual(errors, []);
} catch (cause) { failure = cause instanceof Error ? cause.stack : String(cause); throw cause; }
finally {
  await writeFile(join(output, 'result.json'), JSON.stringify({ checks, errors, failure, realBrowserService: false }, null, 2));
  await browser?.close(); await new Promise<void>(done => server.close(() => done()));
}
console.log(JSON.stringify({ checks, errors, evidence: output }));
