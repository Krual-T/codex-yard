import { createHash, randomBytes } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { feishuDocumentUrl, feishuMemberId, feishuSearchQueryLimit } from '../../lib/feishu.ts';
import type { FeishuAccount, FeishuAuthorization, FeishuAuthorizationResult, FeishuComponentSignature, FeishuDocumentPreview, FeishuDocumentSearch, FeishuEvent, FeishuStatus, FeishuTask, FeishuTasks, FeishuWebComponent, FeishuWebComponentKind } from '../../lib/feishu.ts';
import { IntegrationReadCache } from './integration-read-cache.ts';

const accounts = 'https://accounts.feishu.cn';
const open = 'https://open.feishu.cn';
const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code';
const formHeaders = { 'Content-Type': 'application/x-www-form-urlencoded' };
const calendarScopes = ['calendar:calendar:read', 'calendar:calendar.event:read'];
interface Grants { tasks?: true; documents?: true; search?: true; selector?: true; profile?: true }
const grantScopes = {
  tasks: ['task:task:read', 'task-permissions'],
  documents: ['drive:drive', 'document-permissions'],
  search: ['search:docs:read', 'search-permissions'],
  selector: ['component:selector', 'selector-permissions'],
  profile: ['component:user_profile', 'profile-permissions'],
} as const;
type ScopeError = typeof grantScopes[keyof Grants][1];
const grantNames = Object.keys(grantScopes) as (keyof Grants)[];
const allGrants: Grants = Object.fromEntries(grantNames.map(key => [key, true]));
const scopes = (grants: Grants) => [...calendarScopes, ...grantNames.flatMap(key => grants[key] ? [grantScopes[key][0]] : [])];
const oauthScope = (grants: Grants) => [...scopes(grants), 'offline_access'].join(' ');
const expiryMargin = 60_000;
const day = 86_400;
const maxAvatarSize = 512 * 1024;
const taskPageSize = 50;
const searchPageSize = 20;

export interface FeishuConfiguration {
  appId: string;
  appSecret: string;
  organization?: string;
}

export function feishuFromEnvironment(): FeishuConfiguration | undefined {
  const { AGENTS_FEISHU_APP_ID: appId, AGENTS_FEISHU_APP_SECRET: appSecret,
    AGENTS_FEISHU_ORGANIZATION: organization } = process.env;
  return appId?.trim() && appSecret?.trim() ? { appId: appId.trim(), appSecret: appSecret.trim(), organization: organization?.trim() } : undefined;
}

interface Token {
  access: string;
  expiresAt: number;
  refresh?: string;
  refreshExpiresAt?: number;
}

interface Connection extends Grants {
  appId: string;
  account: { name: string; avatar?: string; openId?: string };
  token: Token | null;
}

interface Renewal { token: Token; attempt?: Promise<void>; failed?: true }
interface ReadCredentials { account: Connection['account']; token: Token; renewal: Renewal }
interface CachedRead<T> { cache: IntegrationReadCache<T>; key: string; fresh: boolean }

interface Attempt { id: string; deviceCode: string; expiresAt: number; intervalMs: number; nextPollAt: number; timer?: NodeJS.Timeout }
type Json = Record<string, unknown>;
const object = (value: unknown): Json => value && typeof value === 'object' ? value as Json : {};
const string = (value: unknown) => typeof value === 'string' ? value : '';
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const opaque = () => randomBytes(32).toString('base64url');

interface FeishuDiagnostic {
  httpStatus?: number;
  providerCode?: number;
  providerRequestId?: string;
  reason?: 'timeout' | 'connection-reset' | 'fetch-failed' | 'unreadable-response' | 'invalid-device-response' | 'missing-token-fields' | 'missing-profile-name' | 'missing-open-id';
}

class FeishuError extends Error {
  readonly kind: 'permissions' | ScopeError | 'reconnect' | 'unavailable' | 'not-connected' | 'pending' | 'slow-down' | 'denied' | 'expired';
  readonly diagnostic?: FeishuDiagnostic;
  constructor(kind: FeishuError['kind'], diagnostic?: FeishuDiagnostic) {
    super(kind);
    this.kind = kind;
    this.diagnostic = diagnostic;
  }
}

function trustedHttps(value: unknown, domains: readonly string[]) {
  try {
    const url = new URL(string(value));
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      domains.some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain))) return url.href;
  } catch {}
}

