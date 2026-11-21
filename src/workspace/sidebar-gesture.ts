import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

const narrow = matchMedia('(max-width: 767px)');
const subscribe = (changed: () => void) => {
  narrow.addEventListener('change', changed);
  return () => narrow.removeEventListener('change', changed);
};
const isNarrow = () => narrow.matches;

/** Keep touch movement outside React; only the settled open state is committed. */
export function useSidebarGesture(open: boolean, setOpen: (open: boolean) => void) {
  const frame = useRef<HTMLDivElement>(null);
  const mobile = useSyncExternalStore(subscribe, isNarrow);
  const opened = useRef(open);
  const cancel = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    opened.current = open;
    cancel.current();
    const root = frame.current;
    if (!root || !mobile) return;
    const focused = document.activeElement;
    if (focused && (open ? root.querySelector('.yard-source-workspace') : root.querySelector('.yard-source-sidebar'))?.contains(focused)) {
      root.querySelector<HTMLElement>('[data-app-shell-sidebar-trigger]')?.focus({ preventScroll: true });
    }
  }, [open, mobile]);

  useEffect(() => {
    const root = frame.current;
    if (!root || !mobile) return;
    let drag: { id: number; x: number; y: number; width: number; scale: number; start: number; offset: number;
      lastX: number; lastAt: number; velocity: number; moving: boolean } | undefined;
    let suppressClick = false;
    const reset = () => {
      drag = undefined;
      root.removeAttribute('data-yard-sidebar-dragging');
      root.style.removeProperty('--yard-sidebar-offset');
    };
    cancel.current = reset;

    const start = (event: TouchEvent) => {
      suppressClick = false;
      reset();
      const selection = window.getSelection();
      if (event.touches.length !== 1 || (selection && !selection.isCollapsed)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target || target.closest('input, textarea, select, [contenteditable="true"], [role="slider"], [role="separator"], dialog, [popover]:popover-open')) return;
      // Leave native horizontal scrolling (code, tables, carousels) available.
      for (let node: Element | null = target; node && node !== root; node = node.parentElement) {
        if (node.scrollWidth > node.clientWidth + 1 && /^(auto|scroll)$/.test(getComputedStyle(node).overflowX)) return;
      }
      const sidebar = root.querySelector<HTMLElement>('.yard-source-sidebar');
      if (!sidebar) return;
      const touch = event.touches[0]!;
      const scale = root.getBoundingClientRect().width / root.offsetWidth || 1;
      const width = sidebar.getBoundingClientRect().width / scale;
      const workspace = root.querySelector<HTMLElement>('.yard-source-workspace:not([hidden])');
      const offset = workspace ? (workspace.getBoundingClientRect().left - root.getBoundingClientRect().left) / scale : opened.current ? width : 0;
      drag = { id: touch.identifier, x: touch.clientX, y: touch.clientY, width, scale,
        start: offset, offset,
        lastX: touch.clientX, lastAt: event.timeStamp, velocity: 0, moving: false };
    };
    const move = (event: TouchEvent) => {
      if (!drag) return;
      if (event.touches.length !== 1) { reset(); return; }
      const touch = Array.from(event.touches).find(touch => touch.identifier === drag!.id);
      if (!touch) return;
      const dx = (touch.clientX - drag.x) / drag.scale;
      const dy = (touch.clientY - drag.y) / drag.scale;
      if (!drag.moving) {
        if (window.getSelection()?.isCollapsed === false) { reset(); return; }
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
        if (Math.abs(dx) < Math.abs(dy) * 1.25 || (drag.start < .5 && dx <= 0) || (drag.start > drag.width - .5 && dx >= 0)) { reset(); return; }
        drag.moving = true;
        root.setAttribute('data-yard-sidebar-dragging', '');
      }
      if (!event.cancelable) { reset(); return; }
      event.preventDefault();
      const elapsed = event.timeStamp - drag.lastAt;
      if (elapsed > 0) drag.velocity = (touch.clientX - drag.lastX) / drag.scale / elapsed;
      drag.lastX = touch.clientX;
      drag.lastAt = event.timeStamp;
      drag.offset = Math.max(0, Math.min(drag.width, drag.start + dx));
      root.style.setProperty('--yard-sidebar-offset', drag.offset + 'px');
    };
    const finish = (event: TouchEvent) => {
      if (!drag) return;
      if (event.type === 'touchcancel') { reset(); return; }
      if (!drag.moving) { reset(); return; }
      const velocity = event.timeStamp - drag.lastAt < 100 ? drag.velocity : 0;
      const travelled = drag.offset - drag.start;
      const next = Math.abs(velocity) > .45 && Math.abs(travelled) > 16 ? velocity > 0
        : Math.abs(travelled) > drag.width * .3 ? travelled > 0 : opened.current;
      suppressClick = true;
      reset();
      // React commits before the next paint; the CSS transition starts at the
      // last finger position and finishes at the new state (or returns home).
      setOpen(next);
    };
    const click = (event: MouseEvent) => {
      if (!suppressClick || event.detail === 0) return;
      suppressClick = false;
      event.preventDefault(); event.stopPropagation();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && opened.current && !document.querySelector(':modal, :popover-open')) {
        reset(); setOpen(false);
      }
    };
    root.addEventListener('touchstart', start, { passive: true });
    root.addEventListener('touchmove', move, { passive: false });
    root.addEventListener('touchend', finish, { passive: true });
    root.addEventListener('touchcancel', finish, { passive: true });
    root.addEventListener('click', click, true);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', reset);
    return () => {
      reset();
      root.removeEventListener('touchstart', start);
      root.removeEventListener('touchmove', move);
      root.removeEventListener('touchend', finish);
      root.removeEventListener('touchcancel', finish);
      root.removeEventListener('click', click, true);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', reset);
    };
  }, [mobile, setOpen]);

  return { frame, mobile };
}
