import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { CodeupAccount, CodeupAuthor, CodeupChange, CodeupChangeDetail, CodeupChangeFile, CodeupChangeFiles, CodeupChanges, CodeupChecks, CodeupComment, CodeupCommit, CodeupComparison, CodeupStateFilter, CodeupStatus, CodeupView } from '../../lib/codeup.ts';
import { IntegrationReadCache } from './integration-read-cache.ts';
import { record } from './protocol.ts';

const api = 'https://openapi-rdc.aliyuncs.com/oapi/v1';
const pageSize = 20;
const maxBodySize = 8192;
const maxReadBytes = 4 * 1024 * 1024;
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const validOrganization = (value: string) => /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const validUserId = validOrganization;
const validToken = (value: string) => /^[!-~]{1,2048}$/.test(value);
const validPage = (value: number) => Number.isSafeInteger(value) && value >= 1;
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const flag = (value: unknown) => value === true || value === 'true';
const gitId = (value: unknown) => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value) ? value : undefined;
const personName = (value: unknown) => (text(record(value).name) || text(record(value).username)).slice(0, 180);

interface Connection {
  account: CodeupAccount;
  userId: string;
  token: string | null;
}
type ActiveConnection = Connection & { token: string };

class CodeupError extends Error {
  readonly kind: 'invalid-connection' | 'invalid-page' | 'invalid-change' | 'invalid-author' | 'not-connected' | 'reconnect' | 'change-unavailable' | 'author-search-denied' | 'unavailable';
  readonly status: number;
  constructor(kind: CodeupError['kind'], status: number) { super(kind); this.kind = kind; this.status = status; }
}

function changeLink(value: unknown) {
  try {
    const url = new URL(text(value));
    if (url.origin === 'https://codeup.aliyun.com' && !url.username && !url.password) return url;
  } catch {}
}

function normalize(item: unknown, view: CodeupView, userId: string, organizationId: string): CodeupChange | undefined {
  const value = record(item);
  const title = text(value.title).slice(0, 500);
  if (!title || typeof value.projectId !== 'number' || !validPage(value.projectId) ||
    typeof value.localId !== 'number' || !validPage(value.localId)) return;
  const author = record(value.author);
  const authorId = text(author.userId);
  const state = text(value.state).slice(0, 64);
  const ended = state === 'CLOSED' || state === 'MERGED';
  if (view !== 'all' && ended) return;
  const draft = !ended && (value.workInProgress === true || state === 'UNDER_DEV');
  if (view === 'review') {
    const reviewers = Array.isArray(value.reviewers) ? value.reviewers.map(record) : [];
    const reviewer = reviewers.find(reviewer => reviewer.userId === userId);
    if (draft || !reviewer || reviewer.hasReviewed === true ||
      reviewer.reviewOpinionStatus === 'PASS' || reviewer.reviewOpinionStatus === 'NOT_PASS') return;
  } else if (view === 'opened' && author.userId !== userId) return;
  const url = changeLink(value.detailUrl) ?? changeLink(value.webUrl);
  let repository = 'Repository #' + value.projectId;
  const path = url?.pathname.match(/^\/(.+)\/(?:change|merge_request|merge_requests)\/[^/]+\/?$/)?.[1];
  if (path) {
    try {
      const segments = decodeURIComponent(path).split('/').filter(Boolean);
      if (segments[0] === organizationId) segments.shift();
      if (segments.length) repository = segments.join('/').slice(0, 240);
    } catch {}
  }
  return { id: value.projectId + ':' + value.localId, title, repository,
    source: text(value.sourceBranch).slice(0, 240), target: text(value.targetBranch).slice(0, 240),
    author: personName(author), ...(validUserId(authorId) ? { authorId } : {}),
    createdAt: text(value.createdAt).slice(0, 60) || undefined, updatedAt: text(value.updatedAt).slice(0, 60),
    state, draft, ...(url ? { url: url.href } : {}) };
}

function changeDetail(body: unknown): CodeupChangeDetail {
  const value = record(body);
  if (!text(value.title)) throw new CodeupError('unavailable', 502);
  const reviewers = (Array.isArray(value.reviewers) ? value.reviewers : []).slice(0, 100).flatMap((item): CodeupChangeDetail['reviewers'] => {
    const reviewer = record(item);
    const name = personName(reviewer);
    if (!name) return [];
    return [{ name, status: reviewer.reviewOpinionStatus === 'PASS' ? 'approved'
      : reviewer.reviewOpinionStatus === 'NOT_PASS' ? 'not-approved' : reviewer.hasReviewed === true ? 'reviewed' : 'pending' }];
  });
  return { description: text(value.description).slice(0, 64_000), status: text(value.status),
    conflictStatus: text(value.conflictCheckStatus), requirementsPass: typeof value.allRequirementsPass === 'boolean' ? value.allRequirementsPass : undefined,
    reviewers, totalComments: count(value.totalCommentCount), unresolvedComments: count(value.unResolvedCommentCount) };
}

