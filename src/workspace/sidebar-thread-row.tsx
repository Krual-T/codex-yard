import { AlertCircle, Archive, Globe, Pin, PinOff } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import type { StartupThread } from '../native/startup-sidebar.ts';
import { ThreadNameEditor } from './thread-title.tsx';
import { WorkspaceIcon } from './workspace-icon.tsx';

export function SidebarThreadRow({ thread, hostId, hostLabel, projectLabel, selected, inProject, pinned, editing, pending,
  menuOpen, needsApproval, needsInput, running, select, rename, finishEdit, menu, pin, archive, drag, drop }: {
  thread: StartupThread; hostId: string; hostLabel: string; projectLabel?: string; selected: boolean; inProject: boolean;
  pinned: boolean; editing: boolean; pending: boolean; menuOpen: boolean; needsApproval: boolean; needsInput: boolean; running: boolean;
  select(): void; rename(name: string): Promise<void>; finishEdit(): void;
  menu(trigger: HTMLElement, x: number, y: number): void; pin(trigger: HTMLElement): void; archive(trigger: HTMLElement): void;
  drag?(event: DragEvent): void; drop?(event: DragEvent): void;
}) {
  const [card, setCard] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const anchor = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const title = useRef<HTMLSpanElement>(null);
  const cardId = useId();
  const clear = () => clearTimeout(timer.current);
  const dismiss = () => { clear(); setCard(false); };
  useEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    if (!card || !panel.current || !anchor.current) return;
    const element = panel.current;
    element.showPopover();
    const { right, top, bottom } = anchor.current.getBoundingClientRect();
    const { width, height } = element.getBoundingClientRect();
    element.style.left = Math.max(8, Math.min(right + 5, innerWidth - width - 8)) + 'px';
    element.style.top = Math.max(8, Math.min(right + width + 8 < innerWidth ? top : bottom + 4, innerHeight - height - 8)) + 'px';
    const close = (event: Event) => {
      if (event.target instanceof Node && element.contains(event.target)) return;
      setCard(false);
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('pointerdown', close, true);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('pointerdown', close, true);
      if (element.matches(':popover-open')) element.hidePopover();
    };
  }, [card]);
  const status = needsApproval ? 'Awaiting approval' : needsInput ? 'Needs input' : thread.error ? 'Error' : running ? 'Working' : thread.unread ? 'Unread' : 'Idle';
  return <div ref={anchor} className="yard-source-thread-group" data-in-project={inProject || undefined}
    draggable={!!drag && !editing && !pending} onDragStart={event => { dismiss(); drag?.(event); }}
    onDragOver={event => { if (drop && event.dataTransfer.types.includes('application/x-yard-sidebar')) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } }}
    onDrop={drop} onPointerEnter={event => {
      if (event.pointerType === 'touch' || menuOpen || editing) return;
      clear();
      const span = title.current;
      if (span) {
        const distance = Math.max(0, span.scrollWidth - span.clientWidth);
        span.style.setProperty('--yard-title-overflow', '-' + distance + 'px');
        span.dataset.overflow = distance > 0 ? 'true' : 'false';
      }
      timer.current = setTimeout(() => setCard(true), 450);
    }} onPointerLeave={() => { clear(); timer.current = setTimeout(() => setCard(false), 160); }}>
    {editing ? <ThreadNameEditor name={thread.title} rename={rename} finish={finishEdit} /> : <>
      <button type="button" className="yard-source-thread sidebar-item hover:bg-primary-ghost-hover"
        data-app-action-sidebar-thread-row="" data-app-action-sidebar-thread-host-id={hostId}
        data-app-action-sidebar-thread-id={hostId + ':' + thread.id} data-app-action-sidebar-thread-selected={selected}
        data-app-action-sidebar-thread-title={thread.title} aria-label={thread.title} aria-current={selected ? 'page' : undefined}
        aria-describedby={card ? cardId : undefined} onClick={() => { dismiss(); select(); }}
        onContextMenu={event => { event.preventDefault(); dismiss(); if (!pending) menu(event.currentTarget, event.clientX, event.clientY); }}
        onKeyDown={event => {
          if (event.key === 'Escape' && card) { event.preventDefault(); dismiss(); }
          if (event.key === 'ArrowRight') { event.preventDefault(); clear(); setCard(true); }
          if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
          event.preventDefault(); dismiss();
          const trigger = event.currentTarget, box = trigger.getBoundingClientRect();
          if (!pending) menu(trigger, box.x, box.bottom);
        }}>
        <span ref={title} dir="auto" className="yard-sidebar-thread-title"><span>{thread.title}</span></span>
        <span className="yard-sidebar-status-rail">
          {needsApproval ? <span className="yard-source-approval-badge">Awaiting approval</span>
            : needsInput ? <span className="yard-source-approval-badge" data-needs-input="">Needs input</span>
            : thread.error ? <span className="yard-sidebar-thread-error" role="status" aria-label="Chat error" title={thread.error}><AlertCircle size={15} /></span>
            : running ? <span className="yard-source-pinned-spinner text-text/70" role="status" aria-label="Working"><WorkspaceIcon name="runningSpinner" className="motion-safe:animate-spin" /></span>
            : thread.unread ? <span className="yard-source-unread" aria-label="Unread" /> : null}
          {needsInput && running && <span className="yard-source-pinned-spinner text-text/70" role="status" aria-label="Working">
            <WorkspaceIcon name="runningSpinner" className="motion-safe:animate-spin" /></span>}
          {!inProject && hostId !== 'local' && <span className="yard-sidebar-remote-icon" title={hostLabel}>
            <Globe size={12} aria-hidden="true" />
          </span>}
        </span>
      </button>
      <div className="yard-source-thread-quick" data-menu-open={menuOpen || undefined}>
        <button type="button" title={pinned ? 'Unpin chat' : 'Pin chat'} aria-label={pinned ? 'Unpin chat' : 'Pin chat'}
          disabled={pending} onClick={event => { dismiss(); pin(event.currentTarget); }}>{pinned ? <PinOff size={13} /> : <Pin size={13} />}</button>
        <button type="button" title="Archive chat" aria-label="Archive chat" disabled={pending}
          onClick={event => { dismiss(); archive(event.currentTarget); }}><Archive size={13} /></button>
      </div>
    </>}
    {card && !menuOpen && !editing && <section ref={panel} id={cardId} popover="manual" role="tooltip"
      className="yard-sidebar-thread-card bg-surface-elevated-secondary" onPointerEnter={clear}
      onPointerLeave={dismiss}>
      <strong dir="auto">{thread.title}</strong>
      <dl>{projectLabel && <><dt>Project</dt><dd>{projectLabel}</dd></>}
        <dt>Connection</dt><dd>{hostLabel}</dd>{thread.cwd && <><dt>Folder</dt><dd dir="auto">{thread.cwd}</dd></>}
        <dt>Status</dt><dd>{status}</dd></dl>
      {thread.error && <p className="yard-sidebar-thread-error">{thread.error}</p>}
    </section>}
  </div>;
}
