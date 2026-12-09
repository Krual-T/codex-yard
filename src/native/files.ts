import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { SshHost } from './ssh.ts';
import type { ObjectValue } from './protocol.ts';
import { fileTransferLimit, previewLimit } from './file-limits.ts';
import { record } from './protocol.ts';
import { visualizationSandboxPolicy } from './visualizations.ts';

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const runFile = promisify(execFile);
interface Metadata { isFile: boolean; isDirectory: boolean; sizeBytes: number; mtimeMs: number; createdAtMs: number | null }
interface DaemonMetadata { isFile: boolean; isDirectory: boolean; isSymlink: boolean; modifiedAtMs: number; createdAtMs: number }
interface DaemonEntry { fileName: string; isDirectory: boolean; isFile: boolean }
export type FileRequest = (hostId: string, method: string, params: ObjectValue, mutating?: boolean) => Promise<unknown>;
export type RemoteFileCommand = (host: SshHost, command: string, maxBytes: number, signal: AbortSignal, input?: Buffer) => Promise<Buffer>;

// Permission errors and daemon timeouts must not become an absent path.
function missing(error: unknown) {
  const value = error as { code?: unknown; message?: string };
  return value.code === 'ENOENT' || value.code === 'ENOTDIR' || /\(os error (2|20)\)/.test(value.message ?? '');
}

// Non-interactive SSH uses the same registered profile as the daemon transport.
// Frame stdout so login banners cannot become part of a downloaded binary.
export const remoteFileCommand: RemoteFileCommand = (host, command, maxBytes, signal, input) => new Promise((done, reject) => {
  const marker = 'AW_FILE_' + randomBytes(16).toString('hex') + '\0';
  const args = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8'];
  if (!host.sshAlias && host.identity) args.push('-i', host.identity);
  if (!host.sshAlias && host.sshPort) args.push('-p', String(host.sshPort));
  args.push('--', host.sshAlias || host.sshHost, 'exec /bin/sh -c ' + quote(`LC_ALL=C; export LC_ALL; printf '%s\\0' ${quote(marker.slice(0, -1))}; ${command}`));
  const child = execFile('ssh', args, { encoding: 'buffer', maxBuffer: maxBytes + 256 * 1024, timeout: input ? 120_000 : 30_000, signal }, (error, stdout, stderr) => {
    if (error) { reject(new Error('SSH 文件操作失败：' + (stderr.toString().trim().slice(-1000) || error.message))); return; }
    const at = stdout.indexOf(marker);
    if (at < 0) { reject(new Error('SSH 文件响应缺少边界')); return; }
    const bytes = stdout.subarray(at + Buffer.byteLength(marker));
    if (bytes.length > maxBytes) { reject(new Error('文件响应超出大小限制')); return; }
    done(bytes);
  });
  // Upload bytes use SSH stdin, avoiding the daemon's JSON/Base64 frame limit.
  child.stdin!.on('error', reject); child.stdin!.end(input);
});

export function contentKind(bytes: Uint8Array, partial = false): 'text' | 'binary' | 'image' | 'pdf' {
  const mime = mediaType('', Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  return isUtf8Text(bytes, partial) ? 'text' : 'binary';
}

function isUtf8Text(bytes: Uint8Array, partial = false) {
  if (bytes.some(byte => byte < 32 && byte !== 9 && byte !== 10 && byte !== 12 && byte !== 13)) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: partial }); return true; }
  catch { return false; }
}

