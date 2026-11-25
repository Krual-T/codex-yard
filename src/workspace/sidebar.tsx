import { AtSign, CalendarClock, ChevronDown } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { workspaceThreadRoute } from '../native/history-startup.ts';
import { compareStartupThreads, sidebarActivity, visibleSidebarThreads, type StartupHost, type StartupProject, type StartupSidebar, type StartupThread } from '../native/startup-sidebar.ts';
import { activeTurnBeforeArchive, archiveProjectTargets, archiveThread, browserAtoms, forkConversation, onSidebarChanged, projectSections, request, updateSidebarProject, writeAtom } from './host.ts';
import { DeleteChatConfirmation, SidebarThreadMenu, type ThreadAction } from './sidebar-thread-menu.tsx';
import { isBlockingRequest, isInputRequest, useTurnRequests } from './turn-requests.tsx';
import { SidebarProfile } from './sidebar-profile.tsx';
import { SidebarProduct } from './sidebar-product.tsx';
import { SidebarProjectRow } from './sidebar-project.tsx';
import { WorkspaceSearch, type WorkspaceCommand } from './workspace-search.tsx';
import { WorkspaceIcon } from './workspace-icon.tsx';
import { SidebarThreadRow } from './sidebar-thread-row.tsx';
import { SidebarOptions, SidebarSectionDialog, SidebarSectionHeading } from './sidebar-controls.tsx';
import { chatItemKey, chatOrderKey, projectExpandedKey, reorderSidebarItems, sidebarPreferences, sortSidebarThreads } from './sidebar-preferences.ts';
import { markSidebarThread, moveSidebarThreadProject, permanentlyDeleteSidebarThread, reorderSidebarPins, reorderSidebarProjectChats, reorderSidebarProjects } from './sidebar-host.ts';
import { copyChat } from './thread-copy.ts';
import { record } from '../native/protocol.ts';
import { sectionAtom, type ProjectSection } from '../native/browser-sidebar-sections.ts';
import { useSidebarSectionThreads } from './sidebar-section-threads.ts';
import './sidebar.css';

const projectPreviewRows = 5;
const recentPageRows = 20;
export type RemoteSidebar = { data?: StartupSidebar; pending?: boolean; error?: string };
export type ArchiveTarget = { id: string; hostId: string; title: string };
type ThreadTarget = ArchiveTarget & Omit<StartupThread, 'id' | 'title'> & { pinned: boolean; key: string; placement: string };

function SidebarActivity({ text }: { text: string }) {
  return text ? <span className="yard-source-sidebar-activity" title={'Loaded chats: ' + text} aria-hidden="true">{text}</span> : null;
}