function changeComments(body: unknown): CodeupComment[] {
  if (!Array.isArray(body)) throw new CodeupError('unavailable', 502);
  const seen = new Set<string>();
  const comments: CodeupComment[] = [];
  function add(items: unknown[], depth: number) {
    for (const item of items.slice(0, 100)) {
      if (comments.length >= 100 || depth > 4) return;
      const value = record(item), id = text(value.comment_biz_id).slice(0, 128);
      const content = text(value.content).slice(0, 12_000);
      if (id && !seen.has(id) && value.state === 'OPENED' && !flag(value.is_deleted) && content) {
        const path = text(value.filePath ?? value.file_path).slice(0, 2048), line = count(value.line_number);
        seen.add(id);
        comments.push({ id, content, author: personName(value.author), date: text(value.comment_time).slice(0, 60),
          location: path ? path + (line ? ':' + line : '') : undefined, outdated: flag(value.out_dated) || undefined });
      }
      if (Array.isArray(value.child_comments_list)) add(value.child_comments_list, depth + 1);
    }
  }
  add(body, 0);
  return comments.sort((a, b) => a.date.localeCompare(b.date));
}

function filePair(file: Record<string, unknown>) {
  return JSON.stringify([file.oldPath ?? '', file.newPath ?? '']);
}

function changeFiles(body: unknown, diffs?: unknown[]): CodeupChangeFiles {
  const value = record(body);
  if (!Array.isArray(value.changedTreeItems)) throw new CodeupError('unavailable', 502);
  const byPath = new Map((diffs ?? []).map(item => { const diff = record(item); return [filePair(diff), diff]; }));
  // Git order is from the MR's target to its source. Don't show a repository
  // comparison patch if its blobs disagree with the MR's own change tree.
  let lineBudget = 5000;
  let charBudget = 512 * 1024;
  const files = value.changedTreeItems.slice(0, 200).flatMap((item): CodeupChangeFile[] => {
    const file = record(item);
    const oldPath = text(file.oldPath).slice(0, 2048), newPath = text(file.newPath).slice(0, 2048);
    const kind = flag(file.deletedFile) ? 'deleted' : flag(file.newFile) ? 'added' : flag(file.renamedFile) ? 'renamed' : 'modified';
    const path = (kind === 'deleted' ? oldPath || newPath : newPath || oldPath);
    if (!path) return [];
    const diff = byPath.get(filePair(file));
    const binary = flag(file.isBinary);
    let patch: string | undefined;
    if (!binary && diff && !flag(diff.isBinary) && (!file.oldObjectId || file.oldObjectId === diff.oldId) &&
      (!file.newObjectId || file.newObjectId === diff.newId) && typeof diff.diff === 'string' &&
      diff.diff.length <= Math.min(charBudget, 96 * 1024) && /^@@ /m.test(diff.diff)) {
      const lines = diff.diff.split('\n').length;
      if (lines <= Math.min(1500, lineBudget)) {
        patch = diff.diff;
        charBudget -= diff.diff.length;
        lineBudget -= lines;
      }
    }
    return [{ path, previousPath: kind === 'renamed' && oldPath !== path ? oldPath || undefined : undefined, kind,
      binary, additions: count(file.addLines), deletions: count(file.delLines), patch }];
  });
  return { files, total: count(value.count) ?? value.changedTreeItems.length, additions: count(value.totalAddLines), deletions: count(value.totalDelLines) };
}

function comparison(patches: unknown) {
  if (!Array.isArray(patches)) throw new CodeupError('unavailable', 502);
  const latest = new Map<string, { id: string; version: number; commit?: string }>();
  for (const item of patches) {
    const patch = record(item);
    const type = text(patch.relatedMergeItemType), id = text(patch.patchSetBizId), version = count(patch.versionNo);
    if ((type === 'MERGE_TARGET' || type === 'MERGE_SOURCE') && id && id.length <= 128 && version !== undefined &&
      version > (latest.get(type)?.version ?? -1)) latest.set(type, { id, version, commit: gitId(patch.commitId) });
  }
  return { target: latest.get('MERGE_TARGET'), source: latest.get('MERGE_SOURCE') };
}

