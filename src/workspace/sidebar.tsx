import { AtSign, CalendarClock, CalendarDays, ChevronDown, GitPullRequest, Monitor } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { workspaceThreadRoute } from '../native/history-startup.ts';
import { compareStartupThreads, sidebarActivity, visibleSidebarThreads, type StartupHost, type StartupProject, type StartupSidebar, type StartupThread } from '../native/startup-sidebar.ts';
import { activeTurnBeforeArchive, archiveProjectTargets, archiveThread, browserAtoms, forkConversation, onSidebarChanged, projectSections, request, updateSidebarProject, writeAtom } from './host.ts';
import { DeleteChatConfirmation, SidebarThreadMenu, type ThreadAction } from './sidebar-thread-menu.tsx';
import { isBlockingRequest, isInputRequest, useTurnRequests } from './turn-requests.tsx';
import { SidebarProfile } from './sidebar-profile.tsx';
import { boundFeishu, feishuRoute, useFeishu } from './feishu-connection.tsx';
import { codeupRoute, useCodeup } from './codeup-connection.tsx';
import { SidebarProduct } from './sidebar-product.tsx';
import { SidebarProjectRow } from './sidebar-project.tsx';
import { WorkspaceSearch, type WorkspaceCommand } from './workspace-search.tsx';
import { WorkspaceIcon } from './workspace-icon.tsx';
import { SidebarThreadRow } from './sidebar-thread-row.tsx';
import { AddProjectButton, SidebarOptions, SidebarSectionDialog, SidebarSectionHeading } from './sidebar-controls.tsx';
import { chatItemKey, chatOrderKey, projectExpandedKey, reorderSidebarItems, sidebarPreferences, sortSidebarThreads } from './sidebar-preferences.ts';
import { markSidebarThread, moveSidebarThreadProject, permanentlyDeleteSidebarThread, reorderSidebarPins, reorderSidebarProjectChats, reorderSidebarProjects } from './sidebar-host.ts';
import { copyChat } from './thread-copy.ts';
import { record } from '../native/protocol.ts';
import { sectionAtom, type ProjectSection } from '../native/browser-sidebar-sections.ts';
import { useSidebarSectionThreads } from './sidebar-section-threads.ts';
import './sidebar.css';

const projectPreviewRows = 5;
const recentPageRows = 20;
const AddProject = lazy(() => import('./project-settings.tsx').then(module => ({ default: module.AddSidebarProject })));
export type RemoteSidebar = { data?: StartupSidebar; pending?: boolean; disconnected?: boolean; error?: string };
export type ArchiveTarget = { id: string; hostId: string; title: string };
type ThreadTarget = ArchiveTarget & Omit<StartupThread, 'id' | 'title'> & { pinned: boolean; key: string; placement: string };
type HostedThread = StartupThread & { hostId: string };
type HostedProject = StartupProject & { hostId: string };
const sidebarIdentity = ({ hostId, id }: { hostId: string; id: string }) => workspaceThreadRoute(hostId, id);
const chatOrderIdentity = ({ hostId, id }: { hostId: string; id: string }) => chatItemKey(id, hostId);

function SidebarActivity({ text }: { text: string }) {
  return text ? <span className="yard-source-sidebar-activity" title={'Loaded chats: ' + text} aria-hidden="true">{text}</span> : null;
}

function GroupHeading({ label, id, open, toggle, activity, children }: {
  label: string; id: string; open: boolean; toggle(): void; activity: string; children?: ReactNode;
}) {
  return <h2 className="yard-sidebar-section-heading">
    <button type="button" className="yard-source-projects-toggle" aria-label={label}
      aria-expanded={open} aria-controls={id} aria-description={activity ? 'Loaded chats: ' + activity : undefined}
      onClick={toggle}>
      <span>{label}</span><ChevronDown size={13} aria-hidden="true" /><SidebarActivity text={activity} />
    </button>
    {children}
  </h2>;
}

