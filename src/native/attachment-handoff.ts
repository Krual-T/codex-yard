import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, rm } from 'node:fs/promises';
import { release } from 'node:os';
import { join, win32 } from 'node:path';
import { promisify } from 'node:util';
import { isRecord } from '../../lib/codex-protocol.ts';
import { attachedPrompt, composerInput } from '../workspace/composer-input.ts';
import { referenceTextElements } from '../workspace/composer-references.ts';
import { fileTransferLimit } from './file-limits.ts';

const execute = promisify(execFile);
const inputMethods = new Set(['turn/start', 'turn/steer', 'thread/queue/add']);
export const windowsAttachmentPath = (path: string) => /^(?:[a-z]:[\\/]|\\\\)/i.test(path);
export type StageAttachment = (path: string) => Promise<string>;

/** Only the explicitly selected, same-machine Windows/WSL connection can resolve Windows paths. */
export function windowsWslAttachmentStager(directory: string): StageAttachment {
  if (process.platform !== 'linux' || !/microsoft/i.test(release())) {
    throw new Error('Windows attachment handoff requires a WSL backend on the same Windows machine.');
  }
  return async source => {
    const { stdout } = await execute('wslpath', ['-a', '-u', source], { timeout: 8000, maxBuffer: 16 * 1024 });
    const path = stdout.trimEnd();
    if (!path.startsWith('/')) throw new Error('WSL did not return an absolute attachment path.');
    return copyAttachment(path, win32.basename(source), directory);
  };
}

/** Publish a private backend-owned copy only after the entire bounded file has been written. */
export async function copyAttachment(source: string, name: string, directory: string) {
  if (!name || name === '.' || name === '..' || /[\/\\\u0000-\u001f]/.test(name)) throw new Error('Invalid attachment filename.');
  const input = await open(source, constants.O_RDONLY | constants.O_NONBLOCK);
  let target: string | undefined;
  try {
    const info = await input.stat();
    if (!info.isFile()) throw new Error('The attachment is not a regular file.');
    if (info.size > fileTransferLimit) throw new Error('The attachment exceeds 64 MiB.');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    target = await mkdtemp(join(directory, 'handoff-'));
    const path = join(target, name);
    const output = await open(path, 'wx', 0o600);
    try {
      let size = 0;
      for await (const chunk of input.createReadStream({ autoClose: false })) {
        size += chunk.length;
        if (size > fileTransferLimit) throw new Error('The attachment exceeds 64 MiB.');
        await output.writeFile(chunk);
      }
    } finally { await output.close(); }
    return path;
  } catch (error) {
    if (target) await rm(target, { recursive: true, force: true });
    throw error;
  } finally { await input.close(); }
}

/** Retain every protocol field and user-authored text; replace only recognized attachment references. */
export async function handoffAttachments(message: unknown, stage?: StageAttachment): Promise<unknown> {
  if (!isRecord(message) || !inputMethods.has(String(message.method)) || !isRecord(message.params) ||
      !Array.isArray(message.params.input)) return message;
  const staged = new Map<string, Promise<string>>();
  function path(source: string) {
    if (!windowsAttachmentPath(source)) return Promise.resolve(source);
    let result = staged.get(source);
    if (!result) {
      result = (async () => {
        if (/[\u0000-\u001f]/.test(source)) throw new Error('Invalid Windows attachment path.');
        if (!stage) throw new Error('Windows attachments need file transfer. Use Yard uploads, or enable Windows/WSL handoff on the same machine.');
        return stage(source);
      })();
      staged.set(source, result);
    }
    return result;
  }
  const input = [];
  for (const part of message.params.input) {
    if (!isRecord(part)) { input.push(part); continue; }
    if ((part.type === 'localImage' || part.type === 'localAudio') && typeof part.path === 'string') {
      input.push({ ...part, path: await path(part.path) });
    } else if (part.type === 'text' && typeof part.text === 'string') {
      const prompt = attachedPrompt(part.text);
      if (!prompt.attachments.some(file => windowsAttachmentPath(file.path))) { input.push(part); continue; }
      if (Array.isArray(part.text_elements) && part.text_elements.length) {
        const references = referenceTextElements(part.text);
        if (part.text_elements.length !== references.length || !part.text_elements.every((element, index) => {
          const expected = references[index];
          return isRecord(element) && isRecord(element.byteRange) && expected &&
            Object.keys(element).every(key => key === 'byteRange' || key === 'placeholder') &&
            Object.keys(element.byteRange).every(key => key === 'start' || key === 'end') &&
            element.byteRange.start === expected.byteRange.start && element.byteRange.end === expected.byteRange.end &&
            element.placeholder === expected.placeholder;
        })) throw new Error('This attachment has positional text annotations. Upload it through Yard to preserve the message.');
      }
      const files = [];
      for (const file of prompt.attachments) files.push({ ...file, path: await path(file.path) });
      const rewritten = composerInput(prompt.text, files)[0];
      input.push({ ...part, text: rewritten.text, text_elements: rewritten.text_elements });
    } else input.push(part);
  }
  return staged.size ? { ...message, params: { ...message.params, input } } : message;
}
