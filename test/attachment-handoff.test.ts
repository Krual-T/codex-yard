import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { test } from 'node:test';
import WebSocket, { WebSocketServer } from 'ws';
import { copyAttachment, handoffAttachments } from '../src/native/attachment-handoff.ts';
import { createSharedBackendForwarder } from '../src/native/shared-backend.ts';
import { attachedPrompt, composerInput } from '../src/workspace/composer-input.ts';
import { referenceTextElements } from '../src/workspace/composer-references.ts';

test('audio handoff preserves native bytes paths and rebases reference annotations after the envelope changes', async () => {
  const file = { name: '录音.wav', path: 'C:\\Temp\\录音.wav', image: false, audio: true };
  const text = '请听录音，并参考 [@说明](/project/说明.md)';
  let copies = 0;
  const result = await handoffAttachments({ method: 'turn/start', params: { input: composerInput(text, [file]) } }, async () => {
    copies++; return '/persist/longer-directory/录音.wav';
  }) as { params: { input: { type: string; text: string; text_elements: unknown[]; path?: string }[] } };
  assert.equal(copies, 1);
  assert.deepEqual(result.params.input[1], { type: 'localAudio', path: '/persist/longer-directory/录音.wav' });
  const prompt = attachedPrompt(result.params.input[0]!.text);
  assert.equal(prompt.text, text);
  assert.equal(prompt.attachments[0]?.audio, true);
  assert.deepEqual(result.params.input[0]!.text_elements, referenceTextElements(result.params.input[0]!.text));
});

for (const method of ['turn/start', 'turn/steer', 'thread/queue/add']) {
  test(`${method} preserves a pasted request when handing off its Windows file`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'yard-pasted-handoff-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = join(root, 'Pasted text.txt');
    const text = '粘贴的用户请求\n' + '原文🙂'.repeat(1300);
    await writeFile(source, text);
    const pasted = { name: 'Pasted text.txt', path: 'C:\\Temp\\Pasted text.txt', image: false, pastedText: {} };
    const result = await handoffAttachments({ method, params: { input: composerInput('', [pasted]) } },
      () => copyAttachment(source, pasted.name, join(root, 'attachments'))) as { params: { input: { text: string }[] } };
    const prompt = attachedPrompt(result.params.input[0]!.text);
    assert.equal(prompt.text, '');
    assert.deepEqual(prompt.attachments[0]?.pastedText, {});
    assert.match(result.params.input[0]!.text, /Pasted text contains the user's request\./);
    await rm(source);
    assert.equal(await readFile(prompt.attachments[0]!.path, 'utf8'), text);
  });
  test(`${method} snapshots Windows images and documents before forwarding, with matching references`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'yard-handoff-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = join(root, 'source');
    await mkdir(source);
    const files = [
      { name: '截图 一.png', path: 'C:/Users/CLINGM~1/Temp/截图 一.png', image: true },
      { name: 'report.pdf', path: 'D:\\资料\\report.pdf', image: false },
    ];
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGOUr7jDQApgIkn1qIZRDUNKAwCg2QGTvjpa/gAAAABJRU5ErkJggg==', 'base64');
    await writeFile(join(source, files[0].name), png);
    await writeFile(join(source, files[1].name), '%PDF-1.4\nfixture');
    let copies = 0;
    const body = 'Keep this literal Windows path in my request: ' + files[0].path;
    const message = { jsonrpc: '2.0', id: 'desktop-request', method, params: {
      threadId: 'thread', expectedTurnId: 'turn', clientUserMessageId: 'message',
      input: [...composerInput(body, files), { type: 'image', url: 'data:image/png;base64,AAAA' }],
    } };
    const original = structuredClone(message);
    const result = await handoffAttachments(message, path => {
      copies++;
      return copyAttachment(join(source, win32.basename(path)), win32.basename(path), join(root, 'attachments'));
    }) as typeof message;
    assert.equal(copies, 2, 'the generated header and localImage share one copy');
    assert.deepEqual(message, original, 'the caller draft is not mutated');
    assert.equal(result.id, message.id);
    assert.equal(result.params.clientUserMessageId, 'message');
    const prompt = attachedPrompt((result.params.input[0] as { text: string }).text);
    assert.equal(prompt.text, body, 'paths in user-authored prose stay literal');
    assert.equal(prompt.attachments.length, 2);
    assert.deepEqual(result.params.input[1], { type: 'localImage', path: prompt.attachments[0].path });
    assert.deepEqual(result.params.input[2], original.params.input[2]);
    assert.deepEqual(await readFile(prompt.attachments[0].path), png);
    assert.equal((await stat(prompt.attachments[0].path)).mode & 0o777, 0o600);
    await rm(source, { recursive: true });
    assert.deepEqual(await readFile(prompt.attachments[0].path), png, 'history survives source Temp removal');
    assert.match(await readFile(prompt.attachments[1].path, 'utf8'), /%PDF/);
  });
}

