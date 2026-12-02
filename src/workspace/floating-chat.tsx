import { ChevronDown, GripHorizontal, Minus } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useEffect, useId, useLayoutEffect, useRef, useState, type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent, type SetStateAction } from 'react';
import { browserAtoms, writeAtom } from './host.ts';
import { WorkspaceIcon } from './workspace-icon.tsx';

const docks = ['top-left', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'] as const;
type Dock = typeof docks[number];
export type FloatingChatState = { presentation: 'compact' | 'expanded'; minimized: boolean; width: number; height: number; dock: Dock };
const stateKey = (scope: string) => 'yard-floating-chat:v1:' + scope;
export function readFloatingChat(scope: string): FloatingChatState {
  const saved = browserAtoms()[stateKey(scope)] as Partial<FloatingChatState> | undefined;
  return { presentation: saved?.presentation === 'expanded' ? 'expanded' : 'compact', minimized: saved?.minimized === true,
    width: typeof saved?.width === 'number' && Number.isFinite(saved.width) ? saved.width : 560,
    height: typeof saved?.height === 'number' && Number.isFinite(saved.height) ? saved.height : 640,
    dock: docks.includes(saved?.dock as Dock) ? saved!.dock! : 'bottom-center' };
}

// The existing transcript and composer stay mounted in this surface. Only their
// layout changes, so selection, undo, attachments and live subscriptions survive.
export function FloatingChat({ surface, scope, title, state, change, forceExpanded, openMain }: {
  surface: HTMLElement; scope: string; title: string; state: FloatingChatState;
  change: Dispatch<SetStateAction<FloatingChatState>>; forceExpanded: boolean; openMain(): void;
}) {
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const [focused, setFocused] = useState(() => surface.contains(document.activeElement));
  const [menuOpen, setMenuOpen] = useState(false);
  const [interacting, setInteracting] = useState(false);
  const interaction = useRef<{ pointer: number; kind: 'move' | 'left' | 'right' | 'height'; x: number; y: number;
    left: number; top: number; width: number; height: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const presentation = forceExpanded ? 'expanded' : state.presentation;
  const minimized = !forceExpanded && state.minimized;
  const chrome = presentation === 'expanded' || focused || menuOpen || interacting;
  const compact = presentation === 'compact';
  const topDock = state.dock.startsWith('top-');
  const applyLayout = useRef<() => void>(() => {});
  const focusComposer = () => surface.querySelector<HTMLElement>('[data-codex-composer]')?.focus({ preventScroll: true });
  const collapse = () => { if (!forceExpanded) change(value => ({ ...value, presentation: 'compact' })); };
  function toggle() {
    if (forceExpanded) return;
    change(value => ({ ...value, minimized: false, presentation: value.presentation === 'compact' ? 'expanded' : 'compact' }));
  }
  function minimize() {
    menu.current?.hidePopover();
    change(value => ({ ...value, minimized: true }));
  }
  function restore() {
    change(value => ({ ...value, minimized: false }));
    requestAnimationFrame(focusComposer);
  }
  useEffect(() => { void writeAtom(stateKey(scope), state).catch(console.error); }, [scope, state]);
  useLayoutEffect(() => () => {
    for (const key of ['floatingChat', 'floatingPresentation', 'floatingMinimized', 'floatingChrome', 'floatingDock']) delete surface.dataset[key];
    for (const key of ['width', 'height', 'max-height', 'left', 'top', '--yard-floating-input-limit']) surface.style.removeProperty(key);
  }, [surface]);

  useLayoutEffect(() => {
    const container = surface.parentElement!;
    const viewport = () => {
      const box = container.getBoundingClientRect(), scale = box.width / container.offsetWidth || 1;
      return { width: container.clientWidth, height: Math.min(container.clientHeight,
        ((window.visualViewport?.height ?? innerHeight) - box.top) / scale) };
    };
    const layout = () => {
      if (interaction.current) return;
      const available = viewport(), maximumHeight = Math.max(36, available.height - 80);
      const width = minimized ? 36 : Math.min(Math.max(372, state.width), Math.max(36, available.width - 20));
      const height = minimized ? 36 : compact ? undefined : Math.min(Math.max(400, state.height), maximumHeight);
      surface.style.width = width + 'px';
      surface.style.height = height === undefined ? 'auto' : height + 'px';
      surface.style.maxHeight = maximumHeight + 'px';
      const input = surface.querySelector<HTMLElement>('[data-rich-text-layout]');
      const form = surface.querySelector<HTMLElement>('[data-codex-composer-root]');
      const composerChrome = (form?.offsetHeight ?? 0) - (input?.offsetHeight ?? 0);
      surface.style.setProperty('--yard-floating-input-limit', Math.max(24, (height ?? maximumHeight)
        - composerChrome - (chrome ? 46 : 0) - (compact ? 2 : 74)) + 'px');
      const dock = innerWidth < 640 ? 'bottom-center' : state.dock;
      const actualHeight = height ?? surface.offsetHeight;
      surface.style.left = (dock.endsWith('left') ? 10 : dock.endsWith('right') ? available.width - width - 10 : (available.width - width) / 2) + 'px';
      surface.style.top = (dock.startsWith('top') ? 64 : Math.max(64, available.height - actualHeight - 16)) + 'px';
    };
    applyLayout.current = layout;
    surface.dataset.floatingChat = '';
    surface.dataset.floatingPresentation = presentation;
    surface.dataset.floatingMinimized = String(minimized);
    surface.dataset.floatingChrome = String(chrome);
    surface.dataset.floatingDock = state.dock;
    layout();
    const observer = new ResizeObserver(layout); observer.observe(container); observer.observe(surface);
    const form = surface.querySelector<HTMLElement>('[data-codex-composer-root]'); if (form) observer.observe(form);
    window.addEventListener('resize', layout); window.visualViewport?.addEventListener('resize', layout);
    return () => {
      observer.disconnect(); window.removeEventListener('resize', layout); window.visualViewport?.removeEventListener('resize', layout);
    };
  }, [surface, state, minimized, presentation, compact, chrome]);

  useEffect(() => {
    const inside = (target: EventTarget | null) => target instanceof Node && (surface.contains(target)
      || target instanceof Element && !!target.closest('[data-composer-overlay-floating-ui], [data-floating-chat-annotation-layer]'));
    const focus = () => setFocused(true);
    const blur = (event: FocusEvent) => {
      // Focusout fires before the destination receives focus. Hiding the header
      // in that gap would swallow the click that is expanding the chat.
      if (inside(event.relatedTarget)) return;
      queueMicrotask(() => {
        if (!document.hasFocus() || inside(document.activeElement) || document.querySelector('dialog[open], :popover-open')) return;
        setFocused(false);
        if (!compact && !minimized && !interaction.current) collapse();
      });
    };
    const outside = (event: Event) => {
      if (!compact && !minimized && !interaction.current && !inside(event.target)) collapse();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing) return;
      if (interaction.current) { cancel(); event.preventDefault(); return; }
      if (compact || minimized || forceExpanded || document.querySelector('dialog[open], :popover-open')) return;
      event.preventDefault(); collapse(); focusComposer();
    };
    surface.addEventListener('focusin', focus); surface.addEventListener('focusout', blur);
    document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', escape);
    window.addEventListener('blur', cancel);
    return () => {
      surface.removeEventListener('focusin', focus); surface.removeEventListener('focusout', blur);
      document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape);
      window.removeEventListener('blur', cancel);
    };
  }, [surface, compact, minimized, forceExpanded]);

  function start(event: PointerEvent<HTMLElement>, kind: 'move' | 'left' | 'right' | 'height') {
    if (event.button !== 0 || innerWidth < 640 || minimized || interaction.current) return;
    if (kind === 'move' && event.target instanceof Element && event.target.closest('button:not([data-floating-toggle]):not([data-floating-drag-grip]), a, input, [role=menu]')) return;
    const box = surface.getBoundingClientRect(), scale = box.width / surface.offsetWidth || 1;
    interaction.current = { pointer: event.pointerId, kind, x: event.clientX / scale, y: event.clientY / scale,
      left: surface.offsetLeft, top: surface.offsetTop, width: surface.offsetWidth, height: surface.offsetHeight, moved: false };
    const capture = kind === 'move' && event.target instanceof Element ? event.target.closest('button') ?? event.currentTarget : event.currentTarget;
    capture.setPointerCapture(event.pointerId);
    if (kind !== 'move') event.preventDefault();
  }
  function move(event: PointerEvent<HTMLElement>) {
    const drag = interaction.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    const scale = surface.getBoundingClientRect().width / surface.offsetWidth || 1;
    const x = event.clientX / scale - drag.x, y = event.clientY / scale - drag.y;
    if (!drag.moved && Math.hypot(x, y) < 4) return;
    drag.moved = true; suppressClick.current = true; setInteracting(true);
    const container = surface.parentElement!, maximumWidth = container.clientWidth - 20;
    if (drag.kind === 'move') {
      surface.style.left = Math.max(10, Math.min(container.clientWidth - surface.offsetWidth - 10, drag.left + x)) + 'px';
      surface.style.top = Math.max(64, Math.min(container.clientHeight - surface.offsetHeight - 16, drag.top + y)) + 'px';
    } else if (drag.kind === 'height') {
      const height = Math.min(container.clientHeight - 80, Math.max(400, drag.height + (topDock ? y : -y)));
      surface.style.height = height + 'px';
      if (!topDock) surface.style.top = drag.top + drag.height - height + 'px';
    } else {
      const width = Math.min(maximumWidth, Math.max(372, drag.width + (drag.kind === 'left' ? -x : x)));
      surface.style.width = width + 'px';
      if (drag.kind === 'left') surface.style.left = Math.max(10, drag.left + drag.width - width) + 'px';
    }
  }
  function finish(event: PointerEvent<HTMLElement>) {
    const drag = interaction.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    interaction.current = null; setInteracting(false);
    if (!drag.moved) return;
    const container = surface.parentElement!, center = surface.offsetLeft + surface.offsetWidth / 2;
    const top = surface.offsetTop + surface.offsetHeight / 2 < container.clientHeight / 2;
    const dock: Dock = drag.kind !== 'move' ? state.dock : !top && Math.abs(center - container.clientWidth / 2) < 100 ? 'bottom-center'
      : `${top ? 'top' : 'bottom'}-${center < container.clientWidth / 2 ? 'left' : 'right'}`;
    change(value => ({ ...value, dock, width: surface.offsetWidth, height: compact ? value.height : surface.offsetHeight }));
  }
  function cancel() {
    if (!interaction.current) return;
    interaction.current = null; setInteracting(false); suppressClick.current = true; applyLayout.current();
  }
  const pointer = { onPointerMove: move, onPointerUp: finish, onPointerCancel: cancel,
    onLostPointerCapture: () => { if (interaction.current) cancel(); } };
  function resizeKey(event: ReactKeyboardEvent, edge: 'left' | 'right' | 'height') {
    const vertical = edge === 'height', current = vertical ? surface.offsetHeight : surface.offsetWidth;
    const maximum = vertical ? surface.parentElement!.clientHeight - 80 : surface.parentElement!.clientWidth - 20;
    const delta = vertical ? (event.key === 'ArrowUp' ? -10 : event.key === 'ArrowDown' ? 10 : 0) * (topDock ? 1 : -1)
      : (event.key === 'ArrowLeft' ? -10 : event.key === 'ArrowRight' ? 10 : 0) * (edge === 'left' ? -1 : 1);
    const next = event.key === 'Home' ? vertical ? 400 : 372 : event.key === 'End' ? maximum : delta ? current + delta : undefined;
    if (next === undefined) return;
    event.preventDefault();
    change(value => ({ ...value, [vertical ? 'height' : 'width']: Math.min(maximum, Math.max(vertical ? 400 : 372, next)) }));
  }
  return createPortal(<>
    <header className="yard-floating-chat-header" aria-hidden={!chrome || minimized} inert={!chrome || minimized}
      onPointerDown={event => start(event, 'move')} {...pointer} onClickCapture={event => {
        if (suppressClick.current) { suppressClick.current = false; event.preventDefault(); event.stopPropagation(); }
      }} onContextMenu={event => { event.preventDefault(); menu.current?.showPopover(); }}>
      <button type="button" data-floating-toggle="" title={title} aria-label={compact ? 'Expand floating chat' : 'Show compact floating chat'}
        aria-expanded={!compact} disabled={forceExpanded} onClick={toggle}>
        <WorkspaceIcon name="tabChat" /><span>{title}</span><ChevronDown size={13} aria-hidden />
      </button>
      <button ref={menuTrigger} type="button" data-floating-drag-grip="" aria-label="Dock Chat" title="Drag to move · Click for options" popoverTarget={menuId} aria-haspopup="menu">
        <GripHorizontal size={16} aria-hidden />
      </button>
      <button type="button" aria-label="Minimize floating chat" title="Minimize floating chat" disabled={forceExpanded} onClick={minimize}>
        <Minus size={14} aria-hidden />
      </button>
    </header>
    <button type="button" className="yard-floating-chat-restore" aria-label="Restore floating chat" title={title}
      hidden={!minimized} onClick={restore}><WorkspaceIcon name="tabChat" /></button>
    <button type="button" className="yard-floating-chat-compact-minimize" aria-label="Minimize floating chat" title="Minimize floating chat"
      hidden={!compact || chrome || minimized} onClick={minimize}><Minus size={14} aria-hidden /></button>
    <div ref={menu} id={menuId} popover="auto" role="menu" aria-label="Floating chat options" className="yard-floating-chat-menu"
      onToggle={event => {
        setMenuOpen(event.newState === 'open');
        if (event.newState !== 'open' || !menu.current || !menuTrigger.current) return;
        const box = menuTrigger.current.getBoundingClientRect(), popup = menu.current;
        popup.style.left = Math.max(8, Math.min(innerWidth - popup.offsetWidth - 8, box.right - popup.offsetWidth)) + 'px';
        popup.style.top = (box.bottom + popup.offsetHeight + 8 < innerHeight ? box.bottom + 6 : box.top - popup.offsetHeight - 6) + 'px';
      }}>
      <button type="button" role="menuitem" onClick={() => { menu.current?.hidePopover(); openMain(); }}>Open in full view</button>
      <button type="button" role="menuitem" disabled={forceExpanded} onClick={minimize}>Minimize composer</button>
    </div>
    {!minimized && (['left', 'right', ...(!compact ? ['height' as const] : [])] as const).map(edge => <div key={edge}
      className={'yard-floating-chat-resize yard-floating-chat-resize-' + edge} role="separator" tabIndex={0}
      aria-label={edge === 'height' ? 'Resize floating chat height' : 'Resize floating chat width from ' + edge}
      aria-orientation={edge === 'height' ? 'horizontal' : 'vertical'}
      aria-valuemin={edge === 'height' ? 400 : 372} aria-valuenow={edge === 'height' ? state.height : state.width}
      onKeyDown={event => resizeKey(event, edge)} onPointerDown={event => start(event, edge)} {...pointer} />)}
  </>, surface);
}
