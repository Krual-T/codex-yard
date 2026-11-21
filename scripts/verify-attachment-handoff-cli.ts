// An isolated real CLI and loopback provider; never opens the user's CODEX_HOME.
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import WebSocket from 'ws';
import { copyAttachment, windowsWslAttachmentStager } from '../src/native/attachment-handoff.ts';
import { createSharedBackendForwarder } from '../src/native/shared-backend.ts';
import { record } from '../src/native/protocol.ts';
import { composerInput } from '../src/workspace/composer-input.ts';
import { createCliResponsesFixture } from './cli-responses-fixture.ts';

const root = await mkdtemp(join(tmpdir(), 'yard-attachment-cli-'));
const codexHome = join(root, 'codex'); await mkdir(codexHome);
const source = await mkdtemp(join(process.env.AGENTS_ATTACHMENT_WINDOWS_DIRECTORY ?? root, 'yard-source-'));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGOUr7jDQApgIkn1qIZRDUNKAwCg2QGTvjpa/gAAAABJRU5ErkJggg==', 'base64');
const requests: string[] = [], notifications: Record<string, unknown>[] = [], copies: string[] = [];
let releaseSteer!: () => void, releaseQueue!: () => void;
const steering = new Promise<void>(done => { releaseSteer = done; });
const queueing = new Promise<void>(done => { releaseQueue = done; });
const provider = await createCliResponsesFixture(body => {
  requests.push(body);
  return { text: 'Attachment fixture completed', wait: body.includes('ACTIVE_STEER') && !body.includes('STEER_IMAGE') ? steering
    : body.includes('ACTIVE_QUEUE') && !body.includes('QUEUE_IMAGE') ? queueing : undefined };
});
await writeFile(join(codexHome, 'config.toml'), `model = "gpt-5.2-codex"
model_provider = "fixture"
approval_policy = "never"
sandbox_mode = "danger-full-access"
[features]
code_mode = false
[model_providers.fixture]
name = "Attachment fixture"
base_url = "http://127.0.0.1:${provider.port}/v1"
wire_api = "responses"
requires_openai_auth = false
`, { mode: 0o600 });
const socketPath = join(root, 'backend.sock');
const child = spawn(process.env.AGENTS_TEST_CODEX_BIN ?? 'codex', ['app-server', '--listen', 'unix://' + socketPath], {
  cwd: root, env: { PATH: process.env.PATH, CODEX_HOME: codexHome, LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'],
});
let log = ''; child.stdout.on('data', data => { log = (log + data).slice(-8000); });
child.stderr.on('data', data => { log = (log + data).slice(-8000); });
let forwarder: Awaited<ReturnType<typeof createSharedBackendForwarder>> | undefined, client: WebSocket | undefined;
const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
let nextId = 0;
function rpc(method: string, params: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = ++nextId, timer = setTimeout(() => { pending.delete(id); reject(new Error(method + ' timed out')); }, 20000);
    pending.set(id, { resolve, reject, timer }); client!.send(JSON.stringify({ id, method, params }));
  });
}
async function until(check: () => boolean, description: string) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (check()) return;
    if (child.exitCode !== null) throw new Error(log || 'CLI exited');
    await delay(50);
  }
  throw new Error('Timed out: ' + description);
}
async function input(marker: string) {
  const name = marker + ' 中文.png', path = join(source, name); await writeFile(path, png);
  const windows = process.env.AGENTS_ATTACHMENT_WINDOWS_DIRECTORY
    ? (await promisify(execFile)('wslpath', ['-a', '-w', path])).stdout.trimEnd() : 'Z:\\fixture\\' + name;
  return composerInput(marker, [{ name, path: windows, image: true }]);
}
function hasImage(marker: string) {
  return requests.some(body => {
    if (!body.includes(marker)) return false;
    const parsed = record(JSON.parse(body));
    return Array.isArray(parsed.input) && parsed.input.some(item => {
      const content = record(item).content;
      return Array.isArray(content) && content.some(part => {
        const image = record(part);
        return image.type === 'input_image' && typeof image.image_url === 'string' &&
          Buffer.from(image.image_url.split(',')[1] ?? '', 'base64').equals(png);
      });
    });
  });
}
async function newThread() {
  const result = record(await rpc('thread/start', { cwd: root, historyMode: 'paginated' }));
  return String(record(result.thread).id);
}
try {
  for (let attempt = 0; ; attempt++) {
    try { await access(socketPath); break; }
    catch { if (attempt > 200 || child.exitCode !== null) throw new Error(log || 'CLI startup timed out'); await delay(50); }
  }
  const staging = process.env.AGENTS_ATTACHMENT_WINDOWS_DIRECTORY
    ? windowsWslAttachmentStager(join(codexHome, 'attachments'))
    : (path: string) => copyAttachment(join(source, win32.basename(path)), win32.basename(path), join(codexHome, 'attachments'));
  forwarder = await createSharedBackendForwarder({ socketPath, port: 0, stageAttachment: async path => {
    const copied = await staging(path); copies.push(copied); return copied;
  } });
  client = new WebSocket(`ws://127.0.0.1:${forwarder.port}/rpc`);
  client.on('message', data => {
    const message = record(JSON.parse(String(data))), entry = pending.get(Number(message.id));
    if (entry && !message.method) {
      clearTimeout(entry.timer); pending.delete(Number(message.id));
      message.error ? entry.reject(new Error(JSON.stringify(message.error))) : entry.resolve(message.result);
    } else notifications.push(message);
  });
  await once(client, 'open');
  const server = await rpc('initialize', { clientInfo: { name: 'yard_attachment_fixture', version: '1' }, capabilities: { experimentalApi: true } });
  client.send(JSON.stringify({ method: 'initialized' }));
  const first = await newThread();
  await rpc('turn/start', { threadId: first, input: await input('START_IMAGE') });
  await until(() => hasImage('START_IMAGE'), 'turn/start must reach the model with PNG bytes');
  await until(() => notifications.some(message => message.method === 'turn/completed' && record(message.params).threadId === first), 'first turn completes');
  const second = await newThread();
  const active = record(await rpc('turn/start', { threadId: second, input: composerInput('ACTIVE_STEER') }));
  await until(() => requests.some(body => body.includes('ACTIVE_STEER')), 'steer turn is running');
  await rpc('turn/steer', { threadId: second, expectedTurnId: record(active.turn).id, input: await input('STEER_IMAGE') });
  releaseSteer();
  await until(() => hasImage('STEER_IMAGE'), 'turn/steer must reach the model with PNG bytes');
  const third = await newThread();
  await rpc('turn/start', { threadId: third, input: composerInput('ACTIVE_QUEUE') });
  await until(() => requests.some(body => body.includes('ACTIVE_QUEUE')), 'queue turn is running');
  await rpc('thread/queue/add', { threadId: third, input: await input('QUEUE_IMAGE'), clientUserMessageId: crypto.randomUUID() });
  await rm(source, { recursive: true });
  releaseQueue();
  await until(() => hasImage('QUEUE_IMAGE'), 'queued image survives source removal and reaches the model');
  assert.equal(copies.length, 3, 'each image is copied once despite its text reference');
  for (const path of copies) assert.deepEqual(await readFile(path), png);
  await rpc('thread/unsubscribe', { threadId: first });
  await rpc('thread/resume', { threadId: first, historyMode: 'paginated' });
  assert.deepEqual(await readFile(copies[0]), png);
  assert.equal(requests.some(body => body.includes('Codex could not read the local image')), false);
  console.log(JSON.stringify({ ok: true, server, windowsWsl: !!process.env.AGENTS_ATTACHMENT_WINDOWS_DIRECTORY,
    checks: ['turn/start input_image', 'turn/steer input_image', 'thread/queue/add input_image after Temp removal', 'resume with persisted attachment'], copies: copies.length }));
} finally {
  releaseSteer(); releaseQueue();
  for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('Fixture stopped')); }
  client?.terminate(); await forwarder?.close();
  if (child.exitCode === null) { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited; }
  await new Promise<void>(done => { provider.server.close(() => done()); provider.server.closeAllConnections(); });
  await rm(source, { recursive: true, force: true }); await rm(root, { recursive: true, force: true });
}
