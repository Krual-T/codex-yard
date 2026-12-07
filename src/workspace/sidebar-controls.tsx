import { Archive, ArrowDown, ArrowUp, Check, ChevronDown, List, MailOpen, Monitor, Pencil, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ProjectSection } from '../native/browser-sidebar-sections.ts';
import type { StartupHost } from '../native/startup-sidebar.ts';
import type { sidebarPreferences } from './sidebar-preferences.ts';
import { ToolMenu, ToolMenuItem, ToolSubmenu } from './new-tab-tools.tsx';
import { WorkspaceIcon } from './workspace-icon.tsx';

export function SidebarOptions({ kind, preferences, change, create }: {
  kind: 'project' | 'connection' | 'chat';
  preferences: ReturnType<typeof sidebarPreferences>; change(key: string, value: unknown): void; create?(): void;
}) {
  const label = (kind === 'project' ? 'Project' : kind === 'connection' ? 'Connection' : 'Chat') + ' sidebar options';
  return <ToolMenu label={label} align="end" deferContent className="yard-source-project-actions"
      triggerButton={<button type="button" className="yard-sidebar-heading-action" aria-label={label} title={label}><SlidersHorizontal size={15} aria-hidden="true" /></button>}>
      <ToolSubmenu label="Organize sidebar" icon={<List size={15} />}>
        {([['project', 'By project'], ['connection', 'By connection'], ['list', 'In one list']] as const).map(([value, label]) =>
          <ToolMenuItem key={value} onSelect={() => change('sidebar-organize-mode-v1', value)}>{label}{preferences.organize === value && <Check size={14} />}</ToolMenuItem>)}
      </ToolSubmenu>
      {kind !== 'project' && <><ToolSubmenu label="Sort chats by" icon={<List size={15} />}>
        {([['updated_at', 'Last updated'], ['created_at', 'Created'], ['manual', 'Manual order']] as const).map(([value, label]) =>
          <ToolMenuItem key={value} onSelect={() => change('thread-sort-key', value)}>{label}{preferences.sort === value && <Check size={14} />}</ToolMenuItem>)}
      </ToolSubmenu>
      <div role="separator" /><p className="yard-sidebar-menu-label">Show</p>
      <ToolMenuItem onSelect={() => change('sidebar-keep-projects-in-recent-v1', !preferences.keepProjectsInRecents)}>
        Projects in Recents{preferences.keepProjectsInRecents && <Check size={14} />}
      </ToolMenuItem>
      {create && <><div role="separator" />
        <ToolMenuItem onSelect={create}><Plus size={15} />New section…</ToolMenuItem></>}</>}
    </ToolMenu>;
}

export function AddProjectButton({ localReady, remotes, add }: {
  localReady: boolean; remotes: readonly StartupHost[]; add(hostId: string): void;
}) {
  const label = 'Add new project';
  const icon = <Plus size={16} aria-hidden="true" />;
  const props = { type: 'button' as const, className: 'yard-sidebar-heading-action', title: label, 'aria-label': label };
  if (!remotes.length) return <button {...props} disabled={!localReady} onClick={() => add('local')}>{icon}</button>;
  return <ToolMenu label={label} deferContent className="yard-source-project-actions" triggerButton={<button {...props}>{icon}</button>}>
    <ToolMenuItem disabled={!localReady} onSelect={() => add('local')}><Monitor size={15} aria-hidden="true" />Local</ToolMenuItem>
    {remotes.map(({ hostId, displayName }) =>
      <ToolMenuItem key={hostId} onSelect={() => add(hostId)}><Monitor size={15} aria-hidden="true" /><span dir="auto">{displayName}</span></ToolMenuItem>)}
  </ToolMenu>;
}

export function SidebarSectionHeading({ section, open, activity, toggle, edit, remove, markRead, archive, reorder }: {
  section: ProjectSection; open: boolean; activity: string; toggle(): void; edit(): void; remove(): void; markRead(): void; archive(): void;
  reorder(direction: -1 | 1): void;
}) {
  return <h2 className="yard-sidebar-section-heading">
    <button type="button" className="yard-source-projects-toggle" aria-label={section.name} aria-expanded={open}
      aria-description={!open && activity ? 'Loaded chats: ' + activity : undefined} onClick={toggle}>
      <span>{section.name}</span><ChevronDown size={13} aria-hidden="true" />
      {!open && activity && <span className="yard-source-sidebar-activity" aria-hidden="true">{activity}</span>}
    </button>
    <ToolMenu label={'Section actions for ' + section.name} deferContent className="yard-source-project-actions" align="end"
      triggerButton={<button type="button" className="yard-sidebar-heading-action" aria-label={'Section actions for ' + section.name} title="Section actions"><WorkspaceIcon name="more" size={14} /></button>}>
      <ToolMenuItem onSelect={edit}><Pencil size={15} />Edit section</ToolMenuItem>
      <ToolMenuItem onSelect={() => reorder(-1)}><ArrowUp size={15} />Move up</ToolMenuItem>
      <ToolMenuItem onSelect={() => reorder(1)}><ArrowDown size={15} />Move down</ToolMenuItem>
      <ToolMenuItem onSelect={markRead}><MailOpen size={15} />Mark all as read</ToolMenuItem>
      <ToolMenuItem onSelect={archive}><Archive size={15} />Archive chats</ToolMenuItem>
      <div role="separator" />
      <ToolMenuItem onSelect={remove}><Trash2 size={15} />Remove section</ToolMenuItem>
    </ToolMenu>
  </h2>;
}

export function SidebarSectionDialog({ mode, name = '', busy, error, accept, close }: {
  mode: 'create' | 'rename' | 'remove' | 'archive'; name?: string; busy: boolean; error?: string;
  accept(name: string): void; close(): void;
}) {
  const [value, setValue] = useState(name);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useLayoutEffect(() => { const element = dialog.current!; element.showModal(); return () => element.close(); }, []);
  const title = mode === 'create' ? 'New section' : mode === 'rename' ? 'Edit section' : mode === 'archive' ? 'Archive section chats?' : 'Remove section?';
  return <dialog ref={dialog} className="yard-source-archive-dialog bg-surface-elevated-secondary text-default"
    aria-labelledby={heading} onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <form onSubmit={event => { event.preventDefault(); accept(value); }}>
      <h2 id={heading}>{title}</h2>
      {mode === 'remove' ? <p>Remove “{name}”? Its chats and projects will remain available in the sidebar.</p>
        : mode === 'archive' ? <p>Archive chats in “{name}”? Running chats must be stopped before they can be archived.</p>
        : <label className="yard-sidebar-section-name">Section name<input aria-label="Section name" autoFocus required maxLength={120}
          value={value} onChange={event => setValue(event.currentTarget.value)} disabled={busy} /></label>}
      {error && <p role="alert">{error}</p>}
      <footer><button type="button" autoFocus={mode === 'remove' || mode === 'archive'} disabled={busy} onClick={close}>Cancel</button>
        <button type="submit" disabled={busy || (mode === 'create' || mode === 'rename') && !value.trim()}>
          {busy ? 'Saving…' : mode === 'create' ? 'Create' : mode === 'rename' ? 'Save' : mode === 'archive' ? 'Archive chats' : 'Remove section'}</button></footer>
    </form>
  </dialog>;
}
