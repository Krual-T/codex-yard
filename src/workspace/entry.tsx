import { Archive, ArrowLeft, ArrowRight, AtSign, CalendarClock, ChevronDown, PanelLeft, Pin, PinOff, SquarePen, SquareTerminal } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { isWorkspacePageRoute, parseWorkspaceThreadRoute, sourceWorkspaceRoute, usesPinnedToolRenderer, workspaceThreadRoute } from '../native/history-startup.ts';
import { compareStartupThreads, reconcileSidebarThread, sidebarActivity, visibleSidebarThreads, type StartupHost, type StartupProject, type StartupProjectSelection, type StartupSidebar, type StartupThread } from '../native/startup-sidebar.ts';
import { installMobileInput } from '../native/mobile-input.ts';
import { activeTurnBeforeArchive, archiveThread, browserAtoms, forkConversation, initialHistory, interruptTurn, olderSidebar, onSidebarChanged, onThreadName, readSidebarThread, remoteHosts, renameThread, selectLocalProject, sendExistingThread, sendHostMessage, sendNewThread, setThreadPinned, sidebar, sidechats, updateSidebarProject, WorkspaceRequestError, type SidebarChange } from './host.ts';
import { Composer, moveComposerDraft, type ComposerHandle } from './composer.tsx';
import { threadDisplayTitle } from './composer-input.ts';
import { AsyncQuestionsProvider } from './async-questions.tsx';
import { HomePendingMessages, Transcript, useConversation } from './conversation.tsx';
import type { ConversationView } from './conversation.tsx';
import { ConversationPanels } from './conversation-panels.tsx';
import { McpAppTabs } from './mcp-app.tsx';
import { TurnStream } from './turn-stream.ts';
import { conversationScope, pendingMessages } from './pending-messages.ts';
import { useSubagentDirectory } from './turn-agents.tsx';
import { ArchiveConfirmation, HeaderChatActions } from './sidebar-thread-menu.tsx';
import { ThreadNameEditor, ThreadTitle } from './thread-title.tsx';
import { copyChat } from './thread-copy.ts';
import { isInputRequest, useTurnRequests } from './turn-requests.tsx';
import { TerminalPanel, type WorkspaceTerminalSession } from './terminal-panel.tsx';
import { HomeTerminal } from './home-terminal.tsx';
import { Sidebar, type ArchiveTarget, type RemoteSidebar } from './sidebar.tsx';
import { FeishuConnectionProvider } from './feishu-connection.tsx';
import { CodeupConnectionProvider } from './codeup-connection.tsx';
import { startWorkspacePreferences } from './preferences.ts';
import { type WorkspaceCommand } from './workspace-search.tsx';
import { WorkspaceIcon } from './workspace-icon.tsx';
import { WorkspaceOutputLinks } from './message-markdown.tsx';
import { FileContextMenuProvider } from './file-context-menu.tsx';
import { ScopedComposerContext } from './composer-context.tsx';
import { WorkspaceMessageActions } from './message-native-content.tsx';
import { SidebarSplitter } from './sidebar-splitter.tsx';
import { useSidebarGesture } from './sidebar-gesture.ts';
import './workspace.css';
import './activity-style.css';

installMobileInput();
const ScheduledPage = lazy(() => import('./scheduled.tsx'));
const SettingsPage = lazy(() => import('./settings.tsx'));
const FeishuPage = lazy(() => import('./feishu-page.tsx'));
const CodeupPage = lazy(() => import('./codeup-page.tsx'));
const PluginsPage = lazy(() => import('./plugins.tsx'));

function currentRoute() {
  return sourceWorkspaceRoute(location);
}

const browserNavigation = (window as Window & { navigation?: EventTarget & {
  readonly canGoBack: boolean; readonly canGoForward: boolean;
} }).navigation;
function subscribeNavigation(listener: () => void) {
  browserNavigation?.addEventListener('currententrychange', listener);
  return () => browserNavigation?.removeEventListener('currententrychange', listener);
}
const canGoBack = () => browserNavigation?.canGoBack ?? true;
const canGoForward = () => browserNavigation?.canGoForward ?? true;

const initialRoute = currentRoute();
const recent = sidebar();
function openRoute(route: string): ConversationView | undefined {
  if (usesPinnedToolRenderer(route)) return;
  const thread = parseWorkspaceThreadRoute(route);
  if (!thread) return;
  const { threadId, hostId } = thread;
  const pending = initialHistory(threadId, hostId);
  void pending.catch(() => {});
  return { stream: new TurnStream(threadId, hostId), pending };
}
const initialView = openRoute(initialRoute);
function routedView(previous: ConversationView | undefined, route: string) {
  const target = parseWorkspaceThreadRoute(route);
  return target && previous?.stream.threadId === target.threadId && previous.stream.hostId === target.hostId ? previous : openRoute(route);
}
recent.catch(() => {});

function recentThread(snapshot: StartupSidebar | undefined, thread: StartupThread): StartupSidebar {
  const { projects = [], pinnedIds = [], threads = [], selectedProjectId = null, locale = 'zh-CN' } = snapshot ?? {};
  return { ...snapshot, projects, pinnedIds, selectedProjectId, locale, threads: mergeRows([thread], threads) };
}

function mergeRows(leading: StartupThread[], trailing: StartupThread[]) {
  const ids = new Set(leading.map(thread => thread.id));
  return [...leading, ...trailing.filter(thread => !ids.has(thread.id))].sort(compareStartupThreads);
}


