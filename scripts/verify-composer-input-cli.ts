// Synthetic input against an isolated real CLI and a loopback Responses provider.
import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { CodexConnection } from '../lib/codex.ts';
import type { ThreadResponse } from '../lib/codex-protocol.ts';
import { deepseekModels } from '../src/native/deepseek-models.ts';
import { record } from '../src/native/protocol.ts';
import { attachedPrompt, composerInput } from '../src/workspace/composer-input.ts';
import { referenceMarkup } from '../src/workspace/composer-references.ts';
import { createCliResponsesFixture } from './cli-responses-fixture.ts';

type Observation = { texts: string[]; audio: { mime: string; bytes: Buffer }[] };
const output = resolve('.local/composer-input-cli/result.json');
const root = await mkdtemp(join(tmpdir(), 'yard-input-cli-'));
const codexHome = join(root, 'codex'), workspace = join(root, 'workspace'), temporary = join(root, 'tmp');
const binary = process.env.AGENTS_TEST_CODEX_BIN ?? 'codex';
// Whitelist environment entries so personal auth, profiles, proxies and CODEX
// overrides cannot change this fixture's configuration or model requests.
const environment: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: root, CODEX_HOME: codexHome,
  LANG: 'C.UTF-8', TMPDIR: temporary, XDG_CONFIG_HOME: join(root, 'config'), XDG_CACHE_HOME: join(root, 'cache') };
let provider: Awaited<ReturnType<typeof createCliResponsesFixture>> | undefined;
let child: ChildProcess | undefined, connection: CodexConnection | undefined;
let interrupted = false;
const interrupt = () => { interrupted = true; };
process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
const report: Record<string, unknown> = { ok: false, provider: 'loopback Responses fixture',
  modelCapabilities: 'Synthetic catalog; this verifies CLI transport, not a published model’s audio support.' };

function observe(body: string): Observation {
  const input = record(JSON.parse(body)).input;
  const content = (Array.isArray(input) ? input : []).flatMap(value => {
    const item = record(value);
    return item.role === 'user' && Array.isArray(item.content) ? item.content.map(record) : [];
  });
  return { texts: content.flatMap(part => typeof part.text === 'string' ? [part.text] : []),
    audio: content.flatMap(part => {
      const match = part.type === 'input_audio' && typeof part.audio_url === 'string'
        ? /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(part.audio_url) : null;
      return match ? [{ mime: match[1]!, bytes: Buffer.from(match[2]!, 'base64') }] : [];
    }) };
}

function wavFixture() {
  const samples = 1_600, wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16_000, 24); wav.writeUInt32LE(32_000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  for (let sample = 0; sample < samples; sample++) wav.writeInt16LE(Math.round(800 * Math.sin(sample * 440 * Math.PI * 2 / 16_000)), 44 + sample * 2);
  return wav;
}

function userContent(response: ThreadResponse) {
  const message = response.thread.turns.flatMap(turn => turn.items).filter(item => item.type === 'userMessage').at(-1);
  assert.ok(message && Array.isArray(message.content), 'Persisted user message must retain its native content.');
  return message.content as unknown[];
}

async function stopCli(cliProcess: ChildProcess) {
  if (!cliProcess.pid) return;
  let stopped = cliProcess.exitCode !== null || cliProcess.signalCode !== null;
  const exited = stopped ? Promise.resolve() : new Promise<void>(done => cliProcess.once('exit', () => { stopped = true; done(); }));
  function kill(signal: NodeJS.Signals) {
    try { process.kill(-cliProcess.pid!, signal); }
    catch (error) { if (record(error).code !== 'ESRCH') throw error; }
  }
  kill('SIGTERM');
  await Promise.race([exited, delay(2_000, undefined, { ref: false })]);
  if (!stopped) { kill('SIGKILL'); await exited; }
}

