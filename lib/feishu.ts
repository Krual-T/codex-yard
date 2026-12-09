export interface FeishuAccount {
  name: string;
  organization?: string;
  avatarUrl?: string;
  taskAccess?: true;
  documentAccess?: true;
  documentSearchAccess?: true;
  selectorAccess?: true;
  memberProfileAccess?: true;
}

export type FeishuStatus =
  | { state: 'unconfigured' | 'disconnected' }
  | { state: 'connected' | 'reconnect'; account: FeishuAccount };

export interface FeishuAuthorization {
  id: string;
  url: string;
  retryAfterMs: number;
}

export type FeishuAuthorizationResult =
  | { state: 'pending'; retryAfterMs: number }
  | { state: 'connected' };

export interface FeishuEvent {
  id: string;
  title: string;
  start: number | string;
  end: number | string;
  url?: string;
}

export interface FeishuTask {
  id: string;
  title: string;
  description: string;
  due?: number | string;
  url: string;
}

export interface FeishuTasks {
  items: FeishuTask[];
  nextPageToken?: string;
}

export type FeishuWebComponentKind = 'selector' | 'profile';

export interface FeishuComponentSignature<T extends string> {
  openId: string;
  appId: string;
  timestamp: number;
  nonceStr: string;
  url: string;
  signature: string;
  jsApiList: [T];
}

export interface FeishuDocumentPreview {
  src: string;
  auth: FeishuComponentSignature<'DocsComponent'>;
}

export interface FeishuWebComponent {
  auth: FeishuComponentSignature<'selector' | 'user_profile'>;
  member?: string;
}

export interface FeishuDocumentSearch {
  items: { title: string; url: string; snippet?: string }[];
  nextPageToken?: string;
}

export const feishuSearchQueryLimit = 30;

export function feishuMemberId(value: unknown): string | undefined {
  if (typeof value === 'string' && /^ou_[A-Za-z0-9_-]{1,124}$/.test(value)) return value;
}

export function feishuDocumentUrl(input: string, includeLegacy = false) {
  if (input.length > 2048) return;
  try {
    const url = new URL(input);
    const path = includeLegacy ? /^\/(?:docx|wiki|docs)\/[A-Za-z0-9_-]{1,128}\/?$/
      : /^\/(?:docx|wiki)\/[A-Za-z0-9_-]{1,128}\/?$/;
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      (url.hostname === 'feishu.cn' || url.hostname.endsWith('.feishu.cn')) &&
      path.test(url.pathname)) {
      return url.origin + url.pathname.replace(/\/$/, '');
    }
  } catch {}
}