test('local paths, inline images and unrelated protocol messages pass through unchanged', async () => {
  const messages = [
    { id: 7, method: 'initialize', params: { clientInfo: { name: 'desktop' } } },
    { id: 'approval', result: { decision: 'accept' } },
    { method: 'initialized', params: {} },
    { id: 8, method: 'turn/start', params: { input: composerInput('hello', [{ name: 'a.png', path: '/persist/a.png', image: true }]) } },
    { id: 9, method: 'turn/steer', params: { input: [{ type: 'image', url: 'data:image/png;base64,AAAA' }] } },
    { id: 10, method: 'fs/readFile', params: { path: 'C:/unchanged' } },
  ];
  for (const message of messages) assert.equal(await handoffAttachments(message, async () => { throw new Error('must not stage'); }), message);
});

test('unavailable transfers and annotated text reject the request before images are forwarded', async () => {
  const file = { name: 'a.png', path: 'C:\\Temp\\a.png', image: true };
  const input = composerInput('Inspect.', [file]);
  await assert.rejects(handoffAttachments({ method: 'turn/start', params: { input } }), /need file transfer/);
  await assert.rejects(handoffAttachments({ method: 'turn/start', params: { input } }, async () => { throw new Error('source missing'); }), /source missing/);
  await assert.rejects(handoffAttachments({ method: 'turn/start', params: { input: [
    { ...input[0], text_elements: [{ byteRange: { start: 0, end: 10 } }] }, input[1],
  ] } }, async () => '/persist/a.png'), /positional text annotations/);
});

