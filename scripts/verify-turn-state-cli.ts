// Disposable real CLI, trusted fixture hooks and a loopback model. No account.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CodexConnection } from '../lib/codex.ts';
import type { RpcMessage, ThreadSummary } from '../lib/codex-protocol.ts';
import { record } from '../src/native/protocol.ts';
import { readHookRun } from '../src/workspace/turn-state-events.ts';
import { createCliResponsesFixture } from './cli-responses-fixture.ts';

const root = await mkdtemp('/tmp/yard-turn-state-cli-'), codexHome = join(root, 'codex');
const output = resolve('.local/turn-state-cli');
await Promise.all([mkdir(codexHome), mkdir(output, { recursive: true })]);
const provider = await createCliResponsesFixture(() => ({ text: 'Real CLI fixture reply' }));
await writeFile(join(codexHome, 'config.toml'), `model = "gpt-5.2-codex"
model_provider = "fixture"
approval_policy = "never"
sandbox_mode = "danger-full-access"
[features]
code_mode = false
[model_providers.fixture]
name = "Turn state fixture"
base_url = "http://127.0.0.1:${provider.port}/v1"
wire_api = "responses"
requires_openai_auth = false
`);
const hookFile = join(root, 'fixture-hook.mjs');
await writeFile(hookFile, `import {readFile,writeFile} from 'node:fs/promises';
let input='';for await (const chunk of process.stdin) input+=chunk;
const event=JSON.parse(input);
if(event.hook_event_name==='UserPromptSubmit' && event.prompt?.includes('BLOCK_FIXTURE')) {
 process.stderr.write('REAL_PROMPT_BLOCKED');process.exitCode=2;
} else if(event.hook_event_name==='Stop') {
 const marker=${JSON.stringify(join(root, 'stopped-once'))};
 try {await readFile(marker);} catch {await writeFile(marker,'1');console.log(JSON.stringify({decision:'block',reason:'REAL_STOP_HOOK_FEEDBACK'}));}
}
`);
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
await writeFile(join(codexHome, 'hooks.json'), JSON.stringify({ hooks: Object.fromEntries(['UserPromptSubmit', 'Stop'].map(event =>
  [event, [{ hooks: [{ type: 'command', command: quote(process.execPath) + ' ' + quote(hookFile) }] }]])) }));
const socketPath = join(root, 'backend.sock');
const child = spawn(process.env.AGENTS_TEST_CODEX_BIN ?? 'codex', ['app-server', '--listen', 'unix://' + socketPath], {
  cwd: root, env: { PATH: process.env.PATH, CODEX_HOME: codexHome, LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'],
});
let log = ''; for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log = (log + chunk).slice(-16000); });
const connection = new CodexConnection(socketPath, { cwd: root }), events: RpcMessage[] = [];
connection.on('message', message => events.push(message));
const report: Record<string, unknown> = {};
async function until(check: () => boolean, name: string) {
  for (let attempt = 0; attempt < 300; attempt++) { if (check()) return; await delay(100); }
  throw new Error('Timed out: ' + name);
}
try {
  for (let attempt = 0; ; attempt++) {
    try { await access(socketPath); break; }
    catch { if (attempt >= 200 || child.exitCode !== null) throw new Error(log || 'CLI listener timed out'); await delay(100); }
  }
  await connection.connect(); report.cli = connection.server?.userAgent;
  const listed = await connection.request<{ data: { hooks: { key: string; currentHash: string; trustStatus: string }[] }[] }>('hooks/list', { cwds: [root] });
  const hooks = listed.data.flatMap(entry => entry.hooks); assert.equal(hooks.length, 2);
  await connection.request('config/batchWrite', { reloadUserConfig: true, edits: hooks.map(hook => ({
    keyPath: 'hooks.state.' + JSON.stringify(hook.key) + '.trusted_hash', value: hook.currentHash, mergeStrategy: 'upsert',
  })) }, { mutating: true });
  const { thread } = await connection.request<{ thread: ThreadSummary }>('thread/start', { cwd: root, historyMode: 'paginated' }, { mutating: true });
  await connection.request('turn/start', { threadId: thread.id,
    input: [{ type: 'text', text: 'REAL_HOOK_FIXTURE', text_elements: [] }] }, { mutating: true });
  await until(() => events.some(message => message.method === 'turn/completed' && record(message.params).threadId === thread.id), 'completed fixture turn');
  const observed = () => events.filter(message => message.method === 'hook/completed').map(message => ({
    threadId: record(message.params).threadId, turnId: record(message.params).turnId,
    run: readHookRun(record(message.params).run),
  }));
  assert.ok(observed().some(entry => entry.run?.eventName === 'userPromptSubmit' && entry.run.status === 'completed'));
  assert.ok(observed().some(entry => entry.run?.eventName === 'stop' && entry.run.entries.some(item => item.text.includes('REAL_STOP_HOOK_FEEDBACK'))));
  const before = provider.requests;
  await connection.request('turn/start', { threadId: thread.id,
    input: [{ type: 'text', text: 'BLOCK_FIXTURE', text_elements: [] }] }, { mutating: true }).catch(() => {});
  await until(() => observed().some(entry => entry.run?.eventName === 'userPromptSubmit' && entry.run.status === 'blocked'), 'blocked admission hook');
  assert.equal(provider.requests, before);
  assert.ok(observed().some(entry => typeof entry.turnId === 'string' && entry.run?.status === 'blocked'));
  report.hooks = observed(); report.modelRequests = provider.requests; report.completed = true;
  console.log(JSON.stringify({ cli: report.cli, completed: true, checks: ['real hook completion', 'Stop feedback', 'blocked admission turn', 'blocked prompt makes no model request'] }));
} catch (error) {
  report.error = String(error); report.cliLog = log; report.events = events;
  throw error;
} finally {
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2));
  connection.close(); child.kill('SIGTERM'); provider.server.closeAllConnections();
  await new Promise<void>(resolve => provider.server.close(() => resolve())); await rm(root, { recursive: true, force: true });
}
