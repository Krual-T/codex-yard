import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { windowsWslAttachmentStager } from '../src/native/attachment-handoff.ts';
import { createSharedBackendForwarder } from '../src/native/shared-backend.ts';

const { values } = parseArgs({ options: {
  socket: { type: 'string' }, port: { type: 'string', default: '18766' },
  'attachment-directory': { type: 'string' }, 'pid-file': { type: 'string' },
  'windows-wsl-attachments': { type: 'boolean', default: false },
} });
const home = process.env.CODEX_HOME || join(homedir(), '.codex');
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port must be between 1 and 65535.');
const forwarder = await createSharedBackendForwarder({
  socketPath: values.socket || join(home, 'app-server-control/app-server-control.sock'), port,
  stageAttachment: values['windows-wsl-attachments']
    ? windowsWslAttachmentStager(resolve(values['attachment-directory'] || join(home, 'attachments'))) : undefined,
});
const pidFile = values['pid-file'];
if (pidFile) {
  await mkdir(dirname(pidFile), { recursive: true, mode: 0o700 });
  await writeFile(pidFile, String(process.pid), { mode: 0o600 });
}
console.log(`Shared backend listening on 127.0.0.1:${forwarder.port}`);
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await forwarder.close();
  if (pidFile) await rm(pidFile, { force: true });
}
process.on('SIGTERM', () => { void stop(); });
process.on('SIGINT', () => { void stop(); });