function App() {
  const [pageRoute, setPageRoute] = useState(initialRoute);
  const toolPage = isWorkspacePageRoute(pageRoute);
  const [chatMounted, setChatMounted] = useState(!isWorkspacePageRoute(initialRoute));
  const [view, setView] = useState(initialView);
  const stream = view?.stream;
  const id = stream?.threadId;
  const hostId = stream?.hostId ?? 'local';
  const route = id ? workspaceThreadRoute(hostId, id) : undefined;
  const backEnabled = useSyncExternalStore(subscribeNavigation, canGoBack);
  const forwardEnabled = useSyncExternalStore(subscribeNavigation, canGoForward);
  const [data, setData] = useState<StartupSidebar>();
  const [hosts, setHosts] = useState<StartupHost[]>([]);
  const [snapshots, setSnapshots] = useState(() => new Map<string, RemoteSidebar>());
  const [names, setNames] = useState(() => new Map<string, string>());
  const [fault, setFault] = useState<string>();
  const [sidebarError, setSidebarError] = useState<string>();
  const projectMenu = useId();
  const [projectOverride, setProject] = useState<StartupProjectSelection | null>();
  const projectSelection = projectOverride === undefined ? data?.selectedProject : projectOverride;
  const [remoteProject, setRemoteProject] = useState<{ hostId: string; projectId: string }>();
  const homeHostId = remoteProject?.hostId ?? 'local';
  const homeSnapshot = remoteProject && snapshots.get(remoteProject.hostId);
  const homeHost = remoteProject && hosts.find(host => host.hostId === remoteProject.hostId);
  const localProjectId = projectSelection?.type === 'local' ? projectSelection.projectId : undefined;
  const project = remoteProject
    ? homeSnapshot?.data?.projects.find(row => row.id === remoteProject.projectId)
    : data?.projects.find(row => row.id === localProjectId);
  const projectId = project?.id;
  const homeDestinationKnown = remoteProject ? !!project && !!homeHost && !homeSnapshot?.pending && !homeSnapshot?.disconnected
    : !!data && (projectSelection === null || !!project);
  const homeScope = homeHostId === 'local' ? 'new-conversation' : 'new-conversation:' + homeHostId;
  const terminalKey = route ?? JSON.stringify([homeScope, projectId]);
  const [terminalSessions, setTerminalSessions] = useState(() => new Map<string, WorkspaceTerminalSession>());
  const generation = useRef(0);
  const [newChatSend, setNewChatSend] = useState<number>();
  // The original editor keeps a recovery copy of the submitted draft. Wait
  // for its send to settle before a fresh home editor reads that copy.
  const returningToPendingSend = !id && newChatSend !== undefined && newChatSend !== generation.current;
  const workspace = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  const [suggestedPrompt, setSuggestedPrompt] = useState<{ text: string }>();
  const titleControl = useRef<{ edit(): void }>(null);
  const panels = useRef<import('./conversation-panels.tsx').ConversationPanelsHandle>(null);
  const mcpAppTabs = useMemo<NonNullable<React.ContextType<typeof McpAppTabs>>>(() => ({
    open: app => panels.current?.openMcpApp(app),
    close: id => panels.current?.closeMcpApp(id),
  }), []);
  const openChanges = useCallback((turnId: string) => panels.current?.openChanges(turnId), []);
  const branching = useRef(false);
  const archiving = useRef(false);
  const [confirmation, setConfirmation] = useState<{ target: ArchiveTarget; turnId: string; trigger: HTMLElement }>();
  const unlistedThreads = useRef(new Map<string, StartupThread>());
  const sidebarRevisions = useRef(new Map<string, number>());
  const sidebarChangedThreads = useRef(new Map<string, Set<string>>());
  const sidebarCursors = useRef(new Map<string, Set<string>>());
  const sidebarSizes = useRef(new Map<string, number>());
  const loadedSidebarHosts = useRef(new Set(['local']));
  useEffect(() => {
    if (data) sidebarSizes.current.set('local', data.threads.length);
    for (const [hostId, snapshot] of snapshots) if (snapshot.data) sidebarSizes.current.set(hostId, snapshot.data.threads.length);
  }, [data, snapshots]);
  const [sidebarOpen, setSidebarOpen] = useState(() => !matchMedia('(max-width: 767px)').matches);
  const { frame, mobile } = useSidebarGesture(sidebarOpen, setSidebarOpen);
  const toggleSidebar = () => setSidebarOpen(value => !value);
  useEffect(() => {
    const revision = sidebarRevisions.current.get('local') ?? 0;
    recent.then(data => {
      if ((sidebarRevisions.current.get('local') ?? 0) !== revision) return;
      for (const thread of unlistedThreads.current.values()) data = recentThread(data, thread);
      setData(previous => (sidebarRevisions.current.get('local') ?? 0) === revision ? previous ?? data : previous);
    }, error => {
      if ((sidebarRevisions.current.get('local') ?? 0) === revision) setFault(String(error));
    });
  }, []);
  const rememberName = useCallback((id: string, name: string, hostId: string) => {
    const key = workspaceThreadRoute(hostId, id);
    setNames(previous => previous.get(key) === name ? previous : new Map(previous).set(key, name));
  }, []);
  useEffect(() => onThreadName(rememberName), [rememberName]);
  useEffect(() => {
    const update = () => {
      if (usesPinnedToolRenderer(currentRoute())) { location.replace(location.href); return; }
      const to = currentRoute();
      generation.current++; setFault(undefined); setPageRoute(to);
      if (!isWorkspacePageRoute(to)) { setChatMounted(true); setView(previous => routedView(previous, to)); }
    };
    window.addEventListener('popstate', update);
    return () => window.removeEventListener('popstate', update);
  }, []);
  const refreshSidebar = useCallback(async (hostId: string) => {
    const revisions = sidebarRevisions.current;
    const revision = (revisions.get(hostId) ?? 0) + 1;
    revisions.set(hostId, revision);
    sidebarCursors.current.delete(hostId);
    if (hostId !== 'local') setSnapshots(previous => {
      const snapshot = previous.get(hostId);
      return snapshot?.data && !snapshot.disconnected ? previous : new Map(previous).set(hostId, { ...snapshot, pending: true });
    });
    try {
      const changed = sidebarChangedThreads.current.get(hostId);
      let next = await sidebar(hostId);
      if (revisions.get(hostId) !== revision) return;
      // Re-read the already visible pages so external archives disappear and
      // recency changes keep backend ordering. Appending the old head keeps ghosts.
      const visibleCount = sidebarSizes.current.get(hostId) ?? 0;
      const cursors = new Set<string>();
      while (next.threads.length < visibleCount && next.nextCursor) {
        const cursor = next.nextCursor;
        if (cursors.has(cursor)) { next = { ...next, nextCursor: null }; break; }
        cursors.add(cursor);
        const page = await olderSidebar(hostId, cursor);
        if (revisions.get(hostId) !== revision) return;
        next = { ...next, threads: mergeRows(next.threads, page.threads), nextCursor: page.nextCursor };
      }
      if (hostId === 'local') {
        // Retain confirmed thread identities until the DB-only lister sees them.
        for (const thread of next.threads) unlistedThreads.current.delete(thread.id);
        for (const thread of unlistedThreads.current.values()) next = recentThread(next, thread);
      }
      const listedIds = new Set([...next.threads, ...next.pinnedThreads ?? []].map(thread => thread.id));
      // Confirm only rows provided by the sidebar lists. A metadata read
      // cannot introduce other conversations into this snapshot.
      const confirmations = await Promise.all([...(changed ?? [])].filter(id => listedIds.has(id)).map(async id => {
        try { return { id, result: await readSidebarThread(id, hostId) }; }
        catch { return { id, result: undefined }; }
      }));
      if (revisions.get(hostId) !== revision) return;
      sidebarCursors.current.set(hostId, cursors);
      loadedSidebarHosts.current.add(hostId);
      const confirmed = new Map(confirmations.map(value => [value.id, value.result]));
      const failed = new Set(confirmations.filter(value => !value.result).map(value => value.id));
      const syncError = failed.size ? 'Some chat statuses could not be refreshed. Retrying…' : undefined;
      for (const { id, result } of confirmations) if (result) changed?.delete(id);
      for (const id of changed ?? []) if (!listedIds.has(id)) changed?.delete(id);
      const apply = (previous?: StartupSidebar) => {
        if (revisions.get(hostId) !== revision) return previous;
        const previousRows = new Map([...previous?.pinnedThreads ?? [], ...previous?.threads ?? []].map(row => [row.id, row]));
        const reconcile = (row: StartupThread) => {
          const result = confirmed.get(row.id);
          if (result) return reconcileSidebarThread(row, result);
          // Keep the last confirmed row while its metadata read is unavailable.
          // It can leave only through the ordinary list or an archive event.
          return failed.has(row.id) ? previousRows.get(row.id) ?? row : row;
        };
        return { ...next, threads: next.threads.map(reconcile).sort(compareStartupThreads),
          pinnedThreads: next.pinnedThreads?.map(reconcile) };
      };
      setNames(previous => {
        if (revisions.get(hostId) !== revision) return previous;
        const names = new Map(previous);
        for (const thread of [...next.threads, ...next.pinnedThreads ?? []]) {
          const key = workspaceThreadRoute(hostId, thread.id);
          if (names.get(key) === thread.title) names.delete(key);
        }
        return names.size === previous.size ? previous : names;
      });
      if (hostId !== 'local') {
        setSnapshots(previous => revisions.get(hostId) !== revision ? previous
          : new Map(previous).set(hostId, { data: apply(previous.get(hostId)?.data), error: syncError }));
        return;
      }
      setData(apply);
      setSidebarError(syncError);
    } catch (error) {
      if (revisions.get(hostId) !== revision) return;
      if (hostId === 'local') setSidebarError('Chats may be out of date. Retrying…');
      else setSnapshots(previous => revisions.get(hostId) !== revision ? previous : new Map(previous).set(hostId, { data: previous.get(hostId)?.data, disconnected: true,
        error: error instanceof Error ? error.message : String(error) }));
      throw error;
    }
  }, []);
  useEffect(() => {
    let disposed = false, timer: number | undefined;
    const pending = new Set<string>(), reading = new Set<string>();
    const schedule = () => {
      if (!disposed && timer === undefined && !document.hidden) timer = window.setTimeout(flush, 100);
    };
    function flush() {
      timer = undefined;
      if (disposed || document.hidden) return;
      for (const hostId of pending) {
        if (reading.has(hostId)) continue;
        pending.delete(hostId); reading.add(hostId);
        void refreshSidebar(hostId).catch(console.error).finally(() => {
          reading.delete(hostId);
          if (pending.has(hostId)) schedule();
        });
      }
    }
    const refresh = ({ hostId, threadId, removed, active, reconcile, disconnected }: SidebarChange = {}) => {
      if (disposed) return;
      if (hostId && !loadedSidebarHosts.current.has(hostId)) return;
      const hosts = hostId ? [hostId] : [...loadedSidebarHosts.current];
      // Every observed change invalidates older list and metadata responses,
      // including read receipts and requests for input or approval.
      for (const id of hosts) sidebarRevisions.current.set(id, (sidebarRevisions.current.get(id) ?? 0) + 1);
      if (hostId && threadId) {
        let changed = sidebarChangedThreads.current.get(hostId);
        if (removed) changed?.delete(threadId);
        else if (reconcile) {
          if (!changed) { changed = new Set(); sidebarChangedThreads.current.set(hostId, changed); }
          changed.add(threadId);
        }
      }
      // Completion keeps the row until its activity and receipt are confirmed
      // together. An active=false event alone must not hide the conversation.
      if (hostId && threadId && (removed || active === true)) {
        const updateRows = (rows: StartupThread[]) => removed ? rows.filter(thread => thread.id !== threadId)
          : rows.map(thread => thread.id === threadId ? { ...thread, active: true as const } : thread);
        const update = (previous?: StartupSidebar) => previous && {
          ...previous, threads: updateRows(previous.threads),
          pinnedThreads: previous.pinnedThreads && updateRows(previous.pinnedThreads),
        };
        if (hostId === 'local') { if (removed) unlistedThreads.current.delete(threadId); setData(update); }
        else setSnapshots(previous => {
          const snapshot = previous.get(hostId);
          return new Map(previous).set(hostId, { ...snapshot, data: update(snapshot?.data) });
        });
      }
      if (disconnected) {
        if (hosts.includes('local')) setSidebarError('Connection lost. Chat statuses may be out of date.');
        setSnapshots(previous => new Map([...previous].map(([id, snapshot]) => hosts.includes(id)
          ? [id, { ...snapshot, pending: false, disconnected: true, error: 'Connection lost. Chat statuses may be out of date.' }] : [id, snapshot])));
        return;
      }
      for (const id of hosts) pending.add(id);
      schedule();
    };
    const foreground = () => { if (!document.hidden) refresh(); };
    const unsubscribe = onSidebarChanged(refresh);
    window.addEventListener('focus', foreground); window.addEventListener('pageshow', foreground);
    window.addEventListener('online', foreground); document.addEventListener('visibilitychange', foreground);
    const reconcile = window.setInterval(foreground, 15_000);
    return () => {
      disposed = true; if (timer !== undefined) clearTimeout(timer); clearInterval(reconcile); unsubscribe();
      window.removeEventListener('focus', foreground); window.removeEventListener('pageshow', foreground);
      window.removeEventListener('online', foreground); document.removeEventListener('visibilitychange', foreground);
    };
  }, [refreshSidebar]);
  const loadOlder = useCallback(async (hostId: string, cursor: string) => {
    const revision = sidebarRevisions.current.get(hostId);
    const page = await olderSidebar(hostId, cursor);
    if (sidebarRevisions.current.get(hostId) !== revision) return;
    const cursors = sidebarCursors.current.get(hostId) ?? new Set<string>();
    cursors.add(cursor);
    sidebarCursors.current.set(hostId, cursors);
    const nextCursor = page.nextCursor != null && !cursors.has(page.nextCursor) ? page.nextCursor : null;
    const append = (previous?: StartupSidebar) => sidebarRevisions.current.get(hostId) === revision && previous?.nextCursor === cursor
      ? { ...previous, threads: mergeRows(previous.threads, page.threads), nextCursor } : previous;
    if (hostId === 'local') setData(append);
    else setSnapshots(previous => {
      const snapshot = previous.get(hostId);
      return new Map(previous).set(hostId, { ...snapshot, data: append(snapshot?.data) });
    });
  }, []);
  const connect = useCallback((hostId: string) => { void refreshSidebar(hostId).catch(console.error); }, [refreshSidebar]);
  useEffect(() => {
    let mounted = true;
    void remoteHosts().then(profiles => {
      if (!mounted) return;
      setHosts(profiles);
      for (const host of profiles) if (host.autoConnect || host.hostId === initialView?.stream.hostId) connect(host.hostId);
    }, console.error);
    return () => { mounted = false; };
  }, [connect]);
  const refreshRecent = useCallback((id: string, hostId: string) => {
    if (hostId === 'local' && unlistedThreads.current.has(id)) void refreshSidebar(hostId).catch(console.error);
  }, [refreshSidebar]);
  const { page, more, fault: historyFault } = useConversation(view, refreshRecent);
  const imageHistory = useRef(page?.turns);
  imageHistory.current = page?.turns;
  const subagents = useSubagentDirectory(page?.thread ? id : undefined, hostId);
  const terminalCwd = page?.thread?.cwd;
  const terminalAvailable = id ? !!terminalCwd : homeDestinationKnown;
  const toggleTerminal = useCallback(() => {
    if (!terminalAvailable) return;
    const sessionId = crypto.randomUUID();
    setTerminalSessions(previous => {
      const next = new Map(previous);
      if (!next.delete(terminalKey)) next.set(terminalKey, { sessionId, hostId: id ? hostId : homeHostId, cwd: terminalCwd,
        conversationId: id, projectId: id ? undefined : projectId });
      return next;
    });
  }, [terminalAvailable, terminalKey, terminalCwd, hostId, homeHostId, id, projectId]);
  useEffect(() => {
    const shortcut = (event: MessageEvent) => {
      if (event.source === window && event.origin === location.origin && event.data?.type === 'toggle-terminal') toggleTerminal();
    };
    window.addEventListener('message', shortcut);
    return () => window.removeEventListener('message', shortcut);
  }, [toggleTerminal]);
  const navigate = useCallback((to: string, prepared?: ConversationView) => {
    const url = new URL('/', location.href);
    if (to !== '/') url.searchParams.set('initialRoute', to);
    if (usesPinnedToolRenderer(to)) {
      url.searchParams.set('workspaceReturn', currentRoute());
      location.assign(url);
      return;
    }
    generation.current++;
    window.history.pushState(null, '', url);
    if (matchMedia('(max-width: 767px)').matches) setSidebarOpen(false);
    setPageRoute(to); setFault(undefined);
    if (!isWorkspacePageRoute(to)) { setChatMounted(true); setView(previous => prepared ?? routedView(previous, to)); }
  }, []);
  useEffect(() => {
    if (suggestedPrompt && !id && composer.current) {
      composer.current.appendPrompt(suggestedPrompt.text); setSuggestedPrompt(undefined);
    }
  }, [suggestedPrompt, id]);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== location.origin || event.data?.type !== 'navigate-to-route' ||
          typeof event.data.path !== 'string') return;
      if (event.data.path === '/' || isWorkspacePageRoute(event.data.path) || usesPinnedToolRenderer(event.data.path) || parseWorkspaceThreadRoute(event.data.path)) navigate(event.data.path);
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [navigate]);
  // Register after the route listener, so a notification received during startup
  // can be delivered without reloading the page or losing its draft.
  useEffect(() => {
    void sendHostMessage({ type: 'browser-sidebar-owner-sync', ownerRoutePath: pageRoute }).catch(console.error);
  }, [pageRoute]);
  const branch = useCallback(async (turnId?: string) => {
    if (!stream || branching.current) return;
    const selected = generation.current;
    branching.current = true;
    setFault(undefined);
    try {
      const thread = await forkConversation(stream.threadId, turnId, stream.hostId);
      if (stream.hostId === 'local') {
        const item: StartupThread = { id: thread.id, projectId: thread.projectId ?? null,
          recencyAt: thread.recencyAt ?? thread.updatedAt ?? thread.createdAt,
          title: threadDisplayTitle(thread.name, thread.preview).slice(0, 240) };
        unlistedThreads.current.set(thread.id, item);
        setData(data => recentThread(data, item));
      }
      void refreshSidebar(stream.hostId).catch(console.error);
      if (selected === generation.current) navigate(workspaceThreadRoute(stream.hostId, thread.id));
    } catch (error) {
      if (selected === generation.current) setFault(error instanceof WorkspaceRequestError && error.uncertain
        ? 'The host did not confirm the branch. Check the sidebar before trying again.'
        : error instanceof Error ? error.message : String(error));
    } finally { branching.current = false; }
  }, [stream, navigate, refreshSidebar]);
  const saveProject = useCallback((value?: string) => {
    setProject(value ? { type: 'local', projectId: value } : null);
    const selected = generation.current;
    void selectLocalProject(value).catch(error => {
      if (selected === generation.current) setFault(error instanceof Error ? error.message : String(error));
    });
  }, []);
  function chooseProject(value?: string, owner = 'local') {
    if (homeDestinationKnown && value === projectId && owner === homeHostId) return;
    generation.current++;
    setFault(undefined);
    if (owner !== 'local' && value) setRemoteProject({ hostId: owner, projectId: value });
    else {
      setRemoteProject(undefined);
      saveProject(value);
    }
  }
  async function rename(id: string, name: string, hostId: string) {
    await renameThread(id, name, hostId);
    rememberName(id, name, hostId);
  }
  async function pin(id: string, pinned: boolean, hostId: string) {
    await setThreadPinned(id, pinned, hostId);
    await refreshSidebar(hostId);
  }
  async function archive(id: string, hostId: string) {
    await archiveThread(id, hostId);
    archiveRows(hostId, [id], 0);
  }
  function archiveRows(hostId: string, ids: string[], failed: number) {
    if (failed) setFault(`${failed} ${failed === 1 ? 'chat was' : 'chats were'} not archived. Reopen the project menu to review the remaining chats.`);
    if (!ids.length) return;
    const archived = new Set(ids);
    const removeThread = (previous?: StartupSidebar) => previous && { ...previous, threads: previous.threads.filter(thread => !archived.has(thread.id)),
      pinnedThreads: previous.pinnedThreads?.filter(thread => !archived.has(thread.id)),
      pinnedIds: previous.pinnedIds.filter(value => !archived.has(value)) };
    if (hostId === 'local') {
      for (const id of ids) unlistedThreads.current.delete(id);
      setData(removeThread);
    } else setSnapshots(previous => {
      const snapshot = previous.get(hostId);
      return new Map(previous).set(hostId, { ...snapshot, data: removeThread(snapshot?.data) });
    });
    const selected = parseWorkspaceThreadRoute(currentRoute());
    if (selected?.hostId === hostId && archived.has(selected.threadId)) navigate('/');
    void refreshSidebar(hostId).catch(console.error);
  }
  function reportFault(error: unknown) { setFault(error instanceof Error ? error.message : String(error)); }
  async function requestArchive(target: ArchiveTarget, trigger: HTMLElement, approvedTurn?: string) {
    if (archiving.current) return;
    archiving.current = true;
    setConfirmation(undefined);
    try {
      const turnId = await activeTurnBeforeArchive(target.id, target.hostId);
      if (turnId && turnId !== approvedTurn) {
        setConfirmation({ target, turnId, trigger });
        return;
      }
      if (turnId) await interruptTurn(target.id, turnId, target.hostId);
      await archive(target.id, target.hostId);
      window.dispatchEvent(new CustomEvent('yard-thread-archived', { detail: target }));
    } finally { archiving.current = false; }
  }
  const threadSidebar = hostId === 'local' ? data : snapshots.get(hostId)?.data;
  const selectedThread = threadSidebar?.threads.find(thread => thread.id === id) ?? threadSidebar?.pinnedThreads?.find(thread => thread.id === id);
  const title = route ? names.get(route) ?? (page?.thread?.name?.trim() || selectedThread?.title ||
    (page?.thread ? threadDisplayTitle(page.thread.name, page.thread.preview) : undefined)) : undefined;
  const threadProject = threadSidebar?.projects.find(project => project.id === (page?.thread?.projectId ?? selectedThread?.projectId));
  const localThreadProjectId = id && hostId === 'local' ? threadProject?.id : undefined;
  useEffect(() => {
    if (data && localThreadProjectId && localThreadProjectId !== localProjectId) saveProject(localThreadProjectId);
  }, [data, localThreadProjectId, localProjectId, saveProject]);
  function displayNames(data: StartupSidebar | undefined, hostId: string) {
    if (!data || !names.size) return data;
    const applyName = (thread: StartupThread) => {
      const name = names.get(workspaceThreadRoute(hostId, thread.id));
      return name ? { ...thread, title: name } : thread;
    };
    return { ...data, threads: data.threads.map(applyName), pinnedThreads: data.pinnedThreads?.map(applyName) };
  }
  const remotes = hosts.map(host => {
    const snapshot = snapshots.get(host.hostId);
    return { ...host, ...snapshot, data: displayNames(snapshot?.data, host.hostId) };
  });
  const homeProjects = [
    ...(data?.projects ?? []).map(project => ({ ...project, hostId: 'local' })),
    ...remotes.flatMap(remote => !remote.pending && !remote.disconnected ? (remote.data?.projects ?? []).map(project => ({
      ...project, hostId: remote.hostId, hostLabel: remote.displayName,
    })) : []),
  ];
  function newChat(target?: { id: string; hostId: string }) {
    navigate('/');
    if (target) chooseProject(target.id, target.hostId);
    else if (id && hostId === 'local') setRemoteProject(undefined);
    else if (id && threadProject && snapshots.get(hostId)?.data) chooseProject(threadProject.id, hostId);
    requestAnimationFrame(() => composer.current?.focus());
  }
  function commands(): WorkspaceCommand[] {
    return [
      { key: 'new', label: 'New chat', group: 'Quick actions', icon: <SquarePen size={14} />, run: () => newChat() },
      { key: 'standalone', label: 'New standalone chat', group: 'Chat', icon: <SquarePen size={14} />,
        run: () => { chooseProject(undefined); navigate('/'); } },
      { key: 'focus', label: 'Focus main chat', group: 'Navigation', run: () => composer.current?.focus() },
      ...(backEnabled ? [{ key: 'back', label: 'Back', group: 'Navigation', icon: <ArrowLeft size={14} />, run: () => window.history.back() }] : []),
      ...(forwardEnabled ? [{ key: 'forward', label: 'Forward', group: 'Navigation', icon: <ArrowRight size={14} />, run: () => window.history.forward() }] : []),
      { key: 'sidebar', label: 'Toggle sidebar', group: 'Panels', icon: <PanelLeft size={14} />, run: toggleSidebar },
      ...(terminalAvailable ? [{ key: 'terminal', label: 'Open terminal', group: 'Panels', icon: <SquareTerminal size={14} />, run: toggleTerminal }] : []),
      { key: 'scheduled', label: 'Go to scheduled tasks', group: 'Navigation', icon: <CalendarClock size={14} />,
        run: () => navigate('/automations') },
      { key: 'plugins', label: 'Go to skills', group: 'Skills', icon: <AtSign size={14} />, run: () => navigate('/skills') },
      { key: 'settings', label: 'Open settings', group: 'Navigation', run: () => navigate('/settings/general-settings') },
    ];
  }
  return <div ref={frame} className="yard-source-frame relative flex flex-col _Layout_etoz9_2" data-app-shell-frame="true"
    data-app-shell-sidebar-open={sidebarOpen} data-app-shell-responsive-sidebar="true">
    <header className="yard-source-titlebar" data-app-shell-titlebar="true" data-source-chat={!toolPage && id ? '' : undefined}>
      <button type="button" title="Back" aria-label="Back" disabled={!backEnabled}
        onClick={() => window.history.back()}><WorkspaceIcon name="back" /></button>
      <button type="button" title="Forward" aria-label="Forward" disabled={!forwardEnabled}
        onClick={() => window.history.forward()}><WorkspaceIcon name="back" className="rotate-180" /></button>
      <button type="button" title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'} aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
        data-app-shell-sidebar-trigger="true" aria-controls="app-shell-sidebar" aria-expanded={sidebarOpen}
        onClick={toggleSidebar}><WorkspaceIcon name={sidebarOpen ? 'sidebar' : 'sidebarClosed'} /></button>
      {!toolPage && id && title && <ThreadTitle key={route} ref={titleControl} name={title} project={threadProject?.label}
        rename={name => rename(id, name, hostId)} />}
    </header>
    <div className="yard-source-body" data-app-shell-workspace-row="true">
      <aside hidden={!mobile && !sidebarOpen} inert={!sidebarOpen} aria-hidden={!sidebarOpen} className="yard-source-sidebar" aria-label="Sidebar">
        <Sidebar data={displayNames(data, 'local')} remotes={remotes} active={pageRoute}
          selectedHomeProject={!id && projectId ? { id: projectId, hostId: homeHostId } : undefined} syncError={sidebarError}
          currentThread={page?.thread ? { id: page.thread.id, hostId, latestTurn: page.turns.at(-1) } : undefined}
          newChat={newChat} rename={rename} updateProject={async (owner, projectId, action) => {
            await updateSidebarProject(owner, projectId, action);
            if (action.operation === 'remove' && owner === 'local') setProject(current =>
              current?.type === 'local' && current.projectId === projectId ? null : current);
            await refreshSidebar(owner);
          }}
          pin={pin} archive={requestArchive} projectArchived={archiveRows} connect={connect} select={navigate} loadOlder={loadOlder} commands={commands}
          refresh={refreshSidebar} deleted={(owner, ids) => {
            archiveRows(owner, ids, 0);
            if (owner === hostId && id && ids.includes(id)) navigate('/');
          }} />
        <SidebarSplitter />
      </aside>
      {toolPage && <div className="yard-source-workspace yard-source-tool-workspace" inert={mobile && sidebarOpen} aria-hidden={mobile && sidebarOpen}><Suspense fallback={<p role="status">Loading…</p>}>
        {(() => {
          const props = { route: pageRoute, navigate, hosts: [{ hostId: 'local', label: 'Local' }, ...hosts.map(host => ({ hostId: host.hostId, label: host.displayName }))],
            projects: [{ hostId: 'local', data }, ...remotes].flatMap(source =>
            (source.data?.projects ?? []).map(project => ({ id: project.id, label: project.label, hostId: source.hostId }))) };
          return pageRoute.startsWith('/feishu') ? <FeishuPage route={pageRoute} navigate={navigate} /> :
            pageRoute.startsWith('/codeup') ? <CodeupPage navigate={navigate} /> :
            pageRoute.startsWith('/settings') ? <SettingsPage {...props} /> : pageRoute.startsWith('/automations') ? <ScheduledPage {...props} /> : <PluginsPage {...props} />;
        })()}
      </Suspense></div>}
      {chatMounted && <div className="yard-source-workspace" ref={workspace} hidden={toolPage} inert={toolPage || (mobile && sidebarOpen)} aria-hidden={toolPage || (mobile && sidebarOpen)}>
      <ScopedComposerContext scope={id ? conversationScope(id, hostId) : homeScope} hostId={id ? hostId : homeHostId} threadId={id}
        insertReference={reference => composer.current?.insertReference(reference)} appendPrompt={text => composer.current?.appendPrompt(text)}>
      <WorkspaceMessageActions value={{ navigate, suggestTask: text => { navigate('/'); setSuggestedPrompt({ text }); } }}>
      <McpAppTabs value={id ? mcpAppTabs : null}>
      {id && title && <HeaderChatActions key={'header:' + route} pinned={threadSidebar?.pinnedIds.includes(id) ?? false}
        pending={!!confirmation} rename={() => titleControl.current?.edit()}
        pin={() => void pin(id, !threadSidebar?.pinnedIds.includes(id), hostId).catch(reportFault)} fork={() => void branch()}
        copy={action => void copyChat(action, id, hostId, title, page?.thread?.cwd).catch(reportFault)} hasDirectory={!!page?.thread?.cwd}
        archive={trigger => void requestArchive({ id, hostId, title }, trigger).catch(reportFault)}
        sidechat={sidechats.supportsHost(hostId) ? () => panels.current?.createSidechat() : undefined} />}
      <button type="button" className="yard-source-terminal-toggle" title="Toggle terminal" aria-label="Toggle terminal"
        aria-pressed={terminalSessions.has(terminalKey)} disabled={!terminalAvailable} onClick={toggleTerminal}>
        <WorkspaceIcon name="dock" />
      </button>
      <main className="yard-source-main" data-app-shell-main-content-layout="default">
        <AsyncQuestionsProvider key={route ?? '/'} stream={stream} history={page?.turns}>
        {(fault || historyFault) && <p role="alert">{fault ?? historyFault}</p>}
        {!id && (data || remoteProject) && !homeDestinationKnown && <p role="status">
          {homeHost && (homeSnapshot?.pending || homeSnapshot?.disconnected)
            ? homeSnapshot.pending ? 'Connecting to ' + homeHost.displayName + '…' : homeHost.displayName + ' is offline.'
            : 'Choose a project for this chat.'}
        </p>}
        {stream ? <WorkspaceOutputLinks value={
          { cwd: page?.thread?.cwd ?? '', hostId, threadId: stream.threadId, open: file => panels.current?.openOutput(file), openPage: url => panels.current?.openPage(url),
            reveal: file => panels.current?.revealOutput(file),
            appendPrompt: text => composer.current?.appendPrompt(text),
            openImages: (images, selectedId) => panels.current?.openImages(images, selectedId, { composer: () => composer.current, stream,
              turns: page?.turns, readHistory: () => imageHistory.current, title }) }}>
          <Transcript key={route} page={page} stream={stream} more={more} branch={branch} openChanges={hostId === 'local' ? openChanges : undefined}
            onFollowup={text => composer.current?.appendPrompt(text, 'followup')}
            subagents={subagents} openSubagent={(childId, name) => panels.current?.openSubagent(childId, name)}
            stop={turnId => composer.current?.stop(turnId) ?? Promise.resolve()}
            runMessageEdit={run => composer.current?.runMessageEdit(run) ?? Promise.reject(new Error('The editor is not ready.'))} />
        </WorkspaceOutputLinks> : <HomePendingMessages scope={homeScope} hostId={homeHostId}><div className="yard-source-welcome">
          <div className="relative size-14" data-testid="home-icon" aria-hidden="true" />
          <div className="heading-xl text-center text-default">{project ? <>
            <span className="inline-block max-w-full">What should we work on in <button type="button" popoverTarget={projectMenu}
              aria-haspopup="dialog" className="yard-source-home-project inline-block max-w-full cursor-interaction align-baseline break-words whitespace-normal underline decoration-text-tertiary decoration-dotted decoration-[1px] underline-offset-4 hover:text-secondary">{project.label}?</button></span>
          </> : 'What should we build?'}</div>
        </div></HomePendingMessages>}
        <div className="yard-source-composer">
          {!returningToPendingSend && <Composer ref={composer} key={route ?? homeScope} scope={id ? conversationScope(id, hostId) : homeScope} label={id ? 'Work with Codex' : 'Do anything'}
            openGoal={(threadId, hostId) => panels.current?.openGoal(threadId, hostId)}
            stream={stream} historyTurns={page?.turns} projectId={id ? undefined : projectId} draftHostId={homeHostId}
            destinationKnown={!!id || homeDestinationKnown}
            openChanges={id && hostId === 'local' ? openChanges : undefined}
            openQueuedSidechat={id && sidechats.supportsHost(hostId) ? async item => {
              await panels.current?.openQueuedSidechat(item);
            } : undefined}
            projects={id ? undefined : { menuId: projectMenu, options: homeProjects,
              selected: project && { ...project, hostId: homeHostId, hostLabel: homeHost?.displayName }, select: chooseProject }}
            onSend={stream ? page ? async (text, _permission, attachments, clientUserMessageId, options) => {
              const sendingGeneration = generation.current;
              const stillSelected = () => generation.current === sendingGeneration;
              const { turn } = await sendExistingThread(stream.threadId, text, stillSelected, attachments, stream.hostId, clientUserMessageId, options);
              if (stillSelected()) stream.acknowledge(turn);
            } : undefined : homeDestinationKnown ? async (text, permissionChoice, attachments, clientUserMessageId, options) => {
              const sendingGeneration = generation.current;
              const stillComposing = () => generation.current === sendingGeneration && currentRoute() === '/';
              setNewChatSend(sendingGeneration);
              let prepared: TurnStream | undefined;
              try {
                const { thread, turn } = await sendNewThread(projectId, homeHostId, text, id => {
                  if (!stillComposing()) return;
                  prepared = new TurnStream(id, homeHostId);
                  prepared.connect();
                }, permissionChoice, attachments, clientUserMessageId, options);
                prepared?.acknowledge(turn);
                const threadScope = conversationScope(thread.id, homeHostId);
                if (stillComposing()) pendingMessages.move(homeScope, threadScope, clientUserMessageId, turn.id);
                const item: StartupThread = { id: thread.id, projectId: thread.projectId ?? projectId ?? null,
                  active: true, recencyAt: thread.recencyAt ?? thread.updatedAt ?? thread.createdAt,
                  title: threadDisplayTitle(thread.name, thread.preview || text,
                    attachments[0]?.pastedText?.preview || attachments[0]?.name).slice(0, 240) };
                if (homeHostId === 'local') {
                  unlistedThreads.current.set(thread.id, item);
                  setData(data => recentThread(data, item));
                } else void refreshSidebar(homeHostId).catch(console.error);
                return async () => {
                  try {
                    if (!prepared || !stillComposing()) return;
                    await moveComposerDraft(homeScope, threadScope);
                    if (!stillComposing()) return;
                    navigate(workspaceThreadRoute(homeHostId, thread.id), { stream: prepared, seed: { thread, turns: [], nextCursor: null } });
                    prepared = undefined;
                  } finally {
                    prepared?.disconnect();
                    setNewChatSend(undefined);
                  }
                };
              } catch (error) {
                prepared?.disconnect();
                setNewChatSend(undefined);
                if (!stillComposing()) setFault(error instanceof WorkspaceRequestError && error.uncertain
                  ? 'Yard did not confirm the new chat. Check the sidebar before sending again.'
                  : 'Could not send the first message. Your draft is in New chat. ' + (error instanceof Error ? error.message : String(error)));
                throw error;
              }
            } : undefined} />}
        </div>
        </AsyncQuestionsProvider>
        {[...terminalSessions].map(([key, session]) => <TerminalPanel key={session.sessionId} session={session} visible={key === terminalKey}
          close={() => setTerminalSessions(previous => { const next = new Map(previous); next.delete(key); return next; })} />)}
      </main>
      <HomeTerminal scope={id ? undefined : terminalKey} projectId={projectId} hostId={homeHostId} ready={homeDestinationKnown} />
      {id && <ConversationPanels key={route} ref={panels} parentId={id} hostId={hostId} title={title} workspace={workspace} cwd={page?.thread?.cwd} turns={page?.turns} stream={stream}
        subagents={subagents}
        attachSource={() => composer.current?.openAttachmentPicker()}
        appendPrompt={text => composer.current?.appendPrompt(text)}
        insertReference={reference => composer.current?.insertReference(reference)}
        insertPlugin={plugin => composer.current?.insertPlugin(plugin)}
        openBottomTerminal={() => { if (!terminalSessions.has(terminalKey)) toggleTerminal(); }}
        createOutput={type => composer.current?.appendOutput(type)} />}
      </McpAppTabs>
      </WorkspaceMessageActions>
      </ScopedComposerContext>
      </div>}
    </div>
    <button type="button" className="yard-source-sidebar-dismiss" aria-label="Close sidebar" tabIndex={-1}
      aria-hidden={!mobile || !sidebarOpen} onClick={() => setSidebarOpen(false)} />
    {confirmation && <ArchiveConfirmation title={confirmation.target.title}
      cancel={() => { setConfirmation(undefined); confirmation.trigger.focus({ preventScroll: true }); }}
      accept={() => void requestArchive(confirmation.target, confirmation.trigger, confirmation.turnId).catch(reportFault)} />}
  </div>;
}

const html = document.documentElement;
const stored = browserAtoms();
const width = stored['sidebar-width'];
if (typeof width === 'number' && Number.isFinite(width)) html.style.setProperty('--yard-source-sidebar-width', Math.max(240, Math.min(520, width)) + 'px');
Object.assign(html.dataset, { codexWindowType: 'electron', windowType: 'electron', codexOs: 'linux', codexWindowChrome: 'application-menu' });
startWorkspacePreferences();
createRoot(document.getElementById('root')!).render(<FileContextMenuProvider>
  <FeishuConnectionProvider><CodeupConnectionProvider><App /></CodeupConnectionProvider></FeishuConnectionProvider>
</FileContextMenuProvider>);
