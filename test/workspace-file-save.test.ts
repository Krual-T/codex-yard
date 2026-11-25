import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createFiles } from '../src/native/files.ts';
import { fileDaemonFixture } from './file-daemon-fixture.ts';

test('Office save preserves host and loaded revision, rejects conflicts and retains uncertain writes', async t => {
  const directory = await mkdtemp('/tmp/yard-office-save-');
  t.after(() => rm(directory, { recursive: true, force: true }));
  const hostId = 'remote-ssh-office', run = promisify(execFile), calls: string[] = [];
  let loseReply = false;
  const daemon = fileDaemonFixture();
  const files = createFiles({ dataDir: directory, workspace: directory,
    hosts: new Map([[hostId, { hostId, displayName: 'fixture', sshAlias: 'fixture', sshHost: 'fixture', sshPort: null, identity: null }]]),
    request: async (id, method, params, mutating) => {
      const result = await daemon(method, params);
      if (method === 'fs/writeFile') {
        assert.equal(mutating, true); calls.push(id);
        if (loseReply) throw new Error('Connection lost after write');
      }
      return result;
    },
    remoteCommand: async (_host, command, maxBytes) => (await run('/bin/sh', ['-c', command], { encoding: 'buffer', maxBuffer: maxBytes + 1 })).stdout });
  const server = createServer((request, response) => {
    void files.http(request, response, new URL(request.url!, 'http://fixture')).then(handled => {
      if (!handled) { response.writeHead(404); response.end(); }
    }).catch(error => { response.writeHead(400); response.end(JSON.stringify({ error: error.message })); });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { files.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const path = join(directory, 'document.xlsx'); await writeFile(path, 'original');
  const open = async (owner = 'local', target = path) => {
    const response = await fetch(origin + '/api/files/content?' + new URLSearchParams({ hostId: owner, path: target }));
    await response.arrayBuffer(); return response.headers.get('x-yard-file-revision');
  };
  const save = (revision: string | null, text: string, owner = 'local', target = path) => fetch(origin + '/api/files/save', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ hostId: owner, path: target, expectedRevision: revision, base64: Buffer.from(text).toString('base64') }),
  });
  let revision = await open(); assert.ok(revision);
  assert.equal((await save(revision, 'wrong host', hostId)).status, 409);
  assert.equal(await readFile(path, 'utf8'), 'original');
  const other = join(directory, 'other.xlsx'); await writeFile(other, 'original');
  assert.equal((await save(revision, 'wrong target', 'local', other)).status, 409);
  const remoteRevision = await open(hostId); assert.ok(remoteRevision);
  const response = await save(remoteRevision, 'saved on remote', hostId);
  assert.equal(response.status, 200); revision = (await response.json() as { revision: string }).revision;
  assert.equal(calls.at(-1), hostId); assert.equal(await readFile(path, 'utf8'), 'saved on remote');
  const next = await save(revision, 'second save', hostId); assert.equal(next.status, 200);
  assert.equal((await save(revision, 'replay', hostId)).status, 409);
  revision = await open(); await writeFile(path, 'peer changed');
  assert.equal((await save(revision, 'overwrite peer')).status, 409);
  assert.equal(await readFile(path, 'utf8'), 'peer changed');
  revision = await open(); loseReply = true;
  assert.equal((await save(revision, 'saved despite lost reply')).status, 400);
  assert.equal(await readFile(path, 'utf8'), 'saved despite lost reply');
  assert.equal((await save(revision, 'repeat after lost reply')).status, 409);
  const alias = join(directory, 'alias.xlsx'); await symlink(path, alias);
  assert.equal((await save(await open('local', alias), 'through symlink', 'local', alias)).status, 400);
  const macro = join(directory, 'macro.xlsm'); await writeFile(macro, 'macro');
  assert.equal(await open('local', macro), null);
});
