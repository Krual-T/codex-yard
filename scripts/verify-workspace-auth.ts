// Run after build, under /tmp/agents-workbench-heavy.lock. Disposable backend only.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { createNativeWorkbench } from '../src/native/server.ts';
import { agentItem, createFakeCodex, fixtureThread, fixtureTurn } from '../test/fake-codex.ts';

const root = await mkdtemp('/tmp/yard-workspace-auth-');
const evidence = resolve(process.env.AGENTS_AUTH_EVIDENCE ?? '.local/workspace-auth');
await mkdir(evidence, { recursive: true });
const fake = await createFakeCodex(root);
const cases = [
  { name: 'api-key', account: { type: 'apiKey' }, requiresOpenaiAuth: true, allowed: true },
  { name: 'chatgpt', account: { type: 'chatgpt' }, requiresOpenaiAuth: true, allowed: true },
  { name: 'custom-provider', account: null, requiresOpenaiAuth: false, allowed: true },
  { name: 'signed-out', account: null, requiresOpenaiAuth: true, allowed: false },
];
let accountState = cases[0]!;
fake.handlers.set('getAuthStatus', () => ({ authMethod: 'apikey', authToken: null, requiresOpenaiAuth: false }));
fake.handlers.set('account/read', () => accountState);
fake.handlers.set('account/gatewayOAuth/read', () => ({ providerId: 'fixture', status: null, error: null }));
for (const [index, state] of cases.entries()) {
  const id = '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0');
  fake.threads.set(id, fixtureThread(id, root, { name: state.name, turns: [fixtureTurn('previous-' + index, [
    agentItem('previous-answer-' + index, 'Previous ' + state.name),
  ])] }));
}
const app = await createNativeWorkbench({ port: 0, dataDir: root, workspace: root, socketPath: fake.socketPath,
  codexHome: join(root, 'codex'), sourceWorkspace: true, hostCatalog: { hosts: [], projects: [], assignments: {} },
  httpFetch: async () => new Response('Offline fixture', { status: 503 }) });
const browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ??
  join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'), headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors: string[] = [], checks: string[] = [];
page.on('pageerror', error => errors.push(error.message));
try {
  for (const [index, state] of cases.entries()) {
    accountState = state;
    const id = '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0');
    await page.goto(app.url + '/local/' + id, { waitUntil: 'commit' });
    await page.getByText('Previous ' + state.name, { exact: true }).waitFor({ timeout: 30_000 });
    const editor = page.getByRole('textbox', { name: 'Work with Codex', exact: true });
    await editor.fill('Verify ' + state.name);
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    if (state.allowed) {
      await fake.waitFor(call => call.method === 'turn/start' && call.params.threadId === id, 10_000);
      await page.getByRole('button', { name: 'Stop generating', exact: true }).waitFor();
      const thread = fake.threads.get(id)!, turn = thread.turns.at(-1)!;
      assert.equal(turn.status, 'inProgress');
      const answer = { ...agentItem('answer-' + state.name, 'Completed ' + state.name), phase: 'final_answer' as const };
      turn.items.push(answer); turn.status = 'completed'; thread.status = { type: 'idle' };
      fake.broadcast({ method: 'item/completed', params: { threadId: id, turnId: turn.id, item: answer } });
      fake.broadcast({ method: 'turn/completed', params: { threadId: id, turn } });
      await page.getByText('Completed ' + state.name, { exact: true }).waitFor();
      assert.equal(fake.calls('turn/start').filter(call => call.params.threadId === id).length, 1);
    } else {
      await page.getByText('Sign in to Codex to send a message.', { exact: true }).waitFor();
      assert.equal(fake.calls('turn/start').filter(call => call.params.threadId === id).length, 0);
      assert.equal((await editor.innerText()).trim(), 'Verify ' + state.name);
    }
    await page.screenshot({ path: join(evidence, state.name + '.png') });
    checks.push(state.name + (state.allowed ? ': submitted and completed' : ': rejected with draft preserved'));
  }
  assert.deepEqual(errors, []);
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ ok: true, checks, errors }, null, 2));
  console.log(JSON.stringify({ ok: true, checks, errors }));
} catch (error) {
  await page.screenshot({ path: join(evidence, 'failure.png') });
  await writeFile(join(evidence, 'failure.txt'), await page.locator('body').ariaSnapshot());
  throw error;
} finally {
  await browser.close(); await app.close(); await fake.close(); await rm(root, { recursive: true, force: true });
}