const avatarUrl = (value: unknown) => trustedHttps(value, ['feishucdn.com', 'feishu.cn', 'larksuitecdn.com']);

function eventTime(input: unknown) {
  const value = object(input);
  if (typeof value.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.date) && Number.isFinite(Date.parse(value.date))) return value.date;
  const timestamp = Number(value.timestamp) * 1000;
  if (Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp <= 8.64e15) return timestamp;
}

function eventList(items: unknown): FeishuEvent[] {
  return array(items).slice(0, 1000).flatMap(item => {
    const event = object(item);
    const id = string(event.event_id);
    const start = eventTime(event.start_time);
    const end = eventTime(event.end_time);
    if (!id || event.status === 'cancelled' || start === undefined || end === undefined || typeof start !== typeof end || end < start) return [];
    const url = trustedHttps(event.app_link, ['applink.feishu.cn', 'applink.larksuite.com']);
    return [{ id, title: string(event.summary).trim().slice(0, 500) || 'Busy', start, end, ...(url ? { url } : {}) }];
  });
}

const validPageToken = (value: string) => value.length > 0 && value.length <= 2048 && !/[^!-~]/.test(value);

function taskPage(value: Json, pageToken: string | null): FeishuTasks {
  const nextPageToken = string(value.page_token);
  if (!Array.isArray(value.items) && !(value.items == null && value.has_more === false) ||
    value.has_more === true && (!validPageToken(nextPageToken) || nextPageToken === pageToken)) throw new FeishuError('unavailable');
  const unique = new Map<string, FeishuTask>();
  for (const item of array(value.items).slice(0, taskPageSize)) {
    const task = object(item);
    const id = string(task.guid);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || task.status === 'done' || Number(task.completed_at) > 0 || unique.has(id)) continue;
    const when = object(task.due), timestamp = Number(when.timestamp);
    const due = Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp < Date.UTC(10000, 0, 1)
      ? when.is_all_day === true ? new Date(timestamp).toISOString().slice(0, 10) : timestamp : undefined;
    const url = trustedHttps(task.url, ['feishu.cn', 'larksuite.com']) ?? 'https://applink.feishu.cn/client/todo/detail?' + new URLSearchParams({ guid: id });
    unique.set(id, { id, title: string(task.summary).trim().slice(0, 500) || 'Untitled task',
      description: string(task.description).trim().slice(0, 600), ...(due !== undefined ? { due } : {}), url });
  }
  return { items: [...unique.values()], ...(value.has_more === true ? { nextPageToken } : {}) };
}

function searchPage(value: Json, pageToken: string | null): FeishuDocumentSearch {
  const nextPageToken = string(value.page_token);
  if (!Array.isArray(value.res_units) && !(value.res_units == null && value.has_more === false) ||
    value.has_more === true && (!validPageToken(nextPageToken) || nextPageToken === pageToken)) throw new FeishuError('unavailable');
  const clean = (input: unknown, limit: number) => string(input).replace(/<\/?hb?>/gi, '').trim().slice(0, limit);
  const items = new Map<string, FeishuDocumentSearch['items'][number]>();
  for (const item of array(value.res_units).slice(0, searchPageSize)) {
    const row = object(item), url = feishuDocumentUrl(string(object(row.result_meta).url), true);
    if (!url || items.has(url)) continue;
    const title = clean(row.title, 500) || clean(row.title_highlighted, 500) || 'Untitled document';
    const snippet = clean(row.summary_highlighted, 420) || clean(row.summary, 420);
    items.set(url, { title, url, ...(snippet ? { snippet } : {}) });
  }
  return { items: [...items.values()], ...(value.has_more === true ? { nextPageToken } : {}) };
}