function changeCommits(commits: unknown[]): CodeupCommit[] {
  return commits.slice(0, 200).flatMap((item): CodeupCommit[] => {
    const value = record(item), id = gitId(value.id);
    if (!id) return [];
    return [{ id, title: (text(value.title) || text(value.message).split('\n', 1)[0] || '').slice(0, 500),
      author: text(value.authorName).slice(0, 180), date: (text(value.authoredDate) || text(value.committedDate)).slice(0, 60),
      url: changeLink(value.webUrl)?.href }];
  });
}

function changeChecks(body: unknown): CodeupChecks {
  const value = record(body);
  const lists = [value.check_list ?? value.checkList, value.commit_statuses ?? value.commitStatuses];
  const runs = record(value.check_runs ?? value.checkRuns);
  lists.push(runs.tiled_check_runs ?? runs.tiledCheckRuns);
  if (!lists.some(Array.isArray)) throw new CodeupError('unavailable', 502);
  const items = lists.flatMap(list => Array.isArray(list) ? list.slice(0, 100) : []).flatMap(item => {
    const check = record(item);
    const name = text(check.taskName ?? check.task_name ?? check.context ?? check.name).slice(0, 500);
    if (!name) return [];
    let url: string | undefined;
    try {
      const link = new URL(text(check.buildUrl ?? check.build_url ?? check.targetUrl ?? check.target_url ?? check.details_url));
      if (link.protocol === 'https:' && !link.username && !link.password) url = link.href;
    } catch {}
    return [{ name, status: text(check.conclusion || check.state || check.status).slice(0, 64),
      required: flag(check.required), url }];
  });
  return { items, total: Math.max(count(value.item_count ?? value.itemCount) ?? 0, items.length), status: text(value.status).slice(0, 64) };
}

async function readJson(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new CodeupError('unavailable', 502);
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    if (Number(response.headers.get('content-length')) > maxReadBytes) throw new CodeupError('unavailable', 502);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > maxReadBytes) throw new CodeupError('unavailable', 502);
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')) as unknown;
}