test('copying rejects missing, non-file and oversized sources, and separates equal names', async t => {
  const root = await mkdtemp(join(tmpdir(), 'yard-copy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const destination = join(root, 'attachments');
  await assert.rejects(copyAttachment(join(root, 'missing'), 'a.png', destination), /ENOENT/);
  await assert.rejects(copyAttachment(root, 'a.png', destination), /regular file/);
  const source = join(root, 'a.png');
  await writeFile(source, 'first');
  const a = await copyAttachment(source, 'same.png', destination);
  await writeFile(source, 'second');
  const b = await copyAttachment(source, 'same.png', destination);
  assert.notEqual(a, b);
  assert.equal(await readFile(a, 'utf8'), 'first');
  assert.equal(await readFile(b, 'utf8'), 'second');
  const large = await open(source, 'r+');
  await large.truncate(64 * 1024 * 1024 + 1); await large.close();
  await assert.rejects(copyAttachment(source, 'large.png', destination), /64 MiB/);
});

test('the shared connection preserves handshake RPC, ordering, approvals and IDs; failed staging stays local', async t => {
  const root = await mkdtemp(join(tmpdir(), 'yard-forward-'));
  const backend = createServer();
  const sockets = new WebSocketServer({ server: backend });
  backend.listen(join(root, 'codex.sock')); await once(backend, 'listening');
  t.after(async () => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close(); await new Promise<void>(done => backend.close(() => done()));
    await rm(root, { recursive: true, force: true });
  });
  const received: unknown[] = [];
  const connection = once(sockets, 'connection');
  let release!: () => void;
  const copying = new Promise<void>(done => { release = done; });
  let beganCopy!: () => void;
  const began = new Promise<void>(done => { beganCopy = done; });
  const forwarder = await createSharedBackendForwarder({ socketPath: join(root, 'codex.sock'), port: 0,
    stageAttachment: async path => {
      if (path.includes('missing')) throw new Error('source missing');
      beganCopy();
      await copying; return '/persist/a.png';
    } });
  t.after(() => forwarder.close());
  async function rejected(headers: Record<string, string>) {
    return new Promise<number>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${forwarder.port}/rpc`, { headers });
      socket.on('unexpected-response', (_request, response) => { response.resume(); resolve(response.statusCode!); socket.terminate(); });
      socket.on('open', () => { socket.terminate(); reject(new Error('Unsafe connection accepted')); });
      socket.on('error', () => {});
    });
  }
  assert.equal(await rejected({ Origin: 'https://example.invalid' }), 403);
  assert.equal(await rejected({ Host: 'example.invalid' }), 403);
  assert.equal(sockets.clients.size, 0, 'rejected clients must not reach the daemon');
  const client = new WebSocket(`ws://127.0.0.1:${forwarder.port}/rpc`);
  const inbox: unknown[] = [];
  client.on('message', data => inbox.push(JSON.parse(String(data))));
  await once(client, 'open');
  t.after(() => client.terminate());
  const upstream = (await connection)[0] as WebSocket;
  upstream.on('message', data => {
    const message = JSON.parse(String(data)); received.push(message);
    if (message.method === 'initialize') upstream.send(JSON.stringify({ id: message.id, result: { userAgent: 'fixture' } }));
  });
  async function until(check: () => boolean) {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (check()) return;
      await new Promise(done => setTimeout(done, 10));
    }
    assert.fail('Timed out waiting for protocol frames');
  }
  const init = { id: 'app-init', method: 'initialize', params: { clientInfo: { name: 'App' }, capabilities: { experimentalApi: true } } };
  client.send(JSON.stringify(init));
  await until(() => inbox.length === 1);
  assert.deepEqual(received[0], init);
  assert.deepEqual(inbox[0], { id: init.id, result: { userAgent: 'fixture' } });
  const prompt = { id: 701, method: 'turn/start', params: { input: composerInput('Inspect.', [{ name: 'a.png', path: 'C:/Temp/a.png', image: true }]) } };
  client.send(JSON.stringify(prompt));
  client.send(JSON.stringify({ method: 'initialized' }));
  await began;
  assert.equal(received.length, 1, 'ordinary input and notifications wait for complete attachment IO');
  const approval = { id: 'server-approval', method: 'item/commandExecution/requestApproval', params: { command: 'fixture' } };
  upstream.send(JSON.stringify(approval));
  await until(() => inbox.length === 2);
  assert.deepEqual(inbox[1], approval);
  const accepted = { id: approval.id, result: { decision: 'accept' } };
  client.send(JSON.stringify(accepted));
  await until(() => received.length === 2);
  assert.deepEqual(received[1], accepted, 'an approval response bypasses a different request’s blocked attachment IO');
  release();
  await until(() => received.length === 4);
  assert.equal((received[2] as typeof prompt).id, 701);
  assert.deepEqual((received[2] as typeof prompt).params.input[1], { type: 'localImage', path: '/persist/a.png' });
  assert.deepEqual(received[3], { method: 'initialized' });
  client.send(JSON.stringify({ id: 'failed-image', method: 'thread/queue/add', params: {
    input: [{ type: 'localImage', path: 'C:/Temp/missing.png' }],
  } }));
  await until(() => inbox.length === 3);
  assert.match(JSON.stringify(inbox[2]), /failed-image.*source missing/);
  assert.equal(received.length, 4, 'the broken input never reaches the model backend');
  client.send(JSON.stringify({ id: 702, method: 'thread/list', params: {} }));
  await until(() => received.length === 5);
  assert.equal((received[4] as { id: number }).id, 702, 'the connection remains usable after a transfer failure');
});