export function Sidebar({ data, remotes, active, currentThread, selectedHomeProject, syncError, select, newChat, updateProject, connect, rename, pin, archive, projectArchived, loadOlder, commands, refresh, deleted }: {
  data: StartupSidebar | undefined;
  remotes: Array<StartupHost & RemoteSidebar>;
  active?: string;
  currentThread?: { id: string; hostId: string; latestTurn?: { status?: string; error?: { message?: string } | null } };
  selectedHomeProject?: { id: string; hostId: string };
  syncError?: string;
  select(route: string): void;
  newChat(project?: { id: string; hostId: string }): void;
  updateProject(hostId: string, projectId: string, action: Parameters<typeof updateSidebarProject>[2]): Promise<void>;
  connect(hostId: string): void;
  rename(id: string, name: string, hostId: string): Promise<void>;
  pin(id: string, pinned: boolean, hostId: string): Promise<void>;
  archive(target: ArchiveTarget, trigger: HTMLElement): Promise<void>;
  projectArchived(hostId: string, ids: string[], failed: number): void;
  loadOlder(hostId: string, cursor: string): Promise<void>;
  commands(): WorkspaceCommand[];
  refresh(hostId: string): Promise<void>;
  deleted(hostId: string, ids: string[]): void;
}) {
  const [atoms, setAtoms] = useState(browserAtoms);
  const preferences = sidebarPreferences(atoms);
  const [customSections, setCustomSections] = useState(projectSections.snapshot);
  const [projectLimits, setProjectLimits] = useState<Map<string, number>>(() => new Map());
  const [recentLimits, setRecentLimits] = useState(() => new Map<string, number>());
  const [pageErrors, setPageErrors] = useState(() => new Map<string, string>());
  const loadingPages = useRef(new Set<string>());
  const [searchOpen, setSearchOpen] = useState(false);
  const [menu, setMenu] = useState<ThreadTarget & { x: number; y: number; trigger: HTMLElement }>();
  const [editing, setEditing] = useState<string>();
  const [pending, setPending] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [addingProject, setAddingProject] = useState<string>();
  const [deleting, setDeleting] = useState<ThreadTarget & { trigger: HTMLElement; error?: string }>();
  const [sectionDialog, setSectionDialog] = useState<{ mode: 'create' | 'rename' | 'remove' | 'archive'; section?: ProjectSection; thread?: ThreadTarget; error?: string }>();
  const [runtimeErrors, setRuntimeErrors] = useState(() => new Map<string, string | undefined>());
  const [undo, setUndo] = useState<ArchiveTarget & { pinned?: boolean; pending?: boolean }>();
  const turnRequests = useTurnRequests();
  const loadedSources = [{ hostId: 'local', displayName: 'Local', data }, ...remotes].filter((source): source is typeof source & { data: StartupSidebar } => !!source.data);
  const sectionThreads = useSidebarSectionThreads(customSections, loadedSources, {
    list: (hostId, params) => request('thread/list', params, { hostId }), subscribe: onSidebarChanged,
  });
  function decorateThread(thread: StartupThread, hostId: string): StartupThread {
    const route = workspaceThreadRoute(hostId, thread.id);
    const historyError = currentThread?.id === thread.id && currentThread.hostId === hostId && currentThread.latestTurn?.status === 'failed'
      ? currentThread.latestTurn.error?.message : undefined;
    const error = runtimeErrors.has(route) ? runtimeErrors.get(route) : historyError && !thread.active && !thread.attention ? historyError : thread.error;
    const blocking = turnRequests.find(request => request.threadId === thread.id && request.hostId === hostId && isBlockingRequest(request));
    return { ...thread, error, ...(blocking ? { active: undefined, attention: isInputRequest(blocking) ? 'input' as const : 'approval' as const } : {}) };
  }
  const sources = loadedSources.map(source => ({ ...source, data: { ...source.data,
    threads: [...source.data.threads, ...[...sectionThreads.threads.entries()].filter(([key, thread]) =>
      key === source.hostId + ':' + thread.id && !source.data.threads.some(row => row.id === thread.id) &&
      customSections.some(section => section.threads?.some(member => member.id === thread.id && member.hostId === source.hostId))).map(([, thread]) => thread)]
      .map(thread => decorateThread(thread, source.hostId)) } }));
  const byProject = preferences.organize === 'project', byConnection = preferences.organize === 'connection';
  const allProjects = sources.flatMap(source => source.data.projects.map(project => ({ ...project, hostId: source.hostId })))
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  const allThreads = sortSidebarThreads(sources.flatMap(source => source.data.threads.map(thread => ({ ...thread, hostId: source.hostId }))),
    preferences.sort, preferences.chatOrder);
  const threadsByKey = new Map(allThreads.map(thread => [sidebarIdentity(thread), thread]));
  for (const source of sources) for (const thread of source.data.pinnedThreads ?? []) {
    const key = workspaceThreadRoute(source.hostId, thread.id);
    if (!threadsByKey.has(key) && source.data.pinnedIds.includes(thread.id)) {
      threadsByKey.set(key, { ...decorateThread(thread, source.hostId), hostId: source.hostId });
    }
  }
  const pinned = sources.flatMap(source => source.data.pinnedIds.flatMap(id => threadsByKey.get(workspaceThreadRoute(source.hostId, id)) ?? []));
  const pinnedKeys = new Set(pinned.map(sidebarIdentity));
  const sectionByThread = new Map(customSections.flatMap(section => (section.threads ?? []).map(thread => [sidebarIdentity(thread), section.id] as const)));
  const sectionByProject = new Map(customSections.flatMap(section => section.projectIds.map(id => [id, section.id] as const)));
  const unpinned = allThreads.filter(thread => !pinnedKeys.has(sidebarIdentity(thread)));
  const unfiled = unpinned.filter(thread => !sectionByThread.has(sidebarIdentity(thread)));
  const recents = unfiled.filter(thread => !thread.projectId ||
    !sectionByProject.has(thread.projectId) && (!byProject || preferences.keepProjectsInRecents));
  const pendingIds = new Set(turnRequests.map(request => workspaceThreadRoute(request.hostId, request.threadId)));
  const showError = (error: unknown) => setActionError(error instanceof Error ? error.message : String(error));
  function changePreference(key: string, value: unknown) {
    setAtoms(previous => ({ ...previous, [key]: value }));
    void writeAtom(key, value).catch(showError);
    if (key === 'thread-sort-key') void writeAtom('unified-sidebar-sort-mode-v1', value).catch(showError);
  }
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== location.origin) return;
      const message = record(event.data), params = record(message.params);
      const turn = record(params.turn), threadId = params.threadId;
      if (message.type === 'mcp-notification' && typeof message.hostId === 'string' && typeof threadId === 'string') {
        const key = workspaceThreadRoute(message.hostId, threadId);
        if (message.method === 'turn/started' || message.method === 'turn/completed' || message.method === 'thread/status/changed') {
          const status = record(params.status);
          const error = record(turn.error).message;
          if (message.method !== 'thread/status/changed' || status.type === 'systemError' || status.type === 'active') {
            setRuntimeErrors(previous => new Map(previous).set(key, typeof error === 'string' ? error
              : status.type === 'systemError' ? 'This chat encountered a system error.' : undefined));
          }
        }
      }
      if (event.data?.type !== 'persisted-atom-updated') return;
      setAtoms(previous => ({ ...previous, [event.data.key]: event.data.value }));
      if (event.data.key === sectionAtom) setCustomSections(projectSections.snapshot());
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  useEffect(() => {
    let live = true;
    const load = () => void projectSections.load().then(next => { if (live) setCustomSections(next); }, error => { if (live) showError(error); });
    load();
    const stop = onSidebarChanged(change => { if (!change.reconcile && !change.disconnected) load(); });
    return () => { live = false; stop(); };
  }, []);
  useEffect(() => {
    const archived = (event: Event) => { const target = (event as CustomEvent<ArchiveTarget>).detail; if (target?.id && target.hostId) setUndo(target); };
    window.addEventListener('yard-thread-archived', archived);
    return () => window.removeEventListener('yard-thread-archived', archived);
  }, []);
  async function undoArchive() {
    if (!undo || undo.pending) return;
    setUndo({ ...undo, pending: true });
    try {
      await request('thread/unarchive', { threadId: undo.id }, { hostId: undo.hostId });
      if (undo.pinned) await pin(undo.id, true, undo.hostId);
      await refresh(undo.hostId);
      setUndo(undefined);
    } catch (error) { showError(error); setUndo(previous => previous && { ...previous, pending: false }); }
  }
  useEffect(() => {
    if (!undo || undo.pending) return;
    const timer = setTimeout(() => setUndo(undefined), 10000);
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.shiftKey || event.altKey ||
          !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z' || document.querySelector('dialog:modal') ||
          event.target instanceof HTMLElement && (event.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName))) return;
      event.preventDefault(); void undoArchive();
    };
    window.addEventListener('keydown', shortcut);
    return () => { clearTimeout(timer); window.removeEventListener('keydown', shortcut); };
  }, [undo, refresh]);
  const closeMenu = useCallback(() => setMenu(undefined), []);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat || (!event.ctrlKey && !event.metaKey) ||
          event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return;
      if (document.querySelector('dialog:modal')) return;
      event.preventDefault();
      setSearchOpen(true);
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);
  async function act(action: ThreadAction, target: ThreadTarget, trigger: HTMLElement) {
    if (pending) return;
    const { id, hostId, key, pinned } = target;
    setMenu(undefined); setActionError(undefined);
    if (action === 'rename') { setEditing(key); return; }
    if (action === 'delete') { setDeleting({ ...target, trigger }); return; }
    if (action === 'new-section') { setSectionDialog({ mode: 'create', thread: target }); return; }
    trigger.focus({ preventScroll: true });
    setPending(key);
    try {
      if (action === 'pin') await pin(id, !pinned, hostId);
      else if (action === 'archive') await archive(target, trigger);
      else if (action === 'read' || action === 'unread') { await markSidebarThread(id, hostId, action === 'unread'); await refresh(hostId); }
      else if (action === 'move-up' || action === 'move-down') await moveThreadByKey(target, action === 'move-up' ? -1 : 1);
      else if (action === 'fork') { const thread = await forkConversation(id, undefined, hostId); await refresh(hostId); select(workspaceThreadRoute(hostId, thread.id)); }
      else await copyChat(action === 'copy-link' ? 'link' : action === 'copy-directory' ? 'directory' : 'markdown', id, hostId, target.title, target.cwd);
    } catch (error) { showError(error); }
    finally { setPending(undefined); }
  }
  async function moveThread(target: ThreadTarget, kind: 'project' | 'section', id: string | null) {
    setMenu(undefined); setActionError(undefined); setPending(target.key);
    try {
      if (kind === 'project') await moveSidebarThreadProject(target.id, target.hostId, id);
      else setCustomSections(await projectSections.moveThread(target.id, target.hostId, id ? { id } : null));
      await refresh(target.hostId);
    } catch (error) { showError(error); }
    finally { setPending(undefined); }
  }
  async function deleteChat() {
    if (!deleting || pending) return;
    setPending(deleting.key);
    try {
      await permanentlyDeleteSidebarThread(deleting.id, deleting.hostId);
      deleted(deleting.hostId, [deleting.id]);
      setDeleting(undefined);
      await refresh(deleting.hostId);
    } catch (error) { setDeleting(previous => previous && { ...previous, error: error instanceof Error ? error.message : String(error) }); }
    finally { setPending(undefined); }
  }
  async function sectionMembers(section: ProjectSection) {
    const members = new Map((section.threads ?? []).map(thread => [thread.hostId + ':' + thread.id, thread]));
    for (const source of sources) for (const id of section.projectIds.filter(id => source.data.projects.some(project => project.id === id))) {
      for (const threadId of await archiveProjectTargets(source.hostId, id)) members.set(source.hostId + ':' + threadId, { id: threadId, hostId: source.hostId });
    }
    return [...members.values()];
  }
  async function markSectionRead(section: ProjectSection) {
    if (pending) return;
    setPending('section:' + section.id); setActionError(undefined);
    try {
      const members = await sectionMembers(section);
      const failed: string[] = [];
      for (const member of members) {
        try { await markSidebarThread(member.id, member.hostId, false); } catch { failed.push(member.id); }
      }
      await Promise.all([...new Set(members.map(member => member.hostId))].map(refresh));
      if (failed.length) throw new Error(`${failed.length} chats could not be marked as read. Refresh and try again.`);
    } catch (error) { showError(error); }
    finally { setPending(undefined); }
  }
  async function saveSection(name: string) {
    if (!sectionDialog || pending) return;
    setPending('section-dialog');
    try {
      const { mode, section, thread } = sectionDialog;
      if (mode === 'create') setCustomSections(await (thread ? projectSections.moveThread(thread.id, thread.hostId, { name }) : projectSections.create(name)));
      else if (mode === 'rename') setCustomSections(await projectSections.rename(section!.id, name));
      else if (mode === 'remove') setCustomSections(await projectSections.remove(section!.id));
      else {
        const members = await sectionMembers(section!);
        // Check the complete target before changing any chat. A confirmation of
        // a section operation does not authorize stopping running conversations.
        for (const member of members) if (await activeTurnBeforeArchive(member.id, member.hostId)) throw new Error('Stop running chats before archiving this section.');
        const archived = new Map<string, string[]>();
        let failed = 0;
        for (const member of members) {
          try { await archiveThread(member.id, member.hostId); archived.set(member.hostId, [...archived.get(member.hostId) ?? [], member.id]); }
          catch { failed++; }
        }
        for (const [hostId, ids] of archived) projectArchived(hostId, ids, 0);
        if (failed) throw new Error(`${failed} chats could not be archived. Review the remaining chats and try again.`);
      }
      await Promise.all(sources.map(source => refresh(source.hostId)));
      setSectionDialog(undefined);
    } catch (error) { setSectionDialog(previous => previous && { ...previous, error: error instanceof Error ? error.message : String(error) }); }
    finally { setPending(undefined); }
  }
  async function showMore(scope: string, limit: number, hostId?: string, cursor?: string | null) {
    const grow = () => setRecentLimits(previous => (previous.get(scope) ?? recentPageRows) === limit
      ? new Map(previous).set(scope, limit + recentPageRows) : previous);
    if (hostId == null || cursor == null) { grow(); return; }
    if (loadingPages.current.has(hostId)) return;
    loadingPages.current.add(hostId);
    try {
      await loadOlder(hostId, cursor);
      setPageErrors(previous => {
        if (!previous.has(hostId)) return previous;
        const next = new Map(previous);
        next.delete(hostId);
        return next;
      });
      grow();
    } catch (error) {
      setPageErrors(previous => new Map(previous).set(hostId, error instanceof Error ? error.message : String(error)));
    } finally { loadingPages.current.delete(hostId); }
  }
  function revealNearEnd(scroll: HTMLElement) {
    const { top, bottom } = scroll.getBoundingClientRect();
    for (const sentinel of scroll.querySelectorAll<HTMLButtonElement>('[data-source-recent-more]')) {
      const { top: next } = sentinel.getBoundingClientRect();
      if (next >= top && next <= bottom + 64 && !sentinel.dataset.retry) sentinel.click();
    }
  }
  function toggleGroup(key: string) {
    changePreference('sidebar-collapsed-sections-v1', { ...preferences.collapsed, [key]: preferences.collapsed[key] !== true });
  }
  type RowSection = 'pinned' | 'project' | 'recent' | `custom:${string}`;
  function row(thread: StartupThread, hostId: string, section: RowSection, selectedSection: string) {
    const route = workspaceThreadRoute(hostId, thread.id);
    const selected = route === active && section === selectedSection;
    const key = section + ':' + route;
    const source = sources.find(source => source.hostId === hostId);
    const target = { ...thread, hostId, placement: section, pinned: source?.data.pinnedIds.includes(thread.id) ?? false, key };
    const requests = turnRequests.filter(request => request.hostId === hostId && request.threadId === thread.id);
    const needsApproval = thread.attention === 'approval' || requests.some(request => !isInputRequest(request));
    const needsInput = !needsApproval && (thread.attention === 'input' || requests.some(isInputRequest));
    const isRunning = !!thread.active && !needsApproval && !requests.some(isBlockingRequest) && thread.attention !== 'input';
    return <SidebarThreadRow key={hostId + ':' + thread.id} thread={thread} hostId={hostId} hostLabel={source?.displayName ?? hostId}
      projectLabel={source?.data.projects.find(project => project.id === thread.projectId)?.label}
      selected={selected} inProject={section === 'project'} pinned={target.pinned} editing={editing === key} pending={!!pending}
      menuOpen={menu?.key === key} needsApproval={needsApproval} needsInput={needsInput} running={isRunning}
      select={() => { closeMenu(); select(route); }} rename={name => rename(thread.id, name, hostId)} finishEdit={() => setEditing(undefined)}
      menu={(trigger, x, y) => setMenu({ ...target, x, y, trigger })} pin={trigger => void act('pin', target, trigger)} archive={trigger => void act('archive', target, trigger)}
      drag={event => event.dataTransfer.setData('application/x-yard-sidebar', JSON.stringify({ type: 'thread', id: thread.id, hostId, section, projectId: thread.projectId }))}
      drop={event => void dropThread(event, target, section)} />;
  }
  async function moveThreadByKey(target: ThreadTarget, direction: -1 | 1) {
    const source = sources.find(source => source.hostId === target.hostId);
    if (!source) return;
    const sectionId = target.placement.startsWith('custom:') ? target.placement.slice(7) : undefined;
    const project = target.placement === 'project' && source.data.projects.find(project => project.id === target.projectId);
    if (!sectionId && target.placement !== 'pinned' && !project) {
      const visible = (byConnection ? recents.filter(thread => thread.hostId === target.hostId) : recents).map(chatOrderIdentity);
      const item = chatOrderIdentity(target), index = visible.indexOf(item);
      if (index < 0 || index + direction < 0 || index + direction >= visible.length) return;
      changePreference(chatOrderKey, reorderSidebarItems(preferences.chatOrder, visible, item, visible[index + (direction === -1 ? -1 : 2)]));
      changePreference('thread-sort-key', 'manual');
      return;
    }
    const ids = sectionId ? (customSections.find(section => section.id === sectionId)?.threads ?? []).filter(thread => thread.hostId === target.hostId).map(thread => thread.id)
      : target.placement === 'pinned' ? source.data.pinnedIds : sortSidebarThreads(project ? source.data.threads.filter(thread => thread.projectId === project.id)
        : source.data.threads, preferences.sort, project ? project.threadOrder : preferences.chatOrder).map(thread => thread.id);
    const index = ids.indexOf(target.id);
    if (index < 0 || index === 0 && direction === -1 || index === ids.length - 1 && direction === 1) return;
    const before = direction === -1 ? ids[index - 1] : ids[index + 2];
    if (sectionId) setCustomSections(await projectSections.moveThread(target.id, target.hostId, { id: sectionId }, before));
    else if (target.placement === 'pinned') await reorderSidebarPins(target.hostId, reorderSidebarItems(ids, ids, target.id, before));
    else if (project) {
      await reorderSidebarProjectChats(project.id, reorderSidebarItems(project.threadOrder ?? [], ids, target.id, before));
      changePreference('thread-sort-key', 'manual');
    }
    await refresh(target.hostId);
  }
  async function reorderSection(id: string, direction: -1 | 1) {
    if (pending) return;
    const ids = customSections.map(section => section.id), index = ids.indexOf(id);
    if (index < 0 || index + direction < 0 || index + direction >= ids.length) return;
    const before = direction === -1 ? ids[index - 1] : ids[index + 2];
    setPending('section:' + id);
    try { setCustomSections(await projectSections.reorder(reorderSidebarItems(ids, ids, id, before))); }
    catch (error) { showError(error); }
    finally { setPending(undefined); }
  }
  async function reorderProject(id: string, direction: -1 | 1) {
    if (pending) return;
    const ids = allProjects.map(project => project.id), index = ids.indexOf(id);
    if (index < 0 || index + direction < 0 || index + direction >= ids.length) return;
    const before = direction === -1 ? ids[index - 1] : ids[index + 2];
    setPending('project:' + id);
    try {
      await reorderSidebarProjects(reorderSidebarItems(ids, ids, id, before));
      await Promise.all(sources.map(source => refresh(source.hostId)));
    } catch (error) { showError(error); }
    finally { setPending(undefined); }
  }
  async function dropThread(event: DragEvent, target: ThreadTarget, section: RowSection) {
    if (!event.dataTransfer.types.includes('application/x-yard-sidebar')) return;
    event.preventDefault(); event.stopPropagation();
    let value: { type?: string; id?: string; hostId?: string; projectId?: string; section?: string };
    try { value = JSON.parse(event.dataTransfer.getData('application/x-yard-sidebar')); } catch { return; }
    if (value.type !== 'thread' || !value.id || !value.hostId || pending ||
        value.id === target.id && value.hostId === target.hostId ||
        value.hostId !== target.hostId && (section !== 'recent' || byConnection)) return;
    if (section === 'recent') {
      const visible = (byConnection ? recents.filter(thread => thread.hostId === target.hostId) : recents).map(chatOrderIdentity);
      const item = chatItemKey(value.id, value.hostId);
      if (visible.includes(item)) {
        changePreference(chatOrderKey, reorderSidebarItems(preferences.chatOrder, visible, item, chatOrderIdentity(target)));
        changePreference('thread-sort-key', 'manual');
      }
      return;
    }
    setPending(target.key); setActionError(undefined);
    try {
      const snapshot = sources.find(source => source.hostId === target.hostId)?.data;
      if (!snapshot) return;
      if (section.startsWith('custom:')) setCustomSections(await projectSections.moveThread(value.id, target.hostId, { id: section.slice(7) }, target.id));
      else if (section === 'pinned') {
        await pin(value.id, true, target.hostId);
        const ids = reorderSidebarItems(snapshot.pinnedIds, snapshot.pinnedIds, value.id, target.id);
        await reorderSidebarPins(target.hostId, ids);
      } else if (section === 'project' && target.projectId) {
        if (value.projectId !== target.projectId) await moveSidebarThreadProject(value.id, target.hostId, target.projectId);
        const project = snapshot.projects.find(project => project.id === target.projectId)!;
        const visible = sortSidebarThreads(snapshot.threads.filter(thread => thread.projectId === target.projectId), preferences.sort, project.threadOrder).map(thread => thread.id);
        await reorderSidebarProjectChats(target.projectId, reorderSidebarItems(project.threadOrder ?? [], visible, value.id, target.id));
        changePreference('thread-sort-key', 'manual');
      }
      await refresh(target.hostId);
    } catch (error) { showError(error); }
    finally { setPending(undefined); }
  }
  function dragValue(event: DragEvent) {
    if (!event.dataTransfer.types.includes('application/x-yard-sidebar')) return;
    event.preventDefault(); event.stopPropagation();
    try { return JSON.parse(event.dataTransfer.getData('application/x-yard-sidebar')) as { type: string; id: string; hostId?: string }; }
    catch { return; }
  }
  async function dropOnSection(event: DragEvent, sectionId: string) {
    const item = dragValue(event);
    if (!item || pending) return;
    setPending('section:' + sectionId); setActionError(undefined);
    try {
      if (item.type === 'thread' && item.hostId) {
        setCustomSections(await projectSections.moveThread(item.id, item.hostId, { id: sectionId }));
        await refresh(item.hostId);
      } else if (item.type === 'project') setCustomSections(await projectSections.move(item.id, { id: sectionId }));
      else if (item.type === 'section' && item.id !== sectionId) {
        const ids = customSections.map(section => section.id);
        setCustomSections(await projectSections.reorder(reorderSidebarItems(ids, ids, item.id, sectionId)));
      }
    } catch (error) { showError(error); }
    finally { setPending(undefined); }
  }
  async function dropOnProject(event: DragEvent, projectId: string, hostId: string) {
    const item = dragValue(event);
    if (!item || pending) return;
    setPending('project:' + projectId); setActionError(undefined);
    try {
      if (item.type === 'thread' && item.hostId === hostId) {
        await moveSidebarThreadProject(item.id, hostId, projectId); await refresh(hostId);
      } else if (item.type === 'project' && item.id !== projectId) {
        const ids = allProjects.map(project => project.id);
        await reorderSidebarProjects(reorderSidebarItems(ids, ids, item.id, projectId));
        await Promise.all(sources.map(source => refresh(source.hostId)));
      }
    } catch (error) { showError(error); }
    finally { setPending(undefined); }
  }
  const activity = (threads: readonly HostedThread[]) => sidebarActivity(threads, pendingIds, sidebarIdentity);
  function preview(threads: readonly HostedThread[], limit: number) {
    return visibleSidebarThreads(threads, limit, active, pendingIds, sidebarIdentity);
  }
  function connectionControl(remote: Pick<StartupHost, 'hostId' | 'displayName'> & RemoteSidebar, compact = false) {
    if (remote.data && !remote.error) return null;
    const verb = remote.pending ? 'Connecting' : remote.error ? 'Retry' : 'Connect';
    return <>
      <button type="button" className="yard-source-action yard-sidebar-connect sidebar-item hover:bg-primary-ghost-hover"
        disabled={remote.pending} onClick={() => connect(remote.hostId)}>
        {compact && <Monitor size={16} aria-hidden="true" />}
        <span>{compact ? verb + (remote.error ? ' ' : ' to ') + remote.displayName
          : remote.pending ? 'Connecting…' : remote.error ? 'Try again' : 'Connect'}</span>
      </button>
      {remote.error && <p className="yard-source-sidebar-error" role="alert">{remote.error}</p>}
    </>;
  }
  function navigationSections() {
    if (!sources.length && !remotes.length) return null;
    const projectThreads = new Map<string, HostedThread[]>();
    for (const thread of unfiled) if (thread.projectId) {
      const key = workspaceThreadRoute(thread.hostId, thread.projectId);
      const rows = projectThreads.get(key);
      if (rows) rows.push(thread);
      else projectThreads.set(key, [thread]);
    }
    const projectRows = (project: HostedProject) => projectThreads.get(sidebarIdentity(project)) ?? [];
    const projectView = (project: HostedProject) => {
      const rows = projectRows(project);
      const order = (preferences.sort === 'manual' || atoms['thread-sort-key'] == null && atoms['unified-sidebar-sort-mode-v1'] == null)
        ? project.threadOrder : undefined;
      const sorted = order?.length ? sortSidebarThreads(rows, 'manual', order) : rows;
      return preview(sorted, projectLimits.get(sidebarIdentity(project)) ?? projectPreviewRows);
    };
    const listedProjects = [...allProjects, ...remotes.flatMap(remote => remote.data ? [] :
      remote.projects.map(project => ({ ...project, hostId: remote.hostId })))];
    const selected = active ? threadsByKey.get(active) : undefined;
    const selectedProject = byProject && selected?.projectId ? allProjects.find(project =>
      project.id === selected.projectId && project.hostId === selected.hostId) : undefined;
    const selectedProjectSection = selectedProject ? sectionByProject.get(selectedProject.id) : undefined;
    const selectedSection = !selected ? 'recent' : pinnedKeys.has(sidebarIdentity(selected)) ? 'pinned'
      : sectionByThread.has(sidebarIdentity(selected)) ? 'custom:' + sectionByThread.get(sidebarIdentity(selected))
      : !byProject && selected.projectId && sectionByProject.has(selected.projectId) ? 'custom:' + sectionByProject.get(selected.projectId)
      : selectedProject && atoms[projectExpandedKey(selectedProject.id)] !== false &&
        (selectedProjectSection ? !customSections.find(section => section.id === selectedProjectSection)?.collapsed : preferences.projectsExpanded)
        ? 'project' : 'recent';
    const rows = (threads: readonly HostedThread[], section: RowSection) =>
      threads.map(thread => row(thread, thread.hostId, section, selectedSection));
    function projectNode(project: HostedProject) {
      const key = sidebarIdentity(project), hostId = project.hostId;
      const open = atoms[projectExpandedKey(project.id)] !== false;
      const view = projectView(project);
      const remote = remotes.find(remote => remote.hostId === hostId);
      const state = remote?.pending ? 'connecting' : remote?.data && !remote.disconnected ? 'connected' : 'offline';
      const canManage = !remote || state === 'connected';
      const connection = remote && { label: remote.displayName, state, error: remote.error, connect: () => connect(hostId) } as const;
      return <div key={key} className="yard-sidebar-project-container" draggable={canManage && !pending}
        onDragStart={event => { if (event.target === event.currentTarget) event.dataTransfer.setData('application/x-yard-sidebar', JSON.stringify({ type: 'project', id: project.id, hostId })); }}
        onDragOver={event => { if (canManage && event.dataTransfer.types.includes('application/x-yard-sidebar')) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } }}
        onDrop={canManage ? event => void dropOnProject(event, project.id, hostId) : undefined}>
        <SidebarProjectRow project={project} hostId={hostId} connection={connection} expanded={open}
          activity={!open ? activity(projectRows(project)) : undefined}
          selected={selectedHomeProject?.hostId === hostId && selectedHomeProject.id === project.id}
          toggle={() => changePreference(projectExpandedKey(project.id), !open)}
          start={canManage ? () => newChat(project) : undefined} update={action => updateProject(hostId, project.id, action)}
          sections={customSections} setSections={setCustomSections} onArchived={(ids, failed) => projectArchived(hostId, ids, failed)}
          reorder={direction => void reorderProject(project.id, direction)} />
        {open && <>
          {rows(view.rows, 'project')}
          {view.hidden > 0 && <button type="button" className="yard-source-project-more"
            onClick={() => setProjectLimits(previous => new Map(previous).set(key, (previous.get(key) ?? projectPreviewRows) + 10))}>
            Show more
          </button>}
        </>}
      </div>;
    }
    function recentRows(threads: HostedThread[], group: string, displayedSources: typeof sources) {
      const limit = recentLimits.get(group) ?? recentPageRows;
      const view = preview(threads, limit);
      const pageSources = displayedSources.filter(source => source.data.nextCursor != null);
      return <>
        {rows(view.rows, 'recent')}
        {!threads.length && !pageSources.length && <p className="yard-source-sidebar-empty">No chats</p>}
        {(view.hidden > 0 ? [undefined] : pageSources).map((source, index) => {
            const error = source ? pageErrors.get(source.hostId) : undefined;
            const suffix = source && pageSources.length > 1 ? ' from ' + source.displayName : '';
            return <div key={index === 0 ? 'more' : source!.hostId}>
              <button type="button" data-source-recent-more="" data-retry={error ? 'true' : undefined}
                className={error || !threads.length ? 'yard-source-project-more' : 'yard-source-recent-more'}
                onClick={() => void showMore(group, limit, source?.hostId, source?.data.nextCursor)}>
                {error ? 'Retry loading more chats' + suffix : 'Load more chats' + suffix}
              </button>
              {error && <p role="status" className="yard-source-sidebar-error">{error}</p>}
            </div>;
          })}
      </>;
    }
    const pinnedOpen = preferences.collapsed.pinned !== true;
    const recentsOpen = preferences.collapsed.threads !== true;
    const projectsOpen = preferences.projectsExpanded;
    const connectionsOpen = preferences.collapsed.connections !== true;
    const projects = listedProjects.filter(project => !sectionByProject.has(project.id));
    const needsConnect = remotes.filter(remote => !remote.data || remote.error);
    const projectConnectControls = needsConnect.filter(remote => !listedProjects.some(project => project.hostId === remote.hostId) ||
      remote.data && !remote.disconnected);
    const projectActivity = projectsOpen ? '' : activity(projects.flatMap(projectRows));
    const recentsActivity = recentsOpen ? '' : activity(recents);
    const connectionsActivity = connectionsOpen ? '' : activity(recents);
    const createSection = () => setSectionDialog({ mode: 'create' });
    const addProject = <AddProjectButton localReady={!!data}
      remotes={remotes.filter(remote => remote.data && !remote.disconnected)} add={setAddingProject} />;
    return <>
      {pinned.length > 0 && <section data-app-action-sidebar-section-heading="Pinned">
        <GroupHeading label="Pinned" id="yard-sidebar-pinned" open={pinnedOpen} toggle={() => toggleGroup('pinned')}
          activity={pinnedOpen ? '' : activity(pinned)} />
        <div id="yard-sidebar-pinned" hidden={!pinnedOpen}>{pinnedOpen && rows(pinned, 'pinned')}</div>
      </section>}
      {customSections.map(section => {
        const id = 'custom:' + section.id, open = !section.collapsed;
        const projects = listedProjects.filter(project => sectionByProject.get(project.id) === section.id);
        const members = unpinned.filter(thread => {
          const owner = sectionByThread.get(sidebarIdentity(thread));
          return owner != null ? owner === section.id : !byProject && thread.projectId != null && sectionByProject.get(thread.projectId) === section.id;
        });
        const byKey = new Map(members.map(thread => [sidebarIdentity(thread), thread]));
        const ordered = section.items?.flatMap(item => item.type === 'thread' ? byKey.get(sidebarIdentity(item)) ?? []
          : byProject ? [] : members.filter(thread => thread.projectId === item.id && !sectionByThread.has(sidebarIdentity(thread)))) ?? [];
        const limit = projectLimits.get(id) ?? projectPreviewRows;
        const view = preview([...ordered, ...members], limit);
        const visibleThreads = new Map(view.rows.map(thread => [sidebarIdentity(thread), thread]));
        const visibleProjects = new Map(projects.map(project => [project.id, project]));
        const content = byProject ? section.items?.map(item => {
          if (item.type === 'project') {
            const project = visibleProjects.get(item.id);
            if (!project) return null;
            visibleProjects.delete(item.id);
            return projectNode(project);
          }
          const key = sidebarIdentity(item), thread = visibleThreads.get(key);
          if (!thread) return null;
          visibleThreads.delete(key);
          return row(thread, thread.hostId, `custom:${section.id}`, selectedSection);
        }) : null;
        return <section key={id} data-app-action-sidebar-section-heading={section.name} draggable={!pending}
          onDragStart={event => { if (event.target === event.currentTarget) event.dataTransfer.setData('application/x-yard-sidebar', JSON.stringify({ type: 'section', id: section.id })); }}
          onDragOver={event => { if (event.dataTransfer.types.includes('application/x-yard-sidebar')) event.preventDefault(); }}
          onDrop={event => void dropOnSection(event, section.id)}>
          <SidebarSectionHeading section={section} open={open}
            activity={activity(byProject ? [...members, ...projects.flatMap(projectRows)] : members)}
            toggle={() => void projectSections.collapse(section.id, open).then(setCustomSections, showError)}
            edit={() => setSectionDialog({ mode: 'rename', section })} remove={() => setSectionDialog({ mode: 'remove', section })}
            markRead={() => void markSectionRead(section)} archive={() => setSectionDialog({ mode: 'archive', section })}
            reorder={direction => void reorderSection(section.id, direction)} />
          <div id={id} hidden={!open}>{open && <>
            {content}
            {rows([...visibleThreads.values()], `custom:${section.id}`)}
            {byProject && [...visibleProjects.values()].map(projectNode)}
            {view.hidden > 0 && <button type="button" className="yard-source-project-more"
              onClick={() => setProjectLimits(previous => new Map(previous).set(id, limit + 10))}>Show more ({view.hidden})</button>}
            {!projects.length && !members.length && !section.projectIds.length && !section.threads?.length &&
              <p className="yard-source-sidebar-empty">Drop chats or projects here</p>}
          </>}</div>
        </section>;
      })}
      {byProject && <section data-app-action-sidebar-section-heading="Projects">
        <GroupHeading label="Projects" id="yard-sidebar-projects" open={projectsOpen} activity={projectActivity}
          toggle={() => changePreference('sidebar-project-list-expanded-v1', !projectsOpen)}>
          <SidebarOptions kind="project" preferences={preferences} change={changePreference} />
          {addProject}
        </GroupHeading>
        <div id="yard-sidebar-projects" hidden={!projectsOpen}>{projectsOpen && <>
          {projects.map(projectNode)}
          {projectConnectControls.map(remote =>
            <div key={remote.hostId} data-source-sidebar-host={remote.hostId}>{connectionControl(remote, true)}</div>)}
          {!projects.length && !projectConnectControls.length && <p className="yard-source-sidebar-empty">No projects</p>}
        </>}</div>
      </section>}
      {byConnection ? <section data-app-action-sidebar-section-heading="Connections">
        <GroupHeading label="Connections" id="yard-sidebar-connections" open={connectionsOpen} activity={connectionsActivity}
          toggle={() => toggleGroup('connections')}>
          <SidebarOptions kind="connection" preferences={preferences} change={changePreference} create={createSection} />
          {addProject}
        </GroupHeading>
        <div id="yard-sidebar-connections" hidden={!connectionsOpen}>{connectionsOpen &&
          [...(data ? [{ hostId: 'local', displayName: 'Local', autoConnect: false, data }] : []), ...remotes].map(host => {
            const group = 'connection:' + host.hostId, open = preferences.collapsed[group] !== true;
            const threads = recents.filter(thread => thread.hostId === host.hostId);
            const source = sources.find(source => source.hostId === host.hostId);
            const summary = open ? '' : activity(threads);
            return <div key={host.hostId} data-source-sidebar-host={host.hostId}>
              <button type="button" className="yard-source-action yard-sidebar-host sidebar-item hover:bg-primary-ghost-hover"
                aria-expanded={open} aria-controls={'yard-sidebar-' + group}
                aria-description={summary ? 'Loaded chats: ' + summary : undefined} onClick={() => toggleGroup(group)}>
                <Monitor size={16} aria-hidden="true" /><span dir="auto">{host.displayName}</span>
                <SidebarActivity text={summary} /><ChevronDown size={13} aria-hidden="true" className="yard-sidebar-host-chevron" />
              </button>
              <div id={'yard-sidebar-' + group} className="yard-sidebar-host-body" hidden={!open}>{open && <>
                {source && recentRows(threads, group, [source])}
                {connectionControl(host)}
              </>}</div>
            </div>;
          })}
        </div>
      </section> : <>
        {(sources.length > 0 || !byProject) && <section data-app-action-sidebar-section-heading="Recents">
          <GroupHeading label="Recents" id="yard-sidebar-recents" open={recentsOpen} activity={recentsActivity}
            toggle={() => toggleGroup('threads')}>
            <SidebarOptions kind="chat" preferences={preferences} change={changePreference} create={createSection} />
          </GroupHeading>
          <div id="yard-sidebar-recents" hidden={!recentsOpen}>{recentsOpen && recentRows(recents, 'recents', sources)}</div>
        </section>}
        {!byProject && needsConnect.map(remote =>
          <div key={remote.hostId} data-source-sidebar-host={remote.hostId}>{connectionControl(remote, true)}</div>)}
      </>}
    </>;
  }
  return <div id="app-shell-sidebar" className="select-none relative box-border flex h-full w-full isolate flex-col">
    <div className="yard-source-brand">
      <SidebarProduct navigate={select} />
      <button type="button" className="yard-source-search" title="Search" aria-label="Search" aria-haspopup="dialog"
        aria-expanded={searchOpen} aria-keyshortcuts="Control+K Meta+K" onClick={() => setSearchOpen(true)}><WorkspaceIcon name="search" /></button>
    </div>
    <button type="button" className="yard-source-action sidebar-item hover:bg-primary-ghost-hover" onClick={() => newChat()}>
      <WorkspaceIcon name="edit" />New chat
    </button>
    <nav className="yard-source-nav" data-app-action-sidebar-scroll=""
      onScroll={event => revealNearEnd(event.currentTarget)}
      onWheel={event => { if (event.deltaY > 0) revealNearEnd(event.currentTarget); }}>
      <a href="/?initialRoute=/automations" aria-current={active === '/automations' ? 'page' : undefined}
        onClick={event => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.button === 0) { event.preventDefault(); select('/automations'); } }}
        className="yard-source-action sidebar-item hover:bg-primary-ghost-hover">
        <CalendarClock size={16} aria-hidden="true" />Scheduled
      </a>
      <a href="/?initialRoute=/plugins" aria-current={active?.startsWith('/plugins') ? 'page' : undefined}
        onClick={event => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.button === 0) { event.preventDefault(); select('/plugins'); } }}
        className="yard-source-action sidebar-item hover:bg-primary-ghost-hover">
        <AtSign size={16} aria-hidden="true" />Plugins
      </a>
      <IntegrationSidebarLinks active={active} select={select} />
      {syncError && <p role="status" className="yard-source-sidebar-error">{syncError}</p>}
      {sectionThreads.error && <p role="alert" className="yard-source-sidebar-error">{sectionThreads.error} <button type="button" onClick={sectionThreads.retry}>Retry loading section chats</button></p>}
      {navigationSections()}
    </nav>
    <SidebarProfile navigate={select} />
    {menu && <SidebarThreadMenu key={menu.key} x={menu.x} y={menu.y} trigger={menu.trigger} pinned={menu.pinned}
      unread={menu.unread} running={!!menu.active || !!menu.attention} hasDirectory={!!menu.cwd}
      projects={sources.find(source => source.hostId === menu.hostId)?.data.projects} projectId={menu.projectId}
      sections={customSections} sectionId={customSections.find(section => section.threads?.some(thread => thread.id === menu.id && thread.hostId === menu.hostId))?.id}
      moveProject={id => void moveThread(menu, 'project', id)} moveSection={id => void moveThread(menu, 'section', id)}
      choose={action => void act(action, menu, menu.trigger)} close={closeMenu} />}
    {searchOpen && <WorkspaceSearch sources={[{ hostId: 'local', data }, ...remotes.flatMap(remote =>
      remote.data ? [{ hostId: remote.hostId, data: remote.data, label: remote.displayName }] : [])]}
      commands={commands()} select={select} close={() => setSearchOpen(false)} />}
    {deleting && <DeleteChatConfirmation title={deleting.title} pending={!!pending} error={deleting.error}
      cancel={() => { deleting.trigger.focus({ preventScroll: true }); setDeleting(undefined); }} accept={() => void deleteChat()} />}
    {sectionDialog && <SidebarSectionDialog mode={sectionDialog.mode} name={sectionDialog.section?.name} busy={!!pending} error={sectionDialog.error}
      close={() => setSectionDialog(undefined)} accept={name => void saveSection(name)} />}
    {addingProject && <Suspense fallback={null}><AddProject hostId={addingProject} close={() => setAddingProject(undefined)} added={() => {
      if (!byProject) changePreference('sidebar-organize-mode-v1', 'project');
      changePreference('sidebar-project-list-expanded-v1', true);
      void refresh(addingProject).catch(showError);
    }} /></Suspense>}
    {undo && <div className="yard-sidebar-undo" role="status"><span>Archived “{undo.title}”</span>
      <button type="button" disabled={undo.pending} aria-keyshortcuts="Control+Z Meta+Z" onClick={() => void undoArchive()}>{undo.pending ? 'Restoring…' : 'Undo'}</button>
      <button type="button" aria-label="Dismiss archive notification" onClick={() => setUndo(undefined)}>×</button>
    </div>}
    {actionError && <p className="yard-source-sidebar-error" role="alert">{actionError}</p>}
  </div>;
}

function IntegrationSidebarLinks({ active, select }: { active?: string; select(route: string): void }) {
  const feishu = boundFeishu(useFeishu().status);
  const { status: codeup } = useCodeup();
  const items = [
    { route: feishuRoute, label: 'Feishu', Icon: CalendarDays, bound: !!feishu },
    { route: codeupRoute, label: 'Codeup', Icon: GitPullRequest, bound: !!codeup && codeup.state !== 'disconnected' },
  ];
  return items.filter(item => item.bound).map(({ route, label, Icon }) => <a key={route}
    href={'/?initialRoute=' + route} aria-current={active === route || active?.startsWith(route + '/') ? 'page' : undefined}
    onClick={event => {
      if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.button === 0) { event.preventDefault(); select(route); }
    }} className="yard-source-action yard-integration-sidebar-link sidebar-item hover:bg-primary-ghost-hover">
    <Icon size={16} aria-hidden="true" />{label}
  </a>);
}