async function credentials(request: IncomingMessage) {
  const invalid = new CodeupError('invalid-connection', 400);
  if (!/^application\/json\s*(?:;|$)/i.test(request.headers['content-type'] ?? '') ||
    Number(request.headers['content-length']) > maxBodySize) throw invalid;
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBodySize) { request.resume(); throw invalid; }
    chunks.push(chunk);
  }
  let input;
  try { input = record(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { throw invalid; }
  const organizationId = text(input.organizationId), token = text(input.token);
  if (!validOrganization(organizationId) || !validToken(token)) throw invalid;
  return { organizationId, token };
}

export async function createCodeup({ dataDir, fetch: fetcher = fetch, now = Date.now }: { dataDir: string; fetch?: typeof fetch; now?: () => number }) {
  const file = join(dataDir, 'codeup-connection.json');
  const lists = new IntegrationReadCache<CodeupChanges>(32, 20_000, now);
  const organizations = new IntegrationReadCache<string | null>(1, 300_000, now);
  let connection: Connection | null = null;
  let rejected: Connection | undefined;
  try {
    const saved = record(JSON.parse(await readFile(file, 'utf8')));
    const account = record(saved.account);
    const organizationId = text(account.organizationId), name = text(account.name), userId = text(saved.userId);
    if (validOrganization(organizationId) && name && userId) connection = { account: { organizationId, name }, userId,
      token: validToken(text(saved.token)) ? text(saved.token) : null };
  } catch {}

  let pending: Promise<unknown> = Promise.resolve();
  function update<T>(run: () => Promise<T>) {
    const result = pending.then(run);
    pending = result.catch(() => {});
    return result;
  }

  async function save(next: Connection | null) {
    if (!next) await rm(file, { force: true });
    else {
      const tmp = file + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
        await rename(tmp, file);
      } finally {
        await rm(tmp, { force: true }).catch(() => {});
      }
    }
    connection = next;
    rejected = undefined;
    lists.clear();
    organizations.clear();
  }

  function status(): CodeupStatus {
    return connection ? { state: connection.token && connection !== rejected ? 'connected' : 'reconnect', account: connection.account } : { state: 'disconnected' };
  }

  async function get(path: string, token: string, scope: 'list' | 'connect' | 'change' | 'review' | 'authors' = 'list', body?: object) {
    const unavailable = new CodeupError('unavailable', 502);
    let response;
    try {
      response = await fetcher(api + path, {
        headers: { Accept: 'application/json', 'x-yunxiao-token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        redirect: 'error', signal: AbortSignal.timeout(10_000),
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      });
    } catch { throw unavailable; }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (scope === 'authors' && [401, 403].includes(response.status)) throw new CodeupError('author-search-denied', 403);
      // Repository-level denial should not invalidate an organization token.
      if ((scope === 'change' || scope === 'review') && [403, 404].includes(response.status) ||
        scope === 'review' && response.status === 401) throw new CodeupError('change-unavailable', response.status);
      if ([401, 403].includes(response.status) || scope === 'connect' && [400, 404].includes(response.status)) throw new CodeupError('reconnect', 403);
      throw unavailable;
    }
    try { return { body: await readJson(response), headers: response.headers }; } catch { throw unavailable; }
  }

  const organizationPath = (current: Connection) => '/codeup/organizations/' + current.account.organizationId;

  async function changes(current: ActiveConnection, view: CodeupView, page: number, { state, author, checkingAccess }: {
    state?: CodeupStateFilter;
    author?: string;
    checkingAccess?: boolean;
  } = {}): Promise<CodeupChanges> {
    const query = new URLSearchParams({ page: String(page), perPage: String(pageSize), orderBy: 'updated_at', sort: 'desc' });
    const filter = view === 'all' ? state : 'opened';
    if (filter) query.set('state', filter);
    if (view !== 'all') query.set(view === 'review' ? 'reviewerIds' : 'authorIds', current.userId);
    else if (author) query.set('authorIds', author);
    const path = organizationPath(current) + '/changeRequests?' + query;
    const { body, headers } = await get(path, current.token, checkingAccess ? 'connect' : 'list');
    if (!Array.isArray(body)) throw new CodeupError('unavailable', 502);
    const next = Number(headers.get('x-next-page'));
    const hasNext = next === page + 1 || Number(headers.get('x-total-pages')) > page;
    const items = body.slice(0, pageSize).map(value => normalize(value, view, current.userId, current.account.organizationId))
      .filter((value): value is CodeupChange => value !== undefined);
    return { items, ...(hasNext && validPage(page + 1) ? { nextPage: page + 1 } : {}) };
  }

  async function organizationName(current: ActiveConnection) {
    const { organizationId } = current.account;
    try {
      for (let page = 1; page <= 3; page++) {
        const { body, headers } = await get('/platform/organizations?' + new URLSearchParams({
          page: String(page), perPage: '100',
        }), current.token);
        if (!Array.isArray(body)) break;
        const organization = body.map(record).find(entry => entry.id === organizationId);
        if (organization) {
          const name = text(organization.name).slice(0, 180);
          return name && name !== organizationId ? name : null;
        }
        if (Number(headers.get('x-next-page')) !== page + 1) break;
      }
    } catch {
      // The optional organization scope must not invalidate merge-request access.
    }
    return null;
  }

  async function readConnected<T>(read: (current: ActiveConnection) => Promise<T>) {
    const current = connection;
    if (!current) throw new CodeupError('not-connected', 409);
    if (!current.token || current === rejected) throw new CodeupError('reconnect', 403);
    let result;
    try { result = await read({ ...current, token: current.token }); }
    catch (error) {
      if (error instanceof CodeupError && error.kind === 'reconnect' && connection === current && current !== rejected) {
        rejected = current;
        lists.clear();
        await update(async () => { if (connection === current) await save({ ...current, token: null }); });
      }
      throw error;
    }
    if (connection !== current) throw new CodeupError('unavailable', 502);
    if (current === rejected) throw new CodeupError('reconnect', 403);
    return result;
  }

  function json(response: ServerResponse, statusCode: number, body: object | null) {
    response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
  }

  return async (request: IncomingMessage, response: ServerResponse, url: URL, path: string) => {
    try {
      if (path === '/api/codeup/status' && request.method === 'GET') { json(response, 200, status()); return; }
      if (path === '/api/codeup/connection' && request.method === 'DELETE') {
        await update(() => save(null));
        json(response, 200, status()); return;
      }
      if (path === '/api/codeup/connection' && request.method === 'POST') {
        const { organizationId, token } = await credentials(request);
        await update(async () => {
          try {
            const profile = record((await get('/platform/user', token, 'connect')).body);
            const userId = text(profile.id).slice(0, 128);
            if (!/^[a-zA-Z0-9_-]+$/.test(userId)) throw new CodeupError('unavailable', 502);
            const account = { organizationId, name: (text(profile.name) || text(profile.nickName) || text(profile.username) || userId).slice(0, 180) };
            const next = { account, userId, token };
            await changes(next, 'all', 1, { checkingAccess: true });
            await save(next);
          } catch (error) {
            if (error instanceof CodeupError && error.kind === 'reconnect') throw new CodeupError('invalid-connection', 403);
            throw error;
          }
        });
        json(response, 200, status()); return;
      }
      if (path === '/api/codeup/organization' && request.method === 'GET') {
        const name = await readConnected(current =>
          organizations.read(current.account.organizationId, false, () => organizationName(current)));
        json(response, 200, { name }); return;
      }
      if (path === '/api/codeup/changes' && request.method === 'GET') {
        const view = url.searchParams.get('view') ?? 'all';
        const page = Number(url.searchParams.get('page') ?? 1);
        const state = url.searchParams.get('state');
        const author = url.searchParams.get('author');
        if ((view !== 'all' && view !== 'review' && view !== 'opened') || !validPage(page) ||
          (state !== null && (view !== 'all' || (state !== 'opened' && state !== 'merged' && state !== 'closed')))) {
          throw new CodeupError('invalid-page', 400);
        }
        if (author !== null && (view !== 'all' || !validUserId(author))) throw new CodeupError('invalid-author', 400);
        const key = JSON.stringify([view, page, state, author]);
        json(response, 200, await readConnected(current =>
          lists.read(key, url.searchParams.get('fresh') === '1', () => changes(current, view, page,
            { state: state ?? undefined, author: author ?? undefined })))); return;
      }
      if (path === '/api/codeup/authors' && request.method === 'GET') {
        const query = text(url.searchParams.get('q'));
        if (!query || query.length > 180) throw new CodeupError('invalid-author', 400);
        const authors = await readConnected(async current => {
          const path = '/platform/organizations/' + current.account.organizationId + '/members:search';
          const { body } = await get(path, current.token, 'authors', { query, perPage: pageSize, statuses: ['UNDELETED'] });
          if (!Array.isArray(body)) throw new CodeupError('unavailable', 502);
          return body.slice(0, pageSize).flatMap((member): CodeupAuthor[] => {
            const id = text(record(member).userId), name = personName(member);
            return validUserId(id) && name ? [{ id, name }] : [];
          });
        });
        json(response, 200, authors); return;
      }
      if ((path === '/api/codeup/change' || path === '/api/codeup/change/files' || path === '/api/codeup/change/checks') && request.method === 'GET') {
        const ids = /^([1-9]\d{0,15}):([1-9]\d{0,15})$/.exec(url.searchParams.get('id') ?? '');
        if (!ids || !validPage(Number(ids[1])) || !validPage(Number(ids[2]))) throw new CodeupError('invalid-change', 400);
        const result = await readConnected(async current => {
          const repository = organizationPath(current) + '/repositories/' + ids[1];
          const endpoint = repository + '/changeRequests/' + ids[2];
          const read = async (suffix: string) => (await get(endpoint + suffix, current.token, 'change')).body;
          if (path === '/api/codeup/change') {
            const detail = changeDetail(await read(''));
            if (detail.totalComments === 0) return { ...detail, comments: [] };
            try {
              const { body } = await get(endpoint + '/comments/list', current.token, 'review', { state: 'OPENED' });
              return { ...detail, comments: changeComments(body) };
            } catch { return detail; }
          }
          const { target, source } = comparison(await read('/diffs/patches'));
          if (path === '/api/codeup/change/checks') {
            return source ? changeChecks(await read('/ciCheckList?' + new URLSearchParams({ patchSetBizId: source.id }))) : null;
          }
          if (!target || !source) return { comparison: null } satisfies CodeupComparison;
          const query = new URLSearchParams({ fromPatchSetId: target.id, toPatchSetId: source.id });
          const input = target.commit && source.commit && new URLSearchParams({ from: target.commit, to: source.commit, straight: 'false' });
          const [tree, compare] = await Promise.all([
            read('/diffs/changeTree?' + query),
            input ? get(repository + '/compares?' + input, current.token, 'review').then(result => ({ value: record(result.body) }),
              error => ({ error: error as unknown })) : undefined,
          ]);
          const value = compare && 'value' in compare ? compare.value : undefined;
          if (Array.isArray(value?.diffs) && Array.isArray(value?.commits)) {
            return { comparison: changeFiles(tree, value.diffs), commits: changeCommits(value.commits), commitCount: value.commits.length } satisfies CodeupComparison;
          }
          const failure = compare && 'error' in compare ? compare.error : undefined;
          return { comparison: changeFiles(tree), compareError: failure instanceof CodeupError && failure.status === 403
            ? 'permission' : 'unavailable' } satisfies CodeupComparison;
        });
        json(response, 200, result); return;
      }
      response.writeHead(404).end();
    } catch (error) {
      const failure = error instanceof CodeupError ? error : new CodeupError('unavailable', 502);
      json(response, failure.status, { error: failure.kind });
    }
  };
}
