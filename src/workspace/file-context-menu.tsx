import { ClipboardCopy, Copy, File, FolderOpen, MessageSquarePlus, Pencil, Save, TextCursorInput } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { writeClipboardText } from '../native/browser-clipboard.ts';
import { previewLimit } from '../native/file-limits.ts';
import { menuKeys, ToolMenuItem } from './new-tab-tools.tsx';
import { outputFileUrl, type OutputFile } from './output-types.ts';
import { useComposerContext } from './composer-context.tsx';
import './file-context-menu.css';

type FileActions = { file: OutputFile; hostId: string; open(): void; reveal?(): void; edit?(): void; rename?(): void;
  addToChat?(): void; addSelection?(): void };
type MenuTarget = FileActions & { trigger: HTMLElement; x: number; y: number; keyboard: boolean };
const FileMenu = createContext<((target: MenuTarget) => void) | undefined>(undefined);

export function useFileContextMenu() {
  const show = useContext(FileMenu);
  const composer = useComposerContext();
  return (event: MouseEvent | KeyboardEvent, actions: FileActions, anchor = event.currentTarget) => {
    const keyboard = 'key' in event;
    if (!show || !actions.file.path.startsWith('/') || actions.file.url || !(anchor instanceof HTMLElement) ||
        keyboard && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    event.stopPropagation();
    const bounds = anchor.getBoundingClientRect();
    const insertReference = composer?.hostId === actions.hostId ? composer.insertReference : undefined;
    const addToChat = actions.addToChat ?? (insertReference ? () => insertReference({ kind: 'file', label: actions.file.name,
      path: actions.file.path, hostId: actions.hostId }) : undefined);
    show({ ...actions, addToChat, trigger: anchor, keyboard, x: keyboard ? bounds.left : event.clientX,
      y: keyboard ? bounds.bottom : event.clientY });
  };
}

export function FileContextMenuProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<MenuTarget>();
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const menu = useRef<HTMLDivElement>(null);
  const open = useCallback((value: MenuTarget) => { setTarget(value); setNotice(undefined); }, []);
  const restore = () => target?.trigger.focus({ preventScroll: true });
  useLayoutEffect(() => {
    if (!target || !menu.current) return;
    const surface = menu.current;
    if (!surface.matches(':popover-open')) surface.showPopover();
    const { width, height } = surface.getBoundingClientRect();
    surface.style.left = Math.max(4, Math.min(target.x, innerWidth - width - 4)) + 'px';
    surface.style.top = Math.max(4, Math.min(target.y, innerHeight - height - 4)) + 'px';
    if (target.keyboard) surface.querySelector('button')?.focus({ preventScroll: true });
    else surface.focus({ preventScroll: true });
  }, [target]);
  useEffect(() => {
    if (!target) return;
    const close = () => { if (menu.current?.matches(':popover-open')) menu.current.hidePopover(); };
    const outside = (event: PointerEvent) => { if (menu.current && !event.composedPath().includes(menu.current)) close(); };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', close);
    return () => { document.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', close); };
  }, [target]);
  useEffect(() => {
    if (!notice?.error) return;
    const timer = setTimeout(() => setNotice(undefined), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  function copy(operation: () => Promise<void>) {
    void operation().then(() => setNotice({ text: 'Copied' }), error => {
      setNotice({ text: error instanceof Error ? error.message : 'Could not copy the file.', error: true });
    });
  }
  return <FileMenu value={open}>{children}
    <div ref={menu} role="menu" aria-label="File actions" tabIndex={-1} popover="manual" className="yard-file-context-menu"
      onToggle={event => {
        if (event.newState !== 'closed' || event.currentTarget.matches(':popover-open')) return;
        if (document.activeElement === document.body || event.currentTarget.contains(document.activeElement)) restore();
        setTarget(undefined);
      }}
      onContextMenu={event => event.preventDefault()}
      onKeyDown={event => {
        if (event.key === 'Escape' || event.key === 'Tab') {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
          event.currentTarget.hidePopover();
          restore();
        } else menuKeys(event);
      }}>
      {target && <>
        {target.addSelection && <ToolMenuItem onSelect={target.addSelection}><MessageSquarePlus size={16} aria-hidden="true" />Add selection to chat</ToolMenuItem>}
        {target.addToChat && <ToolMenuItem onSelect={target.addToChat}><MessageSquarePlus size={16} aria-hidden="true" />Add to chat</ToolMenuItem>}
        <ToolMenuItem onSelect={target.open}><File size={16} aria-hidden="true" />Open file</ToolMenuItem>
        {target.edit && <ToolMenuItem onSelect={target.edit}><Pencil size={16} aria-hidden="true" />Edit file</ToolMenuItem>}
        {target.rename && <ToolMenuItem onSelect={target.rename}><TextCursorInput size={16} aria-hidden="true" />Rename…</ToolMenuItem>}
        <ToolMenuItem onSelect={() => {
          const link = document.createElement('a');
          link.href = outputFileUrl(target.file, 'download', target.hostId);
          link.download = target.file.name;
          link.click();
        }}><Save size={16} aria-hidden="true" />Save as…</ToolMenuItem>
        <ToolMenuItem onSelect={() => copy(() => writeClipboardText(target.file.path))}><Copy size={16} aria-hidden="true" />Copy path</ToolMenuItem>
        {(target.file.preview === 'text' || target.file.preview === 'html') && <ToolMenuItem onSelect={() => copy(async () => {
          const response = await fetch(outputFileUrl(target.file, 'content', target.hostId, previewLimit));
          if (response.status === 413) throw new Error('File is too large to copy. Use Save as… instead.');
          if (!response.ok) throw new Error('Could not read the file.');
          await writeClipboardText(await response.text());
        })}><ClipboardCopy size={16} aria-hidden="true" />Copy file contents</ToolMenuItem>}
        {target.reveal && <ToolMenuItem onSelect={target.reveal}><FolderOpen size={16} aria-hidden="true" />Reveal in file tree</ToolMenuItem>}
      </>}
    </div>
    {notice && <div role={notice.error ? 'alert' : 'status'} className={notice.error ? 'yard-file-context-error' : 'sr-only'}>{notice.text}</div>}
  </FileMenu>;
}
