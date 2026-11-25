export type MessageResource = { kind: 'plugin'; id: string } | { kind: 'app'; id: string } | { kind: 'mcp-resource'; server: string; uri: string };
export type MessageLinkTarget = { kind: 'thread'; id: string; hostId?: string } | { kind: 'page' | 'browser-tab' | 'external'; href: string } | { kind: 'site'; id: string }
  | MessageResource | { kind: 'skill'; path: string } | { kind: 'hidden' };

export function externalMessageUrl(raw: string) {
  try { const url = new URL(raw); return /^(https?:|mailto:)$/.test(url.protocol) ? url.href : undefined; } catch { return; }
}

/** Protocols emitted by the pinned Codex link classifier, before ordinary file links. */
export function messageLinkTarget(href: string, label = ''): MessageLinkTarget | undefined {
  if (href.startsWith('browser-skill:')) return { kind: 'hidden' };
  try {
    const thread = /^(?:thread:\/\/|agent:\/\/|subagent:\/\/|codex:\/\/threads\/)([\w-]+)(?:\?hostId=([^?#&/]+))?$/.exec(href);
    if (thread) {
      const hostId = thread[2] && decodeURIComponent(thread[2]);
      if (hostId && !/^[\w.:-]+$/.test(hostId)) return;
      return { kind: 'thread', id: thread[1]!, ...(hostId ? { hostId } : {}) };
    }
    if (href.startsWith('chatgpt-conversation://')) {
      const id = decodeURIComponent(href.slice(23)).trim();
      if (/^[\w-]+$/.test(id)) return { kind: 'external', href: 'https://chatgpt.com/c/' + encodeURIComponent(id) };
      return;
    }
    const page = /^(page|space):\/\/([A-Za-z0-9][\w.~-]{0,199})(?:#([A-Za-z0-9][\w.~-]{0,199}))?$/.exec(href);
    if (page && (page[1] === 'page' || !page[3])) return { kind: 'page', href: 'https://chatgpt.com/space/' + page[2] + (page[3] ? '#' + page[3] : '') };
    const plugin = /^plugin:\/\/([^?\s]+)(?:\?(.*))?$/.exec(href);
    if (plugin) {
      const params = new URLSearchParams(plugin[2]);
      if (params.get('mention') === 'tab-v1') {
        const url = externalMessageUrl(params.get('url') ?? '');
        if (url && /^https?:/.test(url)) return { kind: 'browser-tab', href: url };
        return;
      }
      const site = params.get('site');
      if (site) return messageLinkTarget(site, label);
      if (/^[\w.-]+(?:@[\w.-]+)?$/.test(plugin[1]!)) return { kind: 'plugin', id: plugin[1]! };
      return;
    }
    const app = /^app:\/\/([\w-]+)$/.exec(href);
    if (app) return { kind: 'app', id: app[1]! };
    if (href.startsWith('sites-project://')) {
      const id = decodeURIComponent(href.slice(16)).trim();
      if (/^[\w-]+$/.test(id)) return { kind: 'site', id };
      return;
    }
    if (href.startsWith('mcp-resource://')) {
      const slash = href.indexOf('/', 15);
      if (slash < 0) return;
      const server = decodeURIComponent(href.slice(15, slash));
      const tail = href.slice(slash + 1), queryAt = tail.indexOf('?');
      const query = new URLSearchParams(queryAt < 0 ? '' : tail.slice(queryAt + 1));
      const uri = decodeURIComponent(query.has('connector_id') || query.has('link_id') ? tail.slice(0, queryAt) : tail);
      if (server && uri && !/[\x00-\x1f]/.test(server + uri)) return { kind: 'mcp-resource', server, uri };
      return;
    }
    if (label.trim().startsWith('$') && !/^[a-z][\w+.-]*:/i.test(href)) return { kind: 'skill', path: href };
    const url = externalMessageUrl(href);
    if (url) return { kind: 'external', href: url };
  } catch { /* A malformed encoded mention remains readable. */ }
}