function mediaType(path: string, bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (/^GIF8[79]a/.test(bytes.subarray(0, 6).toString())) return 'image/gif';
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (bytes.subarray(0, 2).toString() === 'BM') return 'image/bmp';
  if (bytes.subarray(0, 4).equals(Buffer.from([73, 73, 42, 0])) || bytes.subarray(0, 4).equals(Buffer.from([77, 77, 0, 42]))) return 'image/tiff';
  if (bytes.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0]))) return 'image/x-icon';
  if (bytes.subarray(4, 8).toString() === 'ftyp' && ['avif', 'avis'].includes(bytes.subarray(8, 12).toString())) return 'image/avif';
  if (bytes.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  const text = bytes.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  if (text.startsWith('<svg') || text.startsWith('<?xml') && text.includes('<svg')) return 'image/svg+xml';
  const types: Record<string, string> = { '.svg': 'image/svg+xml', '.avif': 'image/avif', '.ico': 'image/x-icon', '.pdf': 'application/pdf', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.txt': 'text/plain', '.md': 'text/markdown', '.markdown': 'text/markdown', '.json': 'application/json',
    '.html': 'text/html', '.htm': 'text/html', '.csv': 'text/csv', '.tsv': 'text/tab-separated-values',
    '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsm': 'application/vnd.ms-excel.sheet.macroEnabled.12',
    '.ppt': 'application/vnd.ms-powerpoint', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
  return types[extname(path).toLowerCase()] || 'application/octet-stream';
}

function within(root: string, path: string) { const relative = posix.relative(root, path); return relative !== '..' && !relative.startsWith('../') && !posix.isAbsolute(relative); }
function limit(value: unknown, fallback: number) {
  if (value == null) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('无效的文件大小限制');
  return Math.min(value, fallback);
}
function filename(value: unknown) {
  if (typeof value !== 'string' || !value || value === '.' || value === '..' || /[\0\r\n/\\]/.test(value)) throw new Error('无效的文件名');
  return value;
}
function fileJson(response: ServerResponse, status: number, data: ObjectValue) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data)); return true;
}
async function readFileJson(request: IncomingMessage, maxBytes: number) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new Error('需要 JSON 文件操作请求');
  let size = 0; const chunks: Buffer[] = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) { request.resume(); throw new Error('文件操作请求超出大小限制'); }
    chunks.push(chunk);
  }
  return record(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}

export const fileEndpoints = new Set(['workspace-directory-entries', 'remote-workspace-directory-entries', 'read-file', 'read-file-metadata', 'read-file-binary', 'paths-exist', 'workspace-files', 'ensure-directory', 'visualization-read']);
export const fileMethods = new Set(['fs/readFile', 'fs/readDirectory', 'fs/getMetadata', 'fs/createDirectory', 'fs/writeFile']);