try {
  await Promise.all([codexHome, workspace, temporary, environment.XDG_CONFIG_HOME!, environment.XDG_CACHE_HOME!]
    .map(path => mkdir(path, { recursive: true })));
  report.cli = (await promisify(execFile)(binary, ['--version'], { cwd: workspace, env: environment })).stdout.trim();
  const observations: Observation[] = [];
  provider = await createCliResponsesFixture(body => {
    observations.push(observe(body)); return { text: 'Composer input fixture complete.' };
  });
  const supportedModel = 'composer-audio-supported', unsupportedModel = 'composer-audio-unsupported';
  const catalog = join(codexHome, 'models.json');
  await writeFile(catalog, JSON.stringify({ models: [supportedModel, unsupportedModel].map((slug, index) => ({
    ...deepseekModels[0], slug, display_name: slug, shell_type: 'unified_exec',
    input_modalities: index ? ['text', 'image'] : ['text', 'image', 'audio'],
  })) }), { mode: 0o600 });
  await writeFile(join(codexHome, 'config.toml'), [
    'model = ' + JSON.stringify(supportedModel), 'model_provider = "fixture"', 'model_catalog_json = ' + JSON.stringify(catalog),
    'approval_policy = "never"', 'sandbox_mode = "read-only"', '[features]', 'code_mode = false',
    '[model_providers.fixture]', 'name = "Composer input fixture"',
    'base_url = "http://127.0.0.1:' + provider.port + '/v1"', 'wire_api = "responses"', 'requires_openai_auth = false',
  ].join('\n'), { mode: 0o600 });
  const socketPath = join(root, 'backend.sock');
  child = spawn(binary, ['app-server', '--listen', 'unix://' + socketPath], {
    cwd: workspace, env: environment, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let spawnError: Error | undefined;
  child.on('error', error => { spawnError = error; });
  child.stdout?.resume(); child.stderr?.resume();
  async function until(check: () => boolean | Promise<boolean>, description: string) {
    for (let attempt = 0; attempt < 300; attempt++) {
      if (interrupted) throw new Error('Composer input CLI verification interrupted.');
      if (spawnError) throw spawnError;
      if (child?.exitCode !== null || child.signalCode !== null) throw new Error('Isolated CLI exited before ' + description + '.');
      if (await check()) return;
      await delay(50);
    }
    throw new Error('Timed out: ' + description);
  }
  await until(async () => { try { await access(socketPath); return true; } catch { return false; } }, 'CLI startup');
  const control = connection = new CodexConnection(socketPath, { cwd: workspace, timeout: 15_000 });
  await control.connect();
  const completed = new Map<string, Record<string, unknown>>();
  control.on('message', message => {
    const params = record(message.params);
    if (message.method === 'turn/completed' && typeof params.threadId === 'string') completed.set(params.threadId, record(params.turn));
  });
  const modelPage = await control.request('model/list', {});
  for (const [modelId, audio] of [[supportedModel, true], [unsupportedModel, false]] as const) {
    const model = record(modelPage.data.find(item => item.id === modelId));
    assert.ok(Array.isArray(model.inputModalities), 'model/list must advertise input modalities.');
    assert.equal(model.inputModalities.includes('audio'), audio);
  }
  async function turn(model: string, input: ReturnType<typeof composerInput>) {
    const { thread } = await control.request('thread/start', { cwd: workspace, model, historyMode: 'paginated' }, { mutating: true });
    await control.request('turn/start', { threadId: thread.id, input }, { mutating: true });
    await until(() => completed.has(thread.id), 'fixture turn completion');
    assert.equal(completed.get(thread.id)?.status, 'completed');
    return control.request('thread/read', { threadId: thread.id, includeTurns: true });
  }
  const app = { kind: 'app' as const, label: 'Fixture 应用🙂', path: 'app://connector_fixture' };
  const markup = referenceMarkup(app), prefix = 'COMPOSER_APP_NATIVE 中文🙂 ', appText = prefix + markup + ' 尾文。';
  const appInput = composerInput(appText);
  const range = { start: Buffer.byteLength(prefix), end: Buffer.byteLength(prefix + markup) };
  assert.deepEqual(appInput[0].text_elements, [{ byteRange: range, placeholder: '@' + app.label }]);
  const appHistory = await turn(supportedModel, appInput);
  assert.deepEqual(userContent(appHistory), appInput);
  assert.equal(Buffer.from(appInput[0].text).subarray(range.start, range.end).toString('utf8'), markup);
  assert.ok(observations.some(observation => observation.texts.includes(appText)), 'Model input must retain the explicit app link.');
  report.app = { nativeMentionPersisted: true, utf8AnnotationPreserved: true, markdownReachedModel: true,
    connectorActivation: 'Not exercised; the app id is synthetic and no account is used.' };

  const wav = wavFixture(), path = join(workspace, '录音.wav');
  await writeFile(path, wav);
  for (const [model, supportsAudio] of [[supportedModel, true], [unsupportedModel, false]] as const) {
    const marker = supportsAudio ? 'COMPOSER_AUDIO_SUPPORTED' : 'COMPOSER_AUDIO_UNSUPPORTED';
    const input = composerInput(marker + ' 请听录音。', [{ name: '录音.wav', path, image: false, audio: true }]);
    const start = observations.length, history = await turn(model, input), content = userContent(history);
    assert.deepEqual(content, input, 'Native localAudio must survive history.');
    const parsed = attachedPrompt(String(record(content[0]).text));
    assert.deepEqual(composerInput(parsed.text, parsed.attachments), input, 'History must restore the audio attachment.');
    const captured = observations.slice(start);
    assert.equal(captured.length, 1, 'Each turn must reach the loopback model exactly once.');
    const observation = captured[0]!;
    if (supportsAudio) {
      assert.equal(observation.audio.length, 1, 'Audio-capable model must receive input_audio bytes.');
      assert.equal(observation.audio[0]!.mime, 'audio/wav');
      assert.deepEqual(observation.audio[0]!.bytes, wav, 'Model input must contain the exact source WAV bytes.');
    } else {
      assert.deepEqual(observation.audio, [], 'A model without audio support must not receive input_audio.');
      assert.ok(observation.texts.some(text => text.includes('audio content omitted because you do not support audio input')),
        'CLI must explicitly mark the unsupported audio as omitted.');
    }
    report[supportsAudio ? 'audioSupported' : 'audioUnsupported'] = { nativeAudioPersisted: true, attachmentRestored: true,
      modelReceivedAudio: supportsAudio, omissionExplained: !supportsAudio, ...(supportsAudio ? { bytes: wav.length,
        sha256: createHash('sha256').update(wav).digest('hex') } : {}) };
  }
  report.requests = observations.length;
  report.ok = true;
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  connection?.close();
  const cleanup = await Promise.allSettled([
    child ? stopCli(child) : Promise.resolve(),
    provider ? new Promise<void>(done => { provider!.server.close(() => done()); provider!.server.closeAllConnections(); }) : Promise.resolve(),
  ]);
  await rm(root, { recursive: true, force: true });
  process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
  const failure = cleanup.find(result => result.status === 'rejected');
  if (failure?.status === 'rejected') { report.ok = false; report.cleanupError = String(failure.reason); process.exitCode = 1; }
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify({ ...report, artifact: '.local/composer-input-cli/result.json' }, null, 2));
}
