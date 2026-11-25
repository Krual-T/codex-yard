import { useId, useLayoutEffect, useRef, useState } from 'react';
import { outputPreview, type OutputFile } from './output-types.ts';
import { WorkspaceFileTree, workspaceRelativePath } from './workspace-file-tree.tsx';
import { WorkspaceIcon } from './workspace-icon.tsx';

export function FilePathBreadcrumb({ root, file, hostId, openFile }: {
  root: string; file: OutputFile; hostId: string; openFile(file: OutputFile): void;
}) {
  const relative = workspaceRelativePath(root, file.path);
  const base = (relative ? root : file.path.slice(0, file.path.lastIndexOf('/')) || '/').replace(/\/+$/, '');
  const parts = relative?.split('/') ?? [file.name];
  const crumbs = [{ label: base.split('/').at(-1) || '/', path: base || '/', directory: base || '/' },
    ...parts.map((label, index) => ({ label, path: base + '/' + parts.slice(0, index + 1).join('/'),
      directory: base + (index < parts.length - 1 ? '/' + parts.slice(0, index + 1).join('/') :
        parts.length > 1 ? '/' + parts.slice(0, -1).join('/') : '') }))];
  const id = useId(), panel = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<{ path: string; directory: string; trigger: HTMLButtonElement }>();
  useLayoutEffect(() => {
    const surface = panel.current;
    if (!surface || !opened) return;
    if (!surface.matches(':popover-open')) surface.showPopover();
    const anchor = opened.trigger.getBoundingClientRect(), box = surface.getBoundingClientRect();
    surface.style.left = Math.max(8, Math.min(anchor.left, innerWidth - box.width - 8)) + 'px';
    surface.style.top = Math.max(8, Math.min(anchor.bottom + 4, innerHeight - box.height - 8)) + 'px';
    surface.focus({ preventScroll: true });
  }, [opened]);
  return <>
    <nav aria-label="File path" className="yard-file-path" title={file.path}>
      <ol>{crumbs.map((crumb, index) => <li key={crumb.path}>
        <button type="button" aria-current={index === crumbs.length - 1 ? 'page' : undefined}
          aria-haspopup="dialog" aria-expanded={opened?.path === crumb.path} aria-controls={id} title={crumb.path}
          onClick={event => {
            if (opened?.path === crumb.path) panel.current?.hidePopover();
            else setOpened({ ...crumb, trigger: event.currentTarget });
          }}>{crumb.label}</button>
        {index < crumbs.length - 1 && <WorkspaceIcon name="toolChevron" size={12} />}
      </li>)}</ol>
    </nav>
    <div ref={panel} id={id} popover="auto" role="dialog" aria-label="Browse folder" tabIndex={-1}
      className="yard-file-path-picker" onToggle={event => {
        if (event.target !== event.currentTarget || event.newState !== 'closed') return;
        if (event.currentTarget.contains(document.activeElement) || document.activeElement === document.body) opened?.trigger.focus({ preventScroll: true });
        setOpened(undefined);
      }} onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); panel.current?.hidePopover(); }
      }}>
      {opened && <WorkspaceFileTree key={opened.directory} root={opened.directory} hostId={hostId} query="" activePath={file.path}
        selectDirectory={() => {}} openFile={entry => {
          panel.current?.hidePopover();
          openFile({ path: opened.directory.replace(/\/+$/, '') + '/' + entry.path, name: entry.name, preview: outputPreview(entry.name) });
        }} />}
    </div>
  </>;
}