export function createFiles(options: { dataDir: string; workspace: string; hosts: Map<string, SshHost>; request: FileRequest; remoteCommand?: RemoteFileCommand }) {
  const controllers = new Set<AbortController>();
  const uploads = new Map<string, string>();
  const attachmentDirectories = new Map<string, Set<string>>();
  const creatingAttachments = new Set<string>();
  const editableRevisions = new Map<string, { hostId: string; target: string; digest: string; expires: number; text?: { root: string; realPath: string } }>();
  const saving = new Set<string>();
  // A digest retains a comparison to the loaded document without keeping
  // another entire file in memory for every open editor.
  const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
  function revision(hostId: string, target: string, data: Buffer, text?: { root: string; realPath: string }) {
    for (const [key, value] of editableRevisions) if (value.expires < Date.now()) editableRevisions.delete(key);
    while (editableRevisions.size >= 128) editableRevisions.delete(editableRevisions.keys().next().value!);
    const value = randomUUID();
    editableRevisions.set(value, { hostId, target, digest: digest(data), expires: Date.now() + 30 * 60_000, text });
    return value;
  }
  function host(value: unknown) {
    const hostId = value == null ? 'local' : value;
    if (typeof hostId !== 'string' || hostId !== 'local' && !options.hosts.has(hostId)) throw new Error('未登记的执行主机：' + String(hostId));
    return hostId;
  }
  function path(value: unknown, hostId: string) {
    if (typeof value !== 'string' || !value || value.includes('\0')) throw new Error('需要文件路径');
    if (value.startsWith('file:')) value = fileURLToPath(value);
    if (typeof value !== 'string' || /^[a-z][a-z0-9+.-]*:/i.test(value)) throw new Error('需要本机或 SSH 文件路径');
    if (hostId === 'local') return resolve(options.workspace, value);
    if (!posix.isAbsolute(value)) throw new Error('SSH 文件需要远端绝对路径');
    return posix.normalize(value);
  }
  async function remote(hostId: string, command: string, maxBytes = 1024 * 1024, input?: Buffer) {
    const controller = new AbortController(); controllers.add(controller);
    try { return await (options.remoteCommand ?? remoteFileCommand)(options.hosts.get(hostId)!, command, maxBytes, controller.signal, input); }
    finally { controllers.delete(controller); }
  }
  async function daemonMetadata(hostId: string, target: string): Promise<DaemonMetadata> {
    return await options.request(hostId, 'fs/getMetadata', { path: target }) as DaemonMetadata;
  }
  async function metadata(hostId: string, target: string): Promise<Metadata> {
    const info = await daemonMetadata(hostId, target);
    // fs/getMetadata has no size. Never replace it with the length of an
    // unbounded fs/readFile response just to render the preview's size limit.
    const sizeBytes = hostId === 'local' ? (await stat(target)).size
      : Number((await remote(hostId, `stat -L --printf='%s' -- ${quote(target)}`, 64)).toString());
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) throw new Error('无效的文件大小');
    return { isFile: info.isFile, isDirectory: info.isDirectory, sizeBytes, mtimeMs: info.modifiedAtMs, createdAtMs: info.createdAtMs || null };
  }
  async function canonical(hostId: string, target: string) {
    return hostId === 'local' ? realpath(target) : (await remote(hostId, `realpath -ze -- ${quote(target)}`)).toString().replace(/\0$/, '');
  }
  async function workspaceFile(hostId: string, root: string, target: string) {
    if (!within(root, target) || root === target) throw new Error('文件必须位于工作区内');
    const info = await daemonMetadata(hostId, target);
    if (!info.isFile || info.isSymlink) throw new Error('只允许修改普通文件');
    const [realRoot, realPath] = await Promise.all([canonical(hostId, root), canonical(hostId, target)]);
    if (!within(realRoot, realPath) || realRoot === realPath) throw new Error('文件必须位于工作区内');
    return realPath;
  }
  async function prefix(hostId: string, target: string, length: number) {
    if (hostId === 'local') {
      // A replaced path must not turn a file preview into a blocking FIFO read.
      const file = await open(target, constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        if (!(await file.stat()).isFile()) throw new Error('路径不是普通文件');
        const buffer = Buffer.alloc(length);
        let offset = 0;
        while (offset < buffer.length) { const read = await file.read(buffer, offset, buffer.length - offset, null); if (!read.bytesRead) break; offset += read.bytesRead; }
        return buffer.subarray(0, offset);
      } finally { await file.close(); }
    }
    // Keep a hard byte bound even if the file grows after stat. timeout also
    // bounds a remote path replaced with a FIFO before head opens it.
    return remote(hostId, `test -f ${quote(target)} && timeout 10 head -c ${length} -- ${quote(target)}`, length);
  }
  async function bytes(hostId: string, target: string, maxBytes: number, knownMetadata?: Metadata) {
    const info = knownMetadata ?? await metadata(hostId, target);
    if (!info.isFile) throw new Error('路径不是普通文件');
    if (info.sizeBytes > maxBytes) throw new Error('文件超出大小限制');
    const result = await prefix(hostId, target, Math.min(maxBytes + 1, info.sizeBytes + 1));
    if (result.length > maxBytes || result.length > info.sizeBytes) throw new Error('文件读取期间变大，请重新打开');
    return result;
  }
  async function readDirectory(hostId: string, target: string): Promise<{ entries: DaemonEntry[] }> {
    return await options.request(hostId, 'fs/readDirectory', { path: target }) as { entries: DaemonEntry[] };
  }
  async function directory(params: ObjectValue, hostId: string, unbounded = false) {
    const root = path(unbounded ? params.directoryPath : params.workspaceRoot, hostId);
    if (!(await daemonMetadata(hostId, root)).isDirectory) throw new Error('workspaceRoot 必须是目录');
    const relative = unbounded ? '' : typeof params.directoryPath === 'string' ? params.directoryPath : '';
    const target = posix.resolve(root, relative || '.');
    if (!within(root, target)) throw new Error('directoryPath 必须位于 workspaceRoot 内');
    const [realRoot, realTarget] = await Promise.all([canonical(hostId, root), canonical(hostId, target)]);
    if (!within(realRoot, realTarget)) throw new Error('directoryPath 必须位于 workspaceRoot 内');
    if (!(await daemonMetadata(hostId, target)).isDirectory) throw new Error('directoryPath 必须是目录');
    const dir = posix.relative(root, target);
    const listed = await readDirectory(hostId, target);
    const entries: { name: string; path: string; type: 'directory' | 'file'; isSymlink: boolean }[] = [];
    // readDirectory omits isSymlink; getMetadata supplies it. Limit concurrent
    // requests and avoid inspecting entries the renderer will not display.
    for (let at = 0; at < listed.entries.length; at += 8) {
      const batch = await Promise.all(listed.entries.slice(at, at + 8).map(async entry => {
        const name = entry.fileName, entryPath = posix.join(target, name);
        if (!unbounded && !entry.isDirectory && params.includeHidden !== true && name.startsWith('.')) return null;
        if (params.directoriesOnly && !entry.isDirectory) return null;
        try {
          const info = await daemonMetadata(hostId, entryPath);
          if (info.isSymlink && info.isDirectory && (hostId !== 'local' || !within(realRoot, await canonical(hostId, entryPath)))) return null;
          return { name, path: posix.join(dir, name), type: info.isDirectory ? 'directory' as const : 'file' as const, isSymlink: info.isSymlink };
        } catch (error) { if (missing(error)) return null; throw error; }
      }));
      entries.push(...batch.filter(entry => entry != null));
    }
    entries.sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1);
    return unbounded ? { directoryPath: target, parentPath: dirname(target) === target ? null : dirname(target), entries: entries.map(entry => ({ ...entry, path: posix.join(root, entry.path) })) }
      : { workspaceRoot: root, directoryPath: dir, parentPath: dir ? posix.dirname(dir).replace(/^\.$/, '') : null, entries };
  }
  async function fetchFile(endpoint: string, params: ObjectValue): Promise<unknown> {
    const hostId = host(params.hostId);
    if (endpoint === 'ensure-directory') {
      if (typeof params.path !== 'string' || !posix.isAbsolute(params.path)) throw new Error('需要绝对目录');
      await options.request(hostId, 'fs/createDirectory', { path: path(params.path, hostId), recursive: true }, true);
      return { success: true };
    }
    if (endpoint === 'workspace-directory-entries') return directory(params, hostId);
    if (endpoint === 'remote-workspace-directory-entries') {
      const directoryPath = params.directoryPath || (hostId === 'local' ? options.workspace : (await remote(hostId, 'printf %s "$HOME"')).toString());
      return directory({ ...params, directoryPath }, hostId, true);
    }
    if (endpoint === 'paths-exist') return { existingPaths: (await Promise.all((Array.isArray(params.paths) ? params.paths : []).map(async value => {
      const target = path(value, hostId);
      try { await daemonMetadata(hostId, target); return value; } catch (error) { if (missing(error)) return null; throw error; }
    }))).filter(value => value != null) };
    const target = path(params.path, hostId);
    if (endpoint === 'visualization-read') {
      if (typeof params.threadId !== 'string' || !params.threadId || !/\.html?$/i.test(target)) throw new Error('需要对话与 HTML 可视化路径');
      const data = await bytes(hostId, target, 5_000_000);
      return { path: await canonical(hostId, target), contents: new TextDecoder('utf-8', { fatal: true }).decode(data) };
    }
    if (endpoint === 'workspace-files') {
      if (params.operation === 'getMetadata') {
        const info = await daemonMetadata(hostId, target);
        return info.isDirectory || info.isFile ? { kind: info.isDirectory ? 'directory' : 'file', ...params.includeCanonicalPath ? { canonicalPath: await canonical(hostId, target) } : {} } : null;
      }
      if (params.operation !== 'read') throw new Error('Web 文件服务只支持读取和下载');
      const data = await bytes(hostId, target, limit(params.maxBytes, previewLimit));
      if (params.representation === 'text' || params.representation === 'auto' && contentKind(data.subarray(0, 4096), data.length > 4096) === 'text') return { text: data.toString('utf8') };
      return { blob: data.toString('base64') };
    }
    if (endpoint === 'read-file-metadata') {
      const info = await metadata(hostId, target);
      const sample = params.contentSampleByteLimit == null ? 0 : limit(params.contentSampleByteLimit, 65536);
      const canSample = info.isFile && sample > 0 && info.sizeBytes <= limit(params.contentSampleMaxFileBytes, previewLimit);
      const kind = canSample ? contentKind(await prefix(hostId, target, Math.min(sample, info.sizeBytes)), info.sizeBytes > sample) : undefined;
      return { ...info, ...kind ? { contentKind: kind } : {} };
    }
    const maxBytes = limit(params.maxBytes, previewLimit);
    if (endpoint === 'read-file-binary' && (await metadata(hostId, target)).sizeBytes > maxBytes) return { contentsBase64: null };
    const data = await bytes(hostId, target, maxBytes);
    return endpoint === 'read-file' ? { contents: data.toString('utf8') } : { contentsBase64: data.toString('base64'), mimeType: mediaType(target, data) };
  }

  async function http(request: IncomingMessage, response: ServerResponse, url: URL, htmlPolicy = visualizationSandboxPolicy) {
    if (url.pathname === '/api/files/rename' && request.method === 'POST') {
      const params = await readFileJson(request, 24 * 1024);
      const hostId = host(params.hostId), target = path(params.path, hostId), root = path(params.workspaceRoot, hostId);
      const name = filename(params.name);
      if (!name.trim() || Buffer.byteLength(name) > 255 || /[\x01-\x1f\x7f]/.test(name)) throw new Error('无效的文件名');
      const destination = posix.join(dirname(target), name);
      const keys = [target, destination].map(value => hostId + ':' + value);
      if (keys.some(key => saving.has(key))) return fileJson(response, 409, { error: '文件正在保存或改名，请稍后重试。' });
      keys.forEach(key => saving.add(key));
      try {
        const source = await workspaceFile(hostId, root, target);
        if (target !== destination) {
          const dest = posix.join(dirname(source), name);
          // Linux mv -nT never replaces a destination or treats it as a
          // directory. Some versions report a skipped move as success.
          const command = `src=${quote(source)}; dst=${quote(dest)}; `
            + 'test -f "$src" && test ! -L "$src" || exit 1; '
            + 'if [ -e "$dst" ] || [ -L "$dst" ]; then printf exists; '
            + 'elif mv -nT -- "$src" "$dst" && [ ! -e "$src" ] && [ ! -L "$src" ]; then printf renamed; '
            + 'elif [ -e "$dst" ] || [ -L "$dst" ]; then printf exists; else exit 1; fi';
          const result = hostId === 'local' ? (await runFile('/bin/sh', ['-c', command], { timeout: 10_000 })).stdout
            : (await remote(hostId, command, 32)).toString();
          if (result === 'exists') return fileJson(response, 409, { error: '这个目录已有同名文件或文件夹。' });
          if (result !== 'renamed') throw new Error('主机未确认文件已改名');
        }
        return fileJson(response, 200, { path: destination, name });
      } finally { keys.forEach(key => saving.delete(key)); }
    }
    if (url.pathname === '/api/files/save' && request.method === 'POST') {
      const params = await readFileJson(request, Math.ceil(previewLimit / 3) * 4 + 65536);
      const hostId = host(params.hostId), target = path(params.path, hostId);
      const expected = typeof params.expectedRevision === 'string' ? editableRevisions.get(params.expectedRevision) : undefined;
      const conflict = () => fileJson(response, 409, { error: '源文件已变化或编辑版本已过期。请下载编辑副本，或重新载入源文件。' });
      if (!expected || expected.hostId !== hostId || expected.target !== target || expected.expires < Date.now()) return conflict();
      if (!expected.text && !/\.(xlsx|pptx)$/i.test(target)) throw new Error('只支持保存已打开的 XLSX 或 PPTX 文件');
      const data = params.base64;
      if (typeof data !== 'string' || data.length % 4 || /[^A-Za-z0-9+/]/.test(data.replace(/={1,2}$/, ''))) throw new Error('无效的编辑文件内容');
      const bytesToSave = Buffer.from(data, 'base64');
      if ((!expected.text && !bytesToSave.length) || bytesToSave.length > previewLimit) throw new Error('编辑文件超过10 MiB，请下载编辑副本');
      if (expected.text && !isUtf8Text(bytesToSave)) throw new Error('只支持保存 UTF-8 文本');
      const key = hostId + ':' + target;
      if (saving.has(key)) return conflict();
      saving.add(key);
      try {
        try {
          if (expected.text) {
            if (await workspaceFile(hostId, expected.text.root, target) !== expected.text.realPath) return conflict();
          } else {
            const metadata = await daemonMetadata(hostId, target);
            if (!metadata.isFile || metadata.isSymlink) throw new Error('保存目标必须是普通文件');
          }
          const info = await metadata(hostId, target);
          if (info.sizeBytes > previewLimit || digest(await bytes(hostId, target, previewLimit, info)) !== expected.digest) return conflict();
        } catch (error) { if (missing(error)) return conflict(); throw error; }
        await options.request(hostId, 'fs/writeFile', { path: target, dataBase64: data }, true);
        const next = revision(hostId, target, bytesToSave, expected.text);
        editableRevisions.delete(String(params.expectedRevision));
        return fileJson(response, 200, { revision: next });
      } finally { saving.delete(key); }
    }
    if (['/api/files/download', '/api/files/content', '/api/files/html-preview'].includes(url.pathname) && ['GET', 'HEAD'].includes(request.method || '')) {
      const hostId = host(url.searchParams.get('hostId')), target = path(url.searchParams.get('path'), hostId);
      const name = filename(url.searchParams.get('name') || basename(target));
      const content = url.pathname === '/api/files/content';
      const html = url.pathname === '/api/files/html-preview';
      if (html && !/\.html?$/i.test(target)) throw new Error('HTML 预览需要 .html 或 .htm 文件');
      const editing = content && url.searchParams.get('edit') === '1';
      const maxBytes = editing ? previewLimit : content && url.searchParams.has('maxBytes') ? limit(Number(url.searchParams.get('maxBytes')), fileTransferLimit) : fileTransferLimit;
      let editScope: { root: string; realPath: string } | undefined;
      if (editing) {
        const root = path(url.searchParams.get('workspaceRoot'), hostId);
        editScope = { root, realPath: await workspaceFile(hostId, root, target) };
      }
      const info = await metadata(hostId, target).catch(error => { if (missing(error)) return null; throw error; });
      if (!info) return fileJson(response, 404, { error: '文件不存在或已移动。' });
      const modified = info.mtimeMs > 0 && Number.isFinite(info.mtimeMs) ? { 'Last-Modified': new Date(info.mtimeMs).toUTCString() } : {};
      if (!info.isFile) throw new Error('路径不是普通文件');
      if (info.sizeBytes > maxBytes) {
        if (content || html) {
          response.writeHead(413, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          response.end(request.method === 'HEAD' ? undefined : JSON.stringify({ error: '文件超出预览大小限制' })); return true;
        }
        throw new Error('文件超出大小限制');
      }
      if (request.method === 'HEAD') {
        response.writeHead(200, { 'Content-Length': info.sizeBytes, 'Cache-Control': 'no-store', ...modified }); response.end(); return true;
      }
      // The Markdown reader needs a bounded, genuine prefix read on both hosts.
      const range = content && !editing && /\.(?:md|markdown)$/i.test(target) && /^bytes=0-(\d+)$/.exec(request.headers.range ?? '');
      const end = range ? Number(range[1]) : -1;
      if (Number.isSafeInteger(end) && end >= 0 && end < 64 * 1024 && end + 1 < info.sizeBytes) {
        const data = await prefix(hostId, target, end + 1);
        if (data.length !== end + 1) throw new Error('文件读取期间大小变化，请重新打开');
        response.writeHead(206, { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Length': data.length,
          'Content-Range': `bytes 0-${end}/${info.sizeBytes}`, 'Cache-Control': 'no-store', ...modified });
        response.end(data); return true;
      }
      const data = await bytes(hostId, target, maxBytes, info);
      if (editing && (!isUtf8Text(data) || /\.(xlsx|pptx)$/i.test(target))) return fileJson(response, 415, { error: '这个文件不是可编辑的 UTF-8 文本。' });
      if (html) new TextDecoder('utf-8', { fatal: true }).decode(data);
      response.writeHead(200, { 'Content-Type': html ? 'text/html; charset=utf-8' : mediaType(target, data), 'Content-Length': data.length,
        'Cache-Control': 'no-store', ...modified,
        ...(editScope || content && data.length <= previewLimit && /\.(xlsx|pptx)$/i.test(target)
          ? { 'X-Yard-File-Revision': revision(hostId, target, data, editScope) } : {}),
        ...(html ? { 'Content-Security-Policy': htmlPolicy, 'X-Content-Type-Options': 'nosniff' }
          : { 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name).replaceAll("'", '%27') }) });
      response.end(data); return true;
    }
    if (url.pathname === '/api/files/uploads' && request.method === 'POST') {
      await mkdir(join(options.dataDir, 'uploads'), { recursive: true, mode: 0o700 });
      const directory = await mkdtemp(join(options.dataDir, 'uploads', 'pick-'));
      const uploadId = randomBytes(18).toString('hex'); uploads.set(uploadId, directory);
      response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ uploadId, directory })); return true;
    }
    if (url.pathname === '/api/files/upload' && request.method === 'POST') {
      const root = uploads.get(url.searchParams.get('uploadId') || '');
      if (!root) throw new Error('未知上传目录');
      const relative = url.searchParams.get('name') || '';
      if (!relative || relative.split('/').some(part => filename(part) !== part)) throw new Error('无效上传路径');
      const target = join(root, relative);
      let size = 0; const chunks: Buffer[] = [];
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > fileTransferLimit) { request.resume(); throw new Error('单个上传文件超过64 MiB'); }
        chunks.push(chunk);
      }
      // Upload roots are private mkdtemp directories. Validate the nearest
      // existing parent before recursive mkdir so a symlink cannot escape it.
      let ancestor = dirname(target);
      for (;;) {
        try { if (!within(root, await realpath(ancestor))) throw new Error('上传路径超出本次目录'); break; }
        catch (error) { if (!missing(error)) throw error; ancestor = dirname(ancestor); }
      }
      await options.request('local', 'fs/createDirectory', { path: dirname(target), recursive: true }, true);
      if (!within(root, await realpath(dirname(target)))) throw new Error('上传路径超出本次目录');
      // The service owns this private staging area. Write raw bytes so large
      // uploads do not inherit the daemon's JSON/Base64 message ceiling.
      const file = await open(target, 'wx', 0o600);
      try { await file.writeFile(Buffer.concat(chunks)); } finally { await file.close(); }
      response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ label: basename(target), path: target, fsPath: target })); return true;
    }
    return false;
  }
  // The original SSH composer copies picked local files using two daemon RPCs.
  // Permit only fresh UUID attachment directories and their first file writes;
  // this does not expose arbitrary filesystem mutation to the renderer.
  async function attachmentRequest(method: string, params: ObjectValue, hostId: string, codexHome: string,
    request = (method: string, params: ObjectValue) => options.request(hostId, method, params, true)) {
    host(hostId);
    if (hostId === 'local') throw new Error('附件传输仅用于已登记 SSH 主机');
    const target = path(params.path, hostId), key = hostId + ':' + target;
    if (method === 'fs/createDirectory') {
      if (dirname(target) !== posix.join(codexHome, 'attachments') || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(basename(target))) throw new Error('只允许创建新的附件传输目录');
      if (attachmentDirectories.has(key) || creatingAttachments.has(key)) throw new Error('附件目录已经存在或结果待确认');
      creatingAttachments.add(key);
      await request('fs/createDirectory', { path: dirname(target), recursive: true });
      // recursive:false is the daemon's exclusive mkdir. A preflight stat
      // followed by recursive mkdir would silently accept an existing UUID.
      await request('fs/createDirectory', { path: target, recursive: false });
      attachmentDirectories.set(key, new Set());
      return {};
    }
    const directory = attachmentDirectories.get(hostId + ':' + dirname(target));
    if (method !== 'fs/writeFile' || !directory || directory.has(target)) throw new Error('只允许写入本次新建附件目录中的新文件');
    filename(basename(target));
    const data = params.dataBase64;
    if (typeof data !== 'string' || data.length > Math.ceil(previewLimit / 3) * 4 || data.length % 4 !== 0) throw new Error('无效或过大的附件内容');
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    if (/[^A-Za-z0-9+/]/.test(data.slice(0, data.length - padding))) throw new Error('无效的附件内容');
    if (Buffer.byteLength(data, 'base64') > previewLimit) throw new Error('附件超过10 MiB');
    directory.add(target); // A lost reply must never automatically overwrite it.
    return request('fs/writeFile', { path: target, dataBase64: data });
  }
  async function uploadLocalFileAttachments(params: ObjectValue, hostId: string, codexHome: string) {
    host(hostId);
    if (hostId === 'local') throw new Error('附件传输仅用于已登记 SSH 主机');
    if (!Array.isArray(params.attachments)) throw new Error('需要附件列表');
    const result: ObjectValue[] = [];
    // Copy one file at a time to bound memory during multi-file paste.
    // Each fresh UUID also preserves equal filenames.
    for (const value of params.attachments) {
      const attachment = record(value), source = path(attachment.fsPath, 'local');
      const data = await bytes('local', source, fileTransferLimit);
      const directory = posix.join(codexHome, 'attachments', randomUUID());
      const target = posix.join(directory, filename(basename(source)));
      await attachmentRequest('fs/createDirectory', { path: directory }, hostId, codexHome);
      if (data.length <= previewLimit) {
        await attachmentRequest('fs/writeFile', { path: target, dataBase64: data.toString('base64') }, hostId, codexHome);
      } else {
        attachmentDirectories.get(hostId + ':' + directory)!.add(target);
        // noclobber keeps the same create-once contract as the daemon path.
        await remote(hostId, `umask 077; set -C; cat > ${quote(target)}`, 0, data);
      }
      result.push({ ...attachment, path: target, fsPath: target });
    }
    return result;
  }
  // Goal references are generated by the pinned renderer for objectives longer
  // than 4,000 code points. The renderer never chooses a writable path.
  async function goalObjective(params: ObjectValue, hostId: string, codexHome: string) {
    host(hostId);
    if (typeof params.objective !== 'string') throw new Error('需要目标内容');
    const objective = params.objective;
    const prefix = 'Read the Codex goal objective file at ', suffix = ' before continuing.';
    const root = path(codexHome, hostId), attachments = posix.join(root, 'attachments');
    if (params.operation === 'read') {
      if (!objective.startsWith(prefix) || !objective.endsWith(suffix)) return { objective };
      const target = objective.slice(prefix.length, -suffix.length);
      const directory = dirname(target), uuid = basename(directory);
      if (dirname(directory) !== attachments || basename(target) !== 'goal-objective.md' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uuid) ||
          target !== posix.join(attachments, uuid, 'goal-objective.md')) return { objective };
      const realRoot = await canonical(hostId, root);
      if (await canonical(hostId, target) !== posix.join(realRoot, 'attachments', uuid, 'goal-objective.md')) throw new Error('目标附件路径无效');
      const data = await bytes(hostId, target, previewLimit);
      return { objective: new TextDecoder('utf-8', { fatal: true }).decode(data) };
    }
    if (params.operation !== 'create') throw new Error('无效的目标附件操作');
    if (!objective.trim() || Buffer.byteLength(objective) > previewLimit) throw new Error('目标内容为空或超过10 MiB');
    if (Array.from(objective).length <= 4_000) return { objective };
    const realRoot = await canonical(hostId, root);
    if (hostId === 'local') await mkdir(attachments, { recursive: true, mode: 0o700 });
    else await options.request(hostId, 'fs/createDirectory', { path: attachments, recursive: true }, true);
    if (await canonical(hostId, attachments) !== posix.join(realRoot, 'attachments')) throw new Error('目标附件目录无效');
    const directory = posix.join(attachments, randomUUID()), target = posix.join(directory, 'goal-objective.md');
    if (hostId === 'local') {
      await mkdir(directory, { mode: 0o700 });
      const file = await open(target, 'wx', 0o600);
      try { await file.writeFile(objective, 'utf8'); } finally { await file.close(); }
    } else {
      await attachmentRequest('fs/createDirectory', { path: directory }, hostId, codexHome);
      if (await canonical(hostId, directory) !== posix.join(realRoot, 'attachments', basename(directory))) throw new Error('目标附件目录无效');
      await attachmentRequest('fs/writeFile', { path: target, dataBase64: Buffer.from(objective).toString('base64') }, hostId, codexHome);
    }
    return { objective: prefix + target + suffix };
  }
  async function rpc(method: string, params: ObjectValue, hostId: string, codexHome?: string): Promise<unknown> {
    host(hostId);
    const target = path(params.path, hostId);
    if (method === 'fs/readFile') return { dataBase64: (await bytes(hostId, target, previewLimit)).toString('base64') };
    if (method === 'fs/readDirectory') return readDirectory(hostId, target);
    if (method === 'fs/getMetadata') {
      const { isFile, isDirectory, isSymlink, createdAtMs, modifiedAtMs } = await daemonMetadata(hostId, target);
      return { isFile, isDirectory, isSymlink, createdAtMs, modifiedAtMs };
    }
    if (!codexHome) throw new Error('附件主机尚未连接');
    return attachmentRequest(method, params, hostId, codexHome);
  }
  return { fetch: fetchFile, http, rpc, attachmentRequest, uploadLocalFileAttachments, goalObjective, close() { for (const controller of controllers) controller.abort(); uploads.clear(); attachmentDirectories.clear(); creatingAttachments.clear(); editableRevisions.clear(); saving.clear(); } };
}
