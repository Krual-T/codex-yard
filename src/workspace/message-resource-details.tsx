import { useCallback, useContext } from 'react';
import { request } from './host.ts';
import { WorkspaceOutputLinks } from './message-markdown.tsx';
import { externalMessageUrl, type MessageResource } from './message-link-target.ts';
import { PageDialog, PageError, usePageData } from './page-controls.tsx';
import type { OutputFile } from './output-types.ts';

type App = { id: string; name: string; description?: string | null; installUrl?: string | null; isAccessible: boolean; isEnabled: boolean };
type Plugin = { description?: string; summary?: { name?: string; interface?: { displayName?: string; shortDescription?: string }; installed?: boolean; enabled?: boolean }; mcpServers?: string[] };
type Details = { title: string; description?: string; url?: string; usable?: boolean; contents?: string[] };

export function ArtifactTemplateDetails({ name, label, preview, skill, use, close }: {
  name: string; label: string; preview?: OutputFile; skill?: OutputFile; use(): void; close(): void;
}) {
  const workspace = useContext(WorkspaceOutputLinks);
  return <PageDialog title={name} close={close}><p>{label}</p>
    <footer>
      {preview && <button type="button" onClick={() => { workspace?.open(preview); close(); }}>View template</button>}
      {skill && <button type="button" onClick={() => { workspace?.open(skill); close(); }}>View instructions</button>}
      {skill && workspace?.appendPrompt && <button type="button" onClick={() => {
        workspace.appendPrompt?.('Edit this template [' + name + '](<' + skill.path + '>) using $template-creator.'); close();
      }}>Edit template</button>}
      <button type="button" onClick={() => { use(); close(); }}>Use template</button>
    </footer>
  </PageDialog>;
}

export default function MessageResourceDetails({ resource, hostId, threadId, cwd, close }: {
  resource: MessageResource; hostId: string; threadId?: string; cwd?: string; close(): void;
}) {
  const workspace = useContext(WorkspaceOutputLinks);
  const read = useCallback(async (): Promise<Details> => {
    if (resource.kind === 'app') {
      let cursor: string | null = null;
      const seen = new Set<string>();
      do {
        const page: { data: App[]; nextCursor: string | null } = await request('app/list', { threadId, cursor, limit: 100 }, { hostId });
        const app = page.data.find(app => app.id === resource.id);
        if (app) return { title: app.name, description: app.description ?? undefined, url: app.installUrl ?? undefined, usable: app.isAccessible && app.isEnabled };
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor)) break;
        if (cursor) seen.add(cursor);
      } while (cursor);
      throw new Error('This app is unavailable on the selected host.');
    }
    if (resource.kind === 'plugin') {
      const at = resource.id.lastIndexOf('@');
      const name = at < 0 ? resource.id : resource.id.slice(0, at);
      let market = at < 0 ? undefined : resource.id.slice(at + 1), path: string | undefined;
      // Resolve local marketplaces using the same inventory as Plugins, including SSH hosts.
      const installed: { marketplaces: { name: string; path?: string; plugins: { id: string; name: string; enabled?: boolean; interface?: { displayName?: string; shortDescription?: string } }[] }[] } =
        await request('plugin/installed', { cwds: cwd ? [cwd] : [] }, { hostId });
      const found = installed.marketplaces.find(entry => entry.plugins.some(plugin => plugin.id === resource.id || (!market && plugin.name === name)));
      if (found) { market = found.name; path = found.path; }
      const cached = found?.plugins.find(plugin => plugin.id === resource.id || plugin.name === name);
      if (cached && !path) return { title: cached.interface?.displayName ?? cached.name,
        description: cached.interface?.shortDescription, usable: cached.enabled !== false };
      const result: { plugin: Plugin } = await request('plugin/read', { pluginName: name,
        ...(path ? { marketplacePath: path } : market ? { remoteMarketplaceName: market } : {}) }, { hostId });
      const summary = result.plugin.summary;
      return { title: summary?.interface?.displayName ?? summary?.name ?? name,
        description: result.plugin.description ?? summary?.interface?.shortDescription,
        usable: summary?.installed !== false && summary?.enabled !== false };
    }
    if (!threadId) throw new Error('Open this resource from its conversation.');
    const result: { contents: { text?: string; blob?: string; mimeType?: string }[] } = await request('mcpServer/resource/read', {
      threadId, server: resource.server, uri: resource.uri,
    }, { hostId });
    return { title: resource.server, description: resource.uri,
      contents: result.contents.map(content => content.text ?? 'Binary resource (' + (content.mimeType ?? 'application/octet-stream') + ')') };
  }, [resource, hostId, threadId, cwd]);
  const data = usePageData(read);
  const url = data.value?.url && externalMessageUrl(data.value.url);
  return <PageDialog title={data.value?.title ?? (resource.kind === 'mcp-resource' ? resource.server : resource.id)} close={close}>
    {!data.value && !data.error && <p role="status">Loading…</p>}
    <PageError error={data.error} retry={data.refresh} />
    {data.value?.description && <p className="yard-reply-resource-content">{data.value.description}</p>}
    {data.value?.contents?.map((text, index) => <pre className="yard-reply-resource-content" key={index}>{text}</pre>)}
    <footer>
      <button type="button" onClick={close}>Close</button>
      {url && <a href={url} target="_blank" rel="noopener noreferrer">Open app</a>}
      {resource.kind !== 'mcp-resource' && data.value?.usable && workspace?.appendPrompt && <button type="button" onClick={() => {
        workspace.appendPrompt?.('Use [@' + data.value!.title + '](' + resource.kind + '://' + resource.id + ') to '); close();
      }}>Use {resource.kind}</button>}
    </footer>
  </PageDialog>;
}