export async function createFeishu({ dataDir, configuration, fetch: fetcher = fetch, now = Date.now }: {
  dataDir: string; configuration?: FeishuConfiguration; fetch?: typeof fetch; now?: () => number;
}) {
  const file = join(dataDir, 'feishu-connection.json');
  const calendarId = new IntegrationReadCache<string>(1, 5 * 60_000, now);
  const agendaReads = new IntegrationReadCache<FeishuEvent[]>(16, 20_000, now);
  const taskReads = new IntegrationReadCache<FeishuTasks>(16, 20_000, now);
  let connection: Connection | null = null;
  let rejectedToken: Token | undefined;
  let renewal: Renewal | undefined;
  if (configuration) {
    try {
      const saved = object(JSON.parse(await readFile(file, 'utf8')));
      const account = object(saved.account);
      const token = object(saved.token);
      if (saved.appId === configuration.appId && typeof account.name === 'string' && account.name) {
        const id = feishuMemberId(account.openId);
        connection = { appId: configuration.appId, account: { name: account.name, avatar: avatarUrl(account.avatar), openId: id },
          token: typeof token.access === 'string' && typeof token.expiresAt === 'number'
            ? { access: token.access, expiresAt: token.expiresAt, refresh: string(token.refresh) || undefined,
              refreshExpiresAt: typeof token.refreshExpiresAt === 'number' ? token.refreshExpiresAt : undefined } : null,
          ...(saved.tasks === true ? { tasks: true } : {}), ...(saved.documents === true && id ? { documents: true } : {}),
          ...(saved.search === true ? { search: true } : {}),
          ...(id && saved.selector === true ? { selector: true } : {}),
          ...(id && saved.profile === true ? { profile: true } : {}) };
      }
    } catch {}
  }

  async function save(next: Connection | null) {
    if (!next) await rm(file, { force: true });
    else {
      const tmp = file + '.' + opaque() + '.tmp';
      try {
        await writeFile(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
        await rename(tmp, file);
      } finally {
        await rm(tmp, { force: true }).catch(() => {});
      }
    }
    if (next?.account !== connection?.account || !next?.token) {
      clearReads();
      renewal = undefined;
      rejectedToken = undefined;
    }
    connection = next;
  }

  function clearReads() {
    calendarId.clear();
    agendaReads.clear();
    taskReads.clear();
  }

  // A refresh token is single-use. Keep credential changes serialized.
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(run: () => Promise<T>) {
    const result = queue.then(run);
    queue = result.catch(() => {});
    return result;
  }
  let attempt: Attempt | undefined;
  let completed: { id: string; expiresAt: number; error?: FeishuError['kind'] } | undefined;
  let closed = false;

  function clearAuthorization() {
    clearTimeout(attempt?.timer);
    attempt = undefined;
    completed = undefined;
  }

  function completeAuthorization(current: Attempt, error?: FeishuError['kind']) {
    clearAuthorization();
    completed = { id: current.id, expiresAt: Math.max(current.expiresAt, now() + 60_000), error };
  }

  function scheduleAuthorization(current: Attempt) {
    clearTimeout(current.timer);
    const delay = Math.max(0, Math.min(current.nextPollAt, current.expiresAt) - now());
    // The settings page may be suspended or closed while the user is in Feishu.
    current.timer = setTimeout(() => {
      current.timer = undefined;
      void serial(async () => {
        if (attempt === current) await finishAuthorization(current.id);
      }).catch(() => { /* The authorization result and diagnostics are recorded by finishAuthorization. */ });
    }, delay).unref();
  }
  const canRefresh = (token: Token | null) => Boolean(token?.refresh && (!token.refreshExpiresAt || token.refreshExpiresAt > now()));

  function status(): FeishuStatus {
    if (!configuration) return { state: 'unconfigured' };
    if (!connection) return { state: 'disconnected' };
    const account: FeishuAccount = { name: connection.account.name, organization: configuration.organization,
      ...(connection.account.avatar ? { avatarUrl: '/api/feishu/avatar' } : {}),
      ...(connection.tasks ? { taskAccess: true } : {}), ...(connection.documents ? { documentAccess: true } : {}),
      ...(connection.search ? { documentSearchAccess: true } : {}),
      ...(connection.selector ? { selectorAccess: true } : {}),
      ...(connection.profile ? { memberProfileAccess: true } : {}) };
    const token = connection.token;
    return { state: token && (token !== rejectedToken && token.expiresAt > now() || canRefresh(token)) ? 'connected' : 'reconnect', account };
  }

  async function provider(url: string, init: RequestInit, kind: 'api' | 'token' | 'device-token' = 'api') {
    let response: Response;
    try {
      response = await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(8000) });
    } catch (error) {
      const code = object(error instanceof Error ? error.cause : undefined).code;
      const reason = error instanceof Error && error.name === 'TimeoutError' ? 'timeout'
        : code === 'ECONNRESET' ? 'connection-reset' : 'fetch-failed';
      throw new FeishuError('unavailable', { reason });
    }
    const requestId = [response.headers.get('x-tt-logid'), response.headers.get('x-request-id')]
      .find(value => value && /^[A-Za-z0-9_-]{8,128}$/.test(value));
    const trace = { httpStatus: response.status, ...(requestId ? { providerRequestId: requestId } : {}) };
    let body: Json;
    try { body = object(await response.json()); }
    catch { throw new FeishuError('unavailable', { ...trace, reason: 'unreadable-response' }); }
    const code = Number(body.code ?? 0);
    if (!response.ok || code !== 0 || body.error) {
      const diagnostic = { ...trace, ...(Number.isSafeInteger(code) && code > 0 ? { providerCode: code } : {}) };
      if (kind === 'device-token') {
        if (body.error === 'authorization_pending') throw new FeishuError('pending', diagnostic);
        if (body.error === 'slow_down') throw new FeishuError('slow-down', diagnostic);
        if (body.error === 'access_denied') throw new FeishuError('denied', diagnostic);
        if (body.error === 'expired_token' || body.error === 'invalid_grant') throw new FeishuError('expired', diagnostic);
      }
      const tokenRequest = kind !== 'api';
      if (body.error === 'invalid_scope' || code === 20068 || code === 99991672 || code === 99991679 || response.status === 403) {
        throw new FeishuError('permissions', diagnostic);
      }
      if (response.status === 401 && !tokenRequest || tokenRequest && ([20008, 20009, 20010, 20024, 20026, 20037, 20064, 20066, 20073].includes(code) || body.error === 'invalid_grant') ||
        !tokenRequest && [20005, 99991663, 99991668, 99991677].includes(code)) throw new FeishuError('reconnect', diagnostic);
      throw new FeishuError('unavailable', diagnostic);
    }
    return body;
  }

  async function requestToken(grant: Record<string, string>, grants?: Grants) {
    if (!configuration) throw new FeishuError('not-connected');
    return provider(accounts + '/oauth/v3/token', {
      method: 'POST', headers: formHeaders,
      body: new URLSearchParams({ client_id: configuration.appId, client_secret: configuration.appSecret,
        ...(grants ? { scope: oauthScope(grants) } : {}), ...grant }).toString(),
    }, grants ? 'token' : 'device-token');
  }

  function grantedScopes(result: Json, grants: Grants) {
    const granted = string(result.scope).split(/\s+/).filter(Boolean);
    if (!calendarScopes.every(item => granted.includes(item))) throw new FeishuError('permissions');
    for (const key of grantNames) {
      const [scope, error] = grantScopes[key];
      if (grants[key] && !granted.includes(scope)) throw new FeishuError(error);
    }
    return granted;
  }

  const hasExtraScopes = (granted: string[], grants: Grants) => {
    const allowed = [...scopes(grants), 'offline_access', 'auth:user.id:read', 'user_profile'];
    return granted.some(item => !allowed.includes(item));
  };

  function readToken(result: Json, grants: Grants): Token {
    const access = string(result.access_token);
    const expires = Number(result.expires_in);
    if (!access || !Number.isFinite(expires) || expires <= 0 ||
      result.token_type && string(result.token_type).toLowerCase() !== 'bearer') {
      throw new FeishuError('unavailable', { reason: 'missing-token-fields' });
    }
    if (hasExtraScopes(grantedScopes(result, grants), grants)) throw new FeishuError('permissions');
    const refresh = string(result.refresh_token) || undefined;
    const refreshExpires = Number(result.refresh_token_expires_in);
    return { access, expiresAt: now() + 1000 * expires, refresh,
      refreshExpiresAt: refresh && Number.isFinite(refreshExpires) ? now() + 1000 * refreshExpires : undefined };
  }

  async function refreshToken(refresh: string, grants: Grants) {
    return readToken(await requestToken({ grant_type: 'refresh_token', refresh_token: refresh }, grants), grants);
  }

  function active(required?: keyof Grants, account?: Connection['account']) {
    const current = connection;
    if (closed) throw new FeishuError('unavailable');
    if (!current) throw new FeishuError('not-connected');
    if (account && current.account !== account) throw new FeishuError('unavailable');
    if (required && !current[required]) throw new FeishuError(grantScopes[required][1]);
    const token = current.token;
    if (!token) throw new FeishuError('reconnect');
    return { ...current, token };
  }

  function usable(required: keyof Grants | undefined, account: Connection['account']) {
    const current = active(required, account);
    if (current.token === rejectedToken || current.token.expiresAt <= now()) {
      throw new FeishuError(canRefresh(current.token) ? 'unavailable' : 'reconnect');
    }
    return current;
  }

  function credentials({ account, token }: { account: Connection['account']; token: Token }): ReadCredentials {
    if (renewal?.token !== token || renewal.failed) renewal = { token };
    return { account, token, renewal };
  }

  function rejectToken({ account, token }: ReadCredentials) {
    if (connection?.account === account && connection.token === token && token !== rejectedToken) {
      rejectedToken = token;
      clearReads();
    }
  }

  function renew({ account, token, renewal: batch }: ReadCredentials) {
    // Reads already started with this token share even a failed renewal.
    return batch.attempt ??= serial(async () => {
      const current = active(undefined, account);
      if (current.token !== token) return;
      if (token.refresh && canRefresh(token)) {
        try {
          const replacement = await refreshToken(token.refresh, current);
          await save({ ...current, token: replacement });
          return;
        } catch (error) {
          logAuthorizationFailure('token-refresh', error);
          if (!(error instanceof FeishuError) || error.kind !== 'reconnect') throw error;
        }
      }
      await save({ ...current, token: null });
      throw new FeishuError('reconnect');
    }).catch(error => {
      batch.failed = true;
      throw error;
    });
  }

  async function readAuthorized<T>(read: (snapshot: ReadCredentials) => Promise<T>, required?: keyof Grants, cached?: CachedRead<T>) {
    let snapshot = credentials(active(required));
    const { account, token } = snapshot;
    if (token === rejectedToken || token.expiresAt - now() <= (canRefresh(token) ? expiryMargin : 0)) {
      await renew(snapshot);
      snapshot = credentials(usable(required, account));
    }
    async function request() {
      try { return await read(snapshot); }
      catch (error) {
        if (!(error instanceof FeishuError) || error.kind !== 'reconnect') throw error;
        rejectToken(snapshot);
      }
      await renew(snapshot);
      const replacement = credentials(usable(required, account));
      try { return await read(replacement); }
      catch (error) {
        if (error instanceof FeishuError && error.kind === 'reconnect') {
          rejectToken(replacement);
          await serial(async () => {
            if (connection?.account === account && connection.token === replacement.token) await save({ ...connection, token: null });
          });
        }
        throw error;
      }
    }
    const load = async () => {
      usable(required, account);
      try {
        const value = await request();
        usable(required, account);
        return value;
      } catch (error) {
        if (error instanceof FeishuError && error.kind.endsWith('permissions') && connection?.account === account) cached?.cache.clear();
        throw error;
      }
    };
    const value = await (cached ? cached.cache.read(cached.key, cached.fresh, load) : load());
    usable(required, account);
    return value;
  }

  async function calendar({ account, token }: ReadCredentials, start: number, end: number) {
    const headers = { Authorization: 'Bearer ' + token.access };
    const primary = () => calendarId.read('primary', false, async () => {
      const result = await provider(open + '/open-apis/calendar/v4/calendars/primary', { method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' }, body: '{}' });
      const id = string(object(object(array(object(result.data).calendars)[0]).calendar).calendar_id);
      if (!id) throw new FeishuError('unavailable');
      return id;
    });
    const query = new URLSearchParams({ start_time: String(start), end_time: String(end) });
    const events = async (id: string) => {
      active(undefined, account);
      return eventList(object((await provider(open + '/open-apis/calendar/v4/calendars/' +
        encodeURIComponent(id) + '/events/instance_view?' + query, { headers })).data).items);
    };
    const id = await primary();
    try { return await events(id); }
    catch (error) {
      if (!(error instanceof FeishuError) || ![191000, 191001].includes(error.diagnostic?.providerCode ?? 0)) throw error;
      usable(undefined, account);
      calendarId.removeValue('primary', id);
      return events(await primary());
    }
  }

  function tasks(pageToken: string | null, fresh: boolean) {
    return readAuthorized(async ({ token }) => {
      const query = new URLSearchParams({ type: 'my_tasks', completed: 'false', page_size: String(taskPageSize) });
      if (pageToken) query.set('page_token', pageToken);
      try {
        const result = await provider(open + '/open-apis/task/v2/tasks?' + query, { headers: { Authorization: 'Bearer ' + token.access } });
        return taskPage(object(result.data), pageToken);
      } catch (error) {
        if (error instanceof FeishuError && error.kind === 'permissions') throw new FeishuError('task-permissions');
        throw error;
      }
    }, 'tasks', { cache: taskReads, key: pageToken ?? '', fresh });
  }

  async function componentSignature<T extends string>({ account, token }: ReadCredentials, frameUrl: string, api: T, scopeError: ScopeError): Promise<FeishuComponentSignature<T>> {
    const id = account.openId;
    if (!configuration || !id) throw new FeishuError(scopeError);
    let ticket: string;
    try {
      const result = await provider(open + '/open-apis/jssdk/ticket/get', { method: 'POST', headers: { Authorization: 'Bearer ' + token.access } });
      ticket = string(object(result.data).ticket);
    } catch (error) {
      if (error instanceof FeishuError && error.kind === 'permissions') throw new FeishuError(scopeError);
      throw error;
    }
    if (!ticket) throw new FeishuError('unavailable');
    const timestamp = now();
    const nonceStr = randomBytes(16).toString('hex');
    const signature = createHash('sha1').update('jsapi_ticket=' + ticket + '&noncestr=' + nonceStr + '&timestamp=' + timestamp + '&url=' + frameUrl).digest('hex');
    return { openId: id, appId: configuration.appId, url: frameUrl, signature, nonceStr, timestamp, jsApiList: [api] };
  }

  function documentPreview(src: string, frameUrl: string): Promise<FeishuDocumentPreview> {
    return readAuthorized(async snapshot => ({ src, auth: await componentSignature(snapshot, frameUrl, 'DocsComponent', 'document-permissions') }), 'documents');
  }

  function webComponent(kind: FeishuWebComponentKind, frameUrl: string, requestedMember?: string): Promise<FeishuWebComponent> {
    return readAuthorized(async snapshot => {
      const auth = await componentSignature(snapshot, frameUrl, kind === 'selector' ? 'selector' : 'user_profile', grantScopes[kind][1]);
      return kind === 'profile' ? { auth, member: requestedMember ?? auth.openId } : { auth };
    }, kind);
  }

  function searchDocuments(query: string, pageToken: string | null, recent = false) {
    return readAuthorized(async ({ token }) => {
      try {
        const end = Math.floor(now() / 1000);
        const filter = recent ? { open_time: { start: end - 30 * 86_400, end }, sort_type: 'OPEN_TIME' } : {};
        const result = await provider(open + '/open-apis/search/v2/doc_wiki/search', {
          method: 'POST', headers: { Authorization: 'Bearer ' + token.access, 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ query, page_size: searchPageSize, ...(pageToken ? { page_token: pageToken } : {}),
            doc_filter: { doc_types: ['DOCX', 'DOC'], ...filter }, wiki_filter: { doc_types: ['DOCX', 'DOC', 'WIKI'], ...filter } }),
        });
        const page = searchPage(object(result.data), pageToken);
        return recent ? { items: page.items } : page;
      } catch (error) {
        if (error instanceof FeishuError && error.kind === 'permissions') throw new FeishuError('search-permissions');
        throw error;
      }
    }, 'search');
  }

  async function startAuthorization(): Promise<FeishuAuthorization> {
    if (!configuration || closed) throw new FeishuError('not-connected');
    clearAuthorization();
    try {
      const result = await provider(accounts + '/oauth/v1/device_authorization', {
        method: 'POST',
        headers: { ...formHeaders, Authorization: 'Basic ' + Buffer.from(configuration.appId + ':' + configuration.appSecret).toString('base64') },
        body: new URLSearchParams({ client_id: configuration.appId, scope: oauthScope(allGrants) }).toString(),
      });
      const deviceCode = string(result.device_code);
      const url = trustedHttps(result.verification_uri_complete, ['accounts.feishu.cn']);
      const expiresIn = Number(result.expires_in ?? 240);
      const interval = Number(result.interval ?? 5);
      if (!deviceCode || !url || new URL(url).origin !== accounts || !Number.isSafeInteger(expiresIn) || expiresIn <= 0 ||
        !Number.isSafeInteger(interval) || interval <= 0 || interval >= expiresIn) {
        throw new FeishuError('unavailable', { reason: 'invalid-device-response' });
      }
      const started = now();
      const intervalMs = interval * 1000;
      attempt = { id: opaque(), deviceCode, intervalMs, nextPollAt: started + intervalMs, expiresAt: started + Math.min(expiresIn, 600) * 1000 };
      scheduleAuthorization(attempt);
      console.info('[feishu] authorization started');
      return { id: attempt.id, url, retryAfterMs: intervalMs };
    } catch (error) {
      logAuthorizationFailure('device', error);
      throw error;
    }
  }

  function logAuthorizationFailure(stage: string, error: unknown) {
    const failure = error instanceof FeishuError ? error : undefined;
    // Provider bodies and exceptions can include credentials.
    console.warn('[feishu] authorization failed', JSON.stringify({ stage, kind: failure?.kind ?? 'unavailable', ...failure?.diagnostic }));
  }

  async function finishAuthorization(id: unknown): Promise<FeishuAuthorizationResult> {
    if (completed && completed.id === id && completed.expiresAt > now()) {
      if (completed.error) throw new FeishuError(completed.error);
      return { state: 'connected' };
    }
    const current = attempt;
    if (!configuration || !current || current.id !== id) throw new FeishuError('expired');
    if (current.expiresAt <= now()) {
      const error = new FeishuError('expired');
      completeAuthorization(current, error.kind);
      logAuthorizationFailure('device-token', error);
      throw error;
    }
    const remaining = current.nextPollAt - now();
    if (remaining > 0) {
      if (!current.timer) scheduleAuthorization(current);
      return { state: 'pending', retryAfterMs: Math.min(remaining, current.expiresAt - now()) };
    }
    let stage = 'device-token';
    try {
      const result = await requestToken({ grant_type: deviceGrant, device_code: current.deviceCode });
      const granted = grantedScopes(result, connection && status().state === 'connected' ? connection : {});
      // Keep a working connection if the new approval dropped an existing scope.
      const grants: Grants = {};
      for (const key of grantNames) if (granted.includes(grantScopes[key][0])) grants[key] = true;
      // Feishu can include scopes approved earlier for this app. Never use or store a broader token.
      let token: Token;
      if (hasExtraScopes(granted, grants)) {
        stage = 'narrow-scopes';
        const refresh = string(result.refresh_token);
        if (!refresh) throw new FeishuError('permissions');
        token = await refreshToken(refresh, grants);
      } else token = readToken(result, grants);
      stage = 'profile';
      const info = object((await provider(open + '/open-apis/authen/v1/user_info', { headers: { Authorization: 'Bearer ' + token.access } })).data);
      const name = string(info.name).trim().slice(0, 180);
      if (!name) throw new FeishuError('unavailable', { reason: 'missing-profile-name' });
      const needsId = grants.documents || grants.selector || grants.profile;
      const id = needsId ? feishuMemberId(info.open_id) : undefined;
      if (needsId && !id) throw new FeishuError('unavailable', { reason: 'missing-open-id' });
      stage = 'storage';
      await save({ appId: configuration.appId, account: { name, avatar: avatarUrl(info.avatar_url), openId: id }, token, ...grants });
      completeAuthorization(current);
      console.info('[feishu] authorization connected');
      return { state: 'connected' };
    } catch (error) {
      if (stage === 'device-token' && error instanceof FeishuError && (error.kind === 'pending' || error.kind === 'slow-down')) {
        if (error.kind === 'slow-down') current.intervalMs += 5000;
        const checked = now();
        current.nextPollAt = checked + current.intervalMs;
        scheduleAuthorization(current);
        return { state: 'pending', retryAfterMs: Math.max(0, Math.min(current.intervalMs, current.expiresAt - checked)) };
      }
      completeAuthorization(current, error instanceof FeishuError ? error.kind : 'unavailable');
      logAuthorizationFailure(stage, error);
      throw error;
    }
  }

  const json = (response: ServerResponse, statusCode: number, body: object) => {
    response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(body));
  };

  async function photo(response: ServerResponse) {
    const url = avatarUrl(connection?.account.avatar);
    if (!url) { response.writeHead(404).end(); return; }
    try {
      const upstream = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
      const type = upstream.headers.get('content-type')?.split(';')[0];
      if (!upstream.ok || !upstream.body || !type || !/^image\/(?:png|jpeg|webp|gif|avif)$/.test(type)) {
        await upstream.body?.cancel(); response.writeHead(404).end(); return;
      }
      const reader = upstream.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxAvatarSize) { await reader.cancel(); response.writeHead(404).end(); return; }
        chunks.push(value);
      }
      response.writeHead(200, { 'Content-Type': type }).end(Buffer.concat(chunks, size));
    } catch { response.writeHead(404).end(); }
  }

  async function handle(request: IncomingMessage, response: ServerResponse, url: URL, path: string, frameUrl?: string) {
    try {
      if (path === '/api/feishu/status' && request.method === 'GET') { json(response, 200, status()); return; }
      if (request.method === 'POST' || request.method === 'DELETE') {
        const origin = request.headers.origin;
        if (!origin || new URL(origin).host !== request.headers.host) { response.writeHead(403).end(); return; }
      }
      if (path === '/api/feishu/authorize' && request.method === 'POST') {
        json(response, 200, await serial(startAuthorization)); return;
      }
      if (path === '/api/feishu/authorize/poll' && request.method === 'POST') {
        json(response, 200, await serial(() => finishAuthorization(request.headers['x-yard-feishu-attempt']))); return;
      }
      if (path === '/api/feishu/authorize' && request.method === 'DELETE') {
        await serial(async () => {
          const id = request.headers['x-yard-feishu-attempt'];
          if (id && id === (attempt?.id ?? completed?.id)) clearAuthorization();
        });
        json(response, 200, {}); return;
      }
      if (path === '/api/feishu/connection' && request.method === 'DELETE') {
        await serial(async () => { clearAuthorization(); await save(null); });
        json(response, 200, status()); return;
      }
      if (path === '/api/feishu/avatar' && request.method === 'GET') { await photo(response); return; }
      if (path === '/api/feishu/agenda' && request.method === 'GET') {
        const start = Number(url.searchParams.get('start'));
        const end = Number(url.searchParams.get('end'));
        const current = now() / 1000;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start || end - start > 8 * day ||
          start < current - 9 * day || end > current + 9 * day) { json(response, 400, { error: 'invalid-range' }); return; }
        const cached = { cache: agendaReads, key: start + ':' + end, fresh: url.searchParams.get('fresh') === '1' };
        json(response, 200, { events: await readAuthorized(snapshot => calendar(snapshot, start, end), undefined, cached) }); return;
      }
      if (path === '/api/feishu/tasks' && request.method === 'GET') {
        const pageToken = url.searchParams.get('pageToken');
        if (pageToken !== null && !validPageToken(pageToken)) { json(response, 400, { error: 'invalid-page' }); return; }
        json(response, 200, await tasks(pageToken, url.searchParams.get('fresh') === '1')); return;
      }
      if (path === '/api/feishu/document-preview' && request.method === 'POST') {
        const input = request.headers['x-yard-feishu-document'];
        const src = typeof input === 'string' ? feishuDocumentUrl(input) : undefined;
        if (!src) { json(response, 400, { error: 'invalid-document' }); return; }
        if (!frameUrl) { json(response, 409, { error: 'document-preview-unconfigured' }); return; }
        json(response, 200, await documentPreview(src, frameUrl)); return;
      }
      if (path === '/api/feishu/web-component' && request.method === 'POST') {
        const kind = url.searchParams.get('kind');
        if (kind !== 'selector' && kind !== 'profile') { json(response, 400, { error: 'invalid-feishu-component' }); return; }
        const header = request.headers['x-yard-feishu-member'];
        const member = feishuMemberId(header);
        if (header !== undefined && (kind !== 'profile' || !member)) { json(response, 400, { error: 'invalid-feishu-member' }); return; }
        if (!frameUrl) { json(response, 409, { error: 'document-preview-unconfigured' }); return; }
        json(response, 200, await webComponent(kind, frameUrl, member)); return;
      }
      if (path === '/api/feishu/document-search' && request.method === 'GET') {
        const query = (url.searchParams.get('q') ?? '').trim();
        const pageToken = url.searchParams.get('pageToken');
        if (!query || [...query].length > feishuSearchQueryLimit || /[\x00-\x1f\x7f]/.test(query)) {
          json(response, 400, { error: 'invalid-search' }); return;
        }
        if (pageToken !== null && !validPageToken(pageToken)) { json(response, 400, { error: 'invalid-page' }); return; }
        json(response, 200, await searchDocuments(query, pageToken)); return;
      }
      if (path === '/api/feishu/document-recent' && request.method === 'GET') {
        json(response, 200, await searchDocuments('', null, true)); return;
      }
      response.writeHead(404).end();
    } catch (error) {
      const kind = error instanceof FeishuError ? error.kind : 'unavailable';
      json(response, kind.endsWith('permissions') ? 403
        : kind === 'unavailable' ? 502 : 409, { error: kind });
    }
  }
  return { handle, close: () => serial(async () => { closed = true; clearAuthorization(); clearReads(); }) };
}