export function Sidebar({ data, remotes, active, currentThread, selectedProjectId, syncError, select, newChat, updateProject, connect, rename, pin, archive, projectArchived, loadOlder, commands, refresh, deleted }: {
  data: StartupSidebar | undefined;
  remotes: Array<StartupHost & RemoteSidebar>;
  active?: string;
  currentThread?: { id: string; hostId: string; latestTurn?: { status?: string; error?: { message?: string } | null } };
  selectedProjectId?: string;
  syncError?: string;
  select(route: string): void;
  newChat(projectId?: string): void;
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
  const closed = new Set<string>();
  for (const source of sources) {
    if (!preferences.projectsExpanded) closed.add('projects:' + source.hostId);
    if (preferences.collapsed.threads === true) closed.add('recents:' + source.hostId);
    for (const project of source.data.projects) if (atoms[projectExpandedKey(project.id)] === false) closed.add(workspaceThreadRoute(source.hostId, project.id));
    for (const section of customSections) if (section.collapsed) closed.add('custom:' + source.hostId + ':' + section.id);
  }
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
  async function showMore(hostId: string, limit: number, available: number, cursor?: string | null) {
    const grow = () => setRecentLimits(previous => (previous.get(hostId) ?? recentPageRows) === limit
      ? new Map(previous).set(hostId, limit + recentPageRows) : previous);
    if (available > limit) { grow(); return; }
    if (cursor == null || loadingPages.current.has(hostId)) return;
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
    if (key.startsWith('custom:')) {
      const section = customSections.find(section => sources.some(source => key === 'custom:' + source.hostId + ':' + section.id));
      if (section) void projectSections.collapse(section.id, !section.collapsed).then(setCustomSections, showError);
    } else if (key.startsWith('projects:')) changePreference('sidebar-project-list-expanded-v1', !preferences.projectsExpanded);
    else if (key.startsWith('recents:')) changePreference('sidebar-collapsed-sections-v1', { ...preferences.collapsed, threads: preferences.collapsed.threads !== true });
    else {
      const project = sources.flatMap(source => source.data.projects.map(project => ({ ...project, hostId: source.hostId })))
        .find(project => workspaceThreadRoute(project.hostId, project.id) === key);
      if (project) changePreference(projectExpandedKey(project.id), closed.has(key));
    }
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
    } else {
      const visible = ids.map(chatItemKey);
      changePreference(chatOrderKey, reorderSidebarItems(preferences.chatOrder, visible, chatItemKey(target.id), before ? chatItemKey(before) : undefined));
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
    const ids = sources.flatMap(source => source.data.projects.map(project => project.id)), index = ids.indexOf(id);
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
    if (value.type !== 'thread' || !value.id || value.id === target.id || value.hostId !== target.hostId || pending) return;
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
      } else {
        const visible = sortSidebarThreads(sources.flatMap(source => source.data.threads), preferences.sort, preferences.chatOrder).map(thread => chatItemKey(thread.id));
        changePreference(chatOrderKey, reorderSidebarItems(preferences.chatOrder, visible, chatItemKey(value.id), chatItemKey(target.id)));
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
        const ids = sources.flatMap(source => source.data.projects.map(project => project.id));
        await reorderSidebarProjects(reorderSidebarItems(ids, ids, item.id, projectId));
        await Promise.all(sources.map(source => refresh(source.hostId)));
      }
    } catch (error) { showError(error); }
    finally { setPending(undefined); }
  }
  function sections(data: StartupSidebar, hostId: string) {
    const matching = sortSidebarThreads(data.threads, preferences.sort, preferences.chatOrder);
    const pendingIds = new Set(turnRequests.filter(request => request.hostId === hostId).map(request => request.threadId));
    const pinnedIds = new Set(data.pinnedIds);
    const pinned = data.pinnedIds.flatMap(id => matching.find(thread => thread.id === id) ?? []);
    const explicitSections = new Map(customSections.flatMap(section => (section.threads ?? []).filter(thread => thread.hostId === hostId).map(thread => [thread.id, section.id])));
    const unpinned = matching.filter(thread => !pinnedIds.has(thread.id) && !explicitSections.has(thread.id));
    const selected = matching.find(thread => workspaceThreadRoute(hostId, thread.id) === active);
    const projectKey = (id: string) => workspaceThreadRoute(hostId, id);
    const projectThreads = new Map<string, StartupThread[]>();
    for (const thread of unpinned) {
      if (!thread.projectId) continue;
      const items = projectThreads.get(thread.projectId);
      if (items) items.push(thread);
      else projectThreads.set(thread.projectId, [thread]);
    }
    for (const project of data.projects) {
      const positions = new Map(project.threadOrder?.map((id, index) => [id, index]));
      if (positions.size && (preferences.sort === 'manual' || atoms['thread-sort-key'] == null && atoms['unified-sidebar-sort-mode-v1'] == null)) projectThreads.get(project.id)?.sort((a, b) =>
        (positions.get(a.id) ?? Infinity) - (positions.get(b.id) ?? Infinity) || compareStartupThreads(a, b));
    }
    const projectViews = new Map(data.projects.map(project => [project.id, visibleSidebarThreads(projectThreads.get(project.id) ?? [],
      projectLimits.get(projectKey(project.id)) ?? projectPreviewRows, selected?.id, pendingIds)]));
    const projects = [...data.projects].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
    const custom = customSections.flatMap(section => {
      const members = section.projectIds.flatMap(id => projects.find(project => project.id === id) ?? []);
      const directThreads = (section.threads ?? []).filter(thread => thread.hostId === hostId).flatMap(thread => matching.find(row => row.id === thread.id) ?? []);
      const groupedThreads = preferences.organize === 'project' ? directThreads : matching.filter(thread =>
        directThreads.some(member => member.id === thread.id) || members.some(project => project.id === thread.projectId));
      const allEmpty = !section.projectIds.length && !(section.threads?.length);
      return members.length || groupedThreads.length || section.threads?.some(thread => thread.hostId === hostId) || (allEmpty && hostId === 'local')
        ? [{ ...section, members, groupedThreads }] : [];
    });
    const placed = new Map(custom.flatMap(section => section.members.map(project => [project.id, section.id])));
    const recents = unpinned.filter(thread => (!thread.projectId || !placed.has(thread.projectId)) &&
      (preferences.organize !== 'project' || preferences.keepProjectsInRecents || !thread.projectId));
    const recentLimit = recentLimits.get(hostId) ?? recentPageRows;
    const pageError = pageErrors.get(hostId);
    const recentsGroup = 'recents:' + hostId;
    const projectsGroup = 'projects:' + hostId;
    const showingRecents = !closed.has(recentsGroup);
    const showingProjects = !closed.has(projectsGroup);
    const recentView = visibleSidebarThreads(recents, recentLimit, selected?.id, pendingIds);
    const sectionGroup = (id: string) => 'custom:' + hostId + ':' + id;
    const directGroup = selected && explicitSections.get(selected.id);
    const selectedGroup = selected?.projectId ? placed.get(selected.projectId) : undefined;
    const selectedSection = selected && pinnedIds.has(selected.id) ? 'pinned'
      : directGroup ? `custom:${directGroup}` : preferences.organize === 'connection' && selectedGroup ? `custom:${selectedGroup}`
      : preferences.organize === 'project' && (selectedGroup ? !closed.has(sectionGroup(selectedGroup)) : showingProjects) && selected?.projectId &&
        !closed.has(projectKey(selected.projectId)) && projectViews.get(selected.projectId)?.rows.some(row => row.id === selected.id) &&
        data.projects.some(project => project.id === selected.projectId) ? 'project' : 'recent';
    function projectNode(project: StartupProject) {
      const key = projectKey(project.id);
      const view = projectViews.get(project.id)!;
      const activity = sidebarActivity(matching.filter(thread => thread.projectId === project.id), pendingIds);
      return <div key={project.id} className="yard-sidebar-project-container" draggable={!pending}
        onDragStart={event => { if (event.target === event.currentTarget) event.dataTransfer.setData('application/x-yard-sidebar', JSON.stringify({ type: 'project', id: project.id, hostId })); }}
        onDragOver={event => { if (event.dataTransfer.types.includes('application/x-yard-sidebar')) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } }}
        onDrop={event => void dropOnProject(event, project.id, hostId)}>
        <SidebarProjectRow project={project} hostId={hostId} expanded={!closed.has(key)}
          activity={closed.has(key) ? activity : undefined}
          selected={hostId === 'local' && selectedProjectId === project.id} toggle={() => toggleGroup(key)}
          start={hostId === 'local' ? () => newChat(project.id) : undefined} update={action => updateProject(hostId, project.id, action)}
          sections={customSections} setSections={setCustomSections} onArchived={(ids, failed) => projectArchived(hostId, ids, failed)}
          reorder={direction => void reorderProject(project.id, direction)} />
        {!closed.has(key) && <>
          {view.rows.map(thread => row(thread, hostId, 'project', selectedSection))}
          {view.hidden > 0 && <button type="button" className="yard-source-project-more"
            onClick={() => setProjectLimits(previous => new Map(previous).set(key, (previous.get(key) ?? projectPreviewRows) + 10))}>
            Show more ({view.hidden})
          </button>}
        </>}
      </div>;
    }
    return <>
      {pinned.length ? <section><h2>Pinned</h2>{pinned.map(thread => row(thread, hostId, 'pinned', selectedSection))}</section> : null}
      {custom.map(section => {
        const id = sectionGroup(section.id), open = !closed.has(id);
        const activity = sidebarActivity(matching.filter(thread => section.groupedThreads.some(member => member.id === thread.id) || section.members.some(project => project.id === thread.projectId)), pendingIds);
        const limit = projectLimits.get(id) ?? projectPreviewRows;
        const view = visibleSidebarThreads(section.groupedThreads, limit, selected?.id, pendingIds);
        return <section key={id} data-app-action-sidebar-section-heading={section.name} draggable={!pending}
          onDragStart={event => { if (event.target === event.currentTarget) event.dataTransfer.setData('application/x-yard-sidebar', JSON.stringify({ type: 'section', id: section.id })); }}
          onDragOver={event => { if (event.dataTransfer.types.includes('application/x-yard-sidebar')) event.preventDefault(); }}
          onDrop={event => void dropOnSection(event, section.id)}>
          <SidebarSectionHeading section={section} open={open} activity={activity} toggle={() => toggleGroup(id)}
            edit={() => setSectionDialog({ mode: 'rename', section })} remove={() => setSectionDialog({ mode: 'remove', section })}
            markRead={() => void markSectionRead(section)} archive={() => setSectionDialog({ mode: 'archive', section })}
            reorder={direction => void reorderSection(section.id, direction)} />
          <div id={id} hidden={!open}>{open && <>
            {preferences.organize === 'project' && section.items ? section.items.map(item => {
              if (item.type === 'project') {
                const project = section.members.find(project => project.id === item.id);
                return project ? projectNode(project) : null;
              }
              const thread = item.hostId === hostId ? view.rows.find(thread => thread.id === item.id) : undefined;
              return thread ? row(thread, hostId, `custom:${section.id}`, selectedSection) : null;
            }) : view.rows.map(thread => row(thread, hostId, `custom:${section.id}`, selectedSection))}
            {view.hidden > 0 && <button type="button" className="yard-source-project-more" onClick={() => setProjectLimits(previous => new Map(previous).set(id, limit + 10))}>Show more ({view.hidden})</button>}
            {preferences.organize === 'project' && !section.items && section.members.map(projectNode)}
            {!section.members.length && !section.groupedThreads.length && <p className="yard-source-sidebar-empty">Drop chats or projects here</p>}
          </>}</div>
        </section>;
      })}
      {preferences.organize === 'project' &&
      <section data-app-action-sidebar-section-heading="Projects"><h2>
        {projects.length > placed.size ? <button type="button" className="yard-source-projects-toggle" aria-label="Projects" aria-expanded={showingProjects} aria-controls={projectsGroup}
          aria-description={!showingProjects ? 'Loaded chats: ' + sidebarActivity(matching.filter(thread => thread.projectId && !placed.has(thread.projectId)), pendingIds) : undefined}
          onClick={() => toggleGroup(projectsGroup)}>Projects<ChevronDown aria-hidden="true" size={13} />
          {!showingProjects && <SidebarActivity text={sidebarActivity(matching.filter(thread => thread.projectId && !placed.has(thread.projectId)), pendingIds)} />}</button> : 'Projects'}</h2>
        {projects.length === placed.size ? <p className="yard-source-sidebar-empty">No projects</p>
          : <div hidden={!showingProjects} id={projectsGroup}>{showingProjects && projects.filter(project => !placed.has(project.id)).map(projectNode)}</div>}
      </section>}
      <section data-app-action-sidebar-section-heading="Recents">
        <h2><button type="button" className="yard-source-projects-toggle" aria-label="Recents" aria-expanded={showingRecents} aria-controls={recentsGroup}
          aria-description={!showingRecents ? 'Loaded chats: ' + sidebarActivity(recents, pendingIds) : undefined} onClick={() => toggleGroup(recentsGroup)}>
          Recents
          {!showingRecents && <SidebarActivity text={sidebarActivity(recents, pendingIds)} />}
        </button></h2>
        <div id={recentsGroup} hidden={!showingRecents}>
        {showingRecents && <>
        {recentView.rows.map(thread => row(thread, hostId, 'recent', selectedSection))}
        {!recents.length && data.nextCursor == null && <p className="yard-source-sidebar-empty">No chats</p>}
        {(recentView.hidden > 0 || data.nextCursor != null) && <button type="button" data-source-recent-more=""
          data-retry={pageError ? 'true' : undefined}
          className={pageError || !recents.length ? 'yard-source-project-more' : 'yard-source-recent-more'}
          onClick={() => void showMore(hostId, recentLimit, recents.length, data.nextCursor)}>
          {pageError ? 'Retry loading more chats' : 'Load more chats'}
        </button>}
        {pageError && <p role="status" className="yard-source-sidebar-error">{pageError}</p>}
        </>}
        </div>
      </section>
    </>;
  }
  function oneList() {
    const all = sortSidebarThreads(sources.flatMap(source => source.data.threads.map(thread => ({ ...thread, hostId: source.hostId }))), preferences.sort, preferences.chatOrder);
    const identity = (thread: { id: string; hostId: string }) => thread.hostId + ':' + thread.id;
    const pinnedIds = new Set(sources.flatMap(source => source.data.pinnedIds.map(id => source.hostId + ':' + id)));
    const pinned = sources.flatMap(source => source.data.pinnedIds.flatMap(id => all.find(thread => thread.id === id && thread.hostId === source.hostId) ?? []));
    const unpinned = all.filter(thread => !pinnedIds.has(identity(thread)));
    const explicit = new Map(customSections.flatMap(section => (section.threads ?? []).map(thread => [identity(thread), section.id])));
    const groups = customSections.map(section => {
      const members = unpinned.filter(thread => explicit.has(identity(thread))
        ? explicit.get(identity(thread)) === section.id : !!thread.projectId && section.projectIds.includes(thread.projectId));
      const ordered = section.items?.flatMap(item => item.type === 'thread'
        ? members.filter(thread => thread.id === item.id && thread.hostId === item.hostId)
        : members.filter(thread => thread.projectId === item.id && !explicit.has(identity(thread)))) ?? members;
      return { ...section, rows: [...new Map([...ordered, ...members].map(thread => [identity(thread), thread])).values()] };
    });
    const placed = new Set(groups.flatMap(section => section.rows.map(identity)));
    const recents = unpinned.filter(thread => !placed.has(identity(thread)));
    const pendingIds = new Set(turnRequests.map(request => request.hostId + ':' + request.threadId));
    function view(items: typeof all, limit: number) {
      const scoped = items.map(thread => ({ ...thread, sourceThreadId: thread.id, id: identity(thread) }));
      return visibleSidebarThreads(scoped, limit, scoped.find(thread => workspaceThreadRoute(thread.hostId, thread.sourceThreadId) === active)?.id, pendingIds);
    }
    function rows(items: ReturnType<typeof view>['rows'], section: RowSection) {
      return items.map(thread => {
        const original = all.find(item => identity(item) === thread.id)!;
        return row(original, original.hostId, section, section);
      });
    }
    const limit = recentLimits.get('all') ?? recentPageRows;
    const recentView = view(recents, limit);
    const open = preferences.collapsed.threads !== true;
    return <>
      {pinned.length > 0 && <section><h2>Pinned</h2>{pinned.map(thread => row(thread, thread.hostId, 'pinned', 'pinned'))}</section>}
      {groups.map(section => {
        const id = 'custom:' + (sources[0]?.hostId ?? 'local') + ':' + section.id;
        const limit = projectLimits.get(id) ?? projectPreviewRows;
        const sectionView = view(section.rows, limit);
        return <section key={section.id} data-app-action-sidebar-section-heading={section.name} draggable={!pending}
          onDragStart={event => { if (event.target === event.currentTarget) event.dataTransfer.setData('application/x-yard-sidebar', JSON.stringify({ type: 'section', id: section.id })); }}
          onDragOver={event => { if (event.dataTransfer.types.includes('application/x-yard-sidebar')) event.preventDefault(); }}
          onDrop={event => void dropOnSection(event, section.id)}>
          <SidebarSectionHeading section={section} open={!section.collapsed} activity={sidebarActivity(section.rows, pendingIds)} toggle={() => toggleGroup(id)}
            edit={() => setSectionDialog({ mode: 'rename', section })} remove={() => setSectionDialog({ mode: 'remove', section })}
            markRead={() => void markSectionRead(section)} archive={() => setSectionDialog({ mode: 'archive', section })}
            reorder={direction => void reorderSection(section.id, direction)} />
          {!section.collapsed && <>{rows(sectionView.rows, `custom:${section.id}`)}
            {sectionView.hidden > 0 && <button type="button" className="yard-source-project-more" onClick={() => setProjectLimits(previous => new Map(previous).set(id, limit + 10))}>Show more ({sectionView.hidden})</button>}
            {!section.rows.length && <p className="yard-source-sidebar-empty">Drop chats or projects here</p>}
          </>}
        </section>;
      })}
      <section data-app-action-sidebar-section-heading="Recents"><h2><button type="button" className="yard-source-projects-toggle" aria-label="Recents" aria-expanded={open}
        onClick={() => toggleGroup('recents:all')}>Recents{!open && <SidebarActivity text={sidebarActivity(recents)} />}</button></h2>
        {open && <>{rows(recentView.rows, 'recent')}
          {!recents.length && !sources.some(source => source.data.nextCursor) && <p className="yard-source-sidebar-empty">No chats</p>}
          {recentView.hidden > 0 && <button type="button" className="yard-source-project-more" onClick={() => setRecentLimits(previous => new Map(previous).set('all', limit + recentPageRows))}>Show more ({recentView.hidden})</button>}
          {sources.filter(source => source.data.nextCursor).map(source => <button type="button" key={source.hostId} className="yard-source-project-more"
            data-source-recent-more="" data-retry={pageErrors.has(source.hostId) || undefined}
            onClick={() => void showMore(source.hostId, source.data.threads.length, source.data.threads.length, source.data.nextCursor).then(() =>
              setRecentLimits(previous => new Map(previous).set('all', limit + recentPageRows)))}>
            {pageErrors.get(source.hostId) ? 'Retry loading ' : 'Load more chats from '}{source.displayName}</button>)}
        </>}
      </section>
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
      <SidebarOptions preferences={preferences} change={changePreference} create={() => setSectionDialog({ mode: 'create' })} />
      {syncError && <p role="status" className="yard-source-sidebar-error">{syncError}</p>}
      {sectionThreads.error && <p role="alert" className="yard-source-sidebar-error">{sectionThreads.error} <button type="button" onClick={sectionThreads.retry}>Retry loading section chats</button></p>}
      {preferences.organize === 'list' ? oneList() : sources.find(source => source.hostId === 'local') && <>{preferences.organize === 'connection' && <h2>Local</h2>}{sections(sources.find(source => source.hostId === 'local')!.data, 'local')}</>}
      {remotes.map(remote => <div key={remote.hostId} className="yard-source-remote" data-source-sidebar-host={remote.hostId}>
        <h2>{remote.displayName}</h2>
        {preferences.organize !== 'list' && remote.data && sections(sources.find(source => source.hostId === remote.hostId)!.data, remote.hostId)}
        {(!remote.data || remote.error) && <button type="button" className="yard-source-action sidebar-item hover:bg-primary-ghost-hover"
          disabled={remote.pending} onClick={() => connect(remote.hostId)}>
          {remote.pending ? 'Connecting…' : remote.error ? 'Try again' : 'Connect'}
        </button>}
        {remote.error && <p className="yard-source-sidebar-error" role="alert">{remote.error}</p>}
      </div>)}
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
    {undo && <div className="yard-sidebar-undo" role="status"><span>Archived “{undo.title}”</span>
      <button type="button" disabled={undo.pending} aria-keyshortcuts="Control+Z Meta+Z" onClick={() => void undoArchive()}>{undo.pending ? 'Restoring…' : 'Undo'}</button>
      <button type="button" aria-label="Dismiss archive notification" onClick={() => setUndo(undefined)}>×</button>
    </div>}
    {actionError && <p className="yard-source-sidebar-error" role="alert">{actionError}</p>}
  </div>;
}
