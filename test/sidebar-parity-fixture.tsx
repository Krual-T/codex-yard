// Standalone browser entry for verify-sidebar-parity.ts. Disposable protocol data only.
import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserSidebarSections } from '../src/native/browser-sidebar-sections.ts';
import type { StartupSidebar } from '../src/native/startup-sidebar.ts';
import type { HostMessage } from '../src/native/protocol.ts';
import '../src/workspace/workspace.css';
import '../src/workspace/activity-style.css';

async function hostCommand(endpoint: string, params: Record<string, unknown>) {
  const response = await fetch('/host', { method: 'POST', body: JSON.stringify({ endpoint, params }) });
  const reply = await response.json();
  if (!response.ok) throw new Error(reply.error);
  return reply;
}
const sections = new BrowserSidebarSections(localStorage, params => hostCommand('sidebar-sections', params), () => ['local']);
const publish = (data: unknown) => window.postMessage(data, location.origin);
Object.assign(window, {
  electronBridge: {
    getPathForFile: () => null,
    async sendMessageFromView(message: HostMessage) {
      if (message.type === 'persisted-atom-update') {
        const atoms = JSON.parse(localStorage.getItem('native-atoms') ?? '{}');
        atoms[String(message.key)] = message.value;
        localStorage.setItem('native-atoms', JSON.stringify(atoms));
        publish({ type: 'persisted-atom-updated', key: message.key, value: message.value });
      } else if (message.type === 'fetch') {
        try {
          const body = await hostCommand(String(message.url).split('/').at(-1)!, JSON.parse(String(message.body)));
          publish({ type: 'fetch-response', requestId: message.requestId, responseType: 'success', body });
        } catch (error) { publish({ type: 'fetch-response', requestId: message.requestId, responseType: 'error', error: (error as Error).message }); }
      } else if (message.request && message.type !== 'worker-request') {
        const reply = await fetch('/rpc', { method: 'POST', body: JSON.stringify(message) }).then(response => response.json());
        publish({ type: 'mcp-response', hostId: message.hostId ?? 'local', message: { id: message.request.id, ...reply } });
      }
    },
  },
  workbenchProjectSections: {
    snapshot: () => sections.projectSections(), load: () => sections.load().then(() => sections.projectSections()),
    move: sections.moveProject.bind(sections), create: sections.create.bind(sections), rename: sections.rename.bind(sections),
    remove: sections.remove.bind(sections), collapse: sections.collapse.bind(sections), reorder: sections.reorder.bind(sections),
    moveThread: sections.moveThread.bind(sections),
  },
  workbenchSidechatThreads: { supportsHost: () => true },
});

const [{ Sidebar }, { ArchiveConfirmation }, host] = await Promise.all([
  import('../src/workspace/sidebar.tsx'), import('../src/workspace/sidebar-thread-menu.tsx'), import('../src/workspace/host.ts'),
]);

function Fixture() {
  const [data, setData] = useState<StartupSidebar>();
  const [active, select] = useState('/');
  const [confirm, setConfirm] = useState<{ id: string; hostId: string; title: string }>();
  const refresh = useCallback(async () => { setData(await hostCommand('snapshot', {})); }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  async function archive(target: { id: string; hostId: string; title: string }, confirmed = false) {
    if (target.id === 'waiting' && !confirmed) { setConfirm(target); return; }
    await host.archiveThread(target.id, target.hostId);
    await refresh();
    window.dispatchEvent(new CustomEvent('yard-thread-archived', { detail: target }));
    setConfirm(undefined);
  }
  Object.assign(window, { sidebarFixture: { refresh } });
  return <div className="yard-source-frame" data-app-shell-sidebar-open="true" data-app-shell-responsive-sidebar="true" style={{ height: '100vh', display: 'flex' }}>
    <aside className="yard-source-sidebar" style={{ width: 340, height: '100vh' }}>
      <Sidebar data={data} remotes={[]} active={active} select={select} newChat={() => select('/')} connect={() => {}}
        rename={async (id, name, hostId) => { await host.renameThread(id, name, hostId); await refresh(); }}
        pin={async (threadId, pinned) => { await hostCommand('set-thread-pinned', { threadId, pinned }); await refresh(); }}
        archive={target => archive(target)} projectArchived={() => void refresh()} refresh={refresh} deleted={() => void refresh()}
        updateProject={async () => {}} loadOlder={async () => {}} commands={() => []} />
    </aside>
    <main style={{ padding: 24 }}><p>Disposable sidebar protocol fixture</p><output data-active-route="">{active}</output></main>
    {confirm && <ArchiveConfirmation title={confirm.title} cancel={() => setConfirm(undefined)} accept={() => void archive(confirm, true)} />}
  </div>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
