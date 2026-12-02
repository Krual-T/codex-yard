import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { NativeTreeModel } from './native-file-tree-runtime.ts';
import { readWorkspaceDirectory, searchWorkspaceFiles, type WorkspaceEntry } from './host.ts';
import { useFileContextMenu } from './file-context-menu.tsx';
import { outputPreview, type OutputFile } from './output-types.ts';
import { canEditWorkspaceFile } from './workspace-file-edits.tsx';
import { composerReferenceMime, droppedComposerReference } from './composer-context.tsx';
import { referenceMarkup } from './composer-references.ts';
import type { DragEvent, KeyboardEvent, MouseEvent } from 'react';

declare const __yardFileTreeUrl: string;

// Match BaseFileTree's main-surface overrides. The model owns the original
// shadow DOM, icon set, keyboard navigation, selection and virtual scrolling.
const treeStyle = `
  :host {
    --trees-bg-override: var(--color-surface);
    --trees-bg-muted-override: var(--color-background-primary-ghost-hover);
    --trees-border-color-override: var(--color-border);
    --trees-fg-override: var(--color-text);
    --trees-font-size-override: 13px;
    --trees-focus-ring-color-override: var(--color-ring);
    --trees-item-padding-x-override: 3px;
    --trees-item-margin-x-override: 0px;
    --trees-level-gap-override: 0px;
    --trees-padding-inline-override: 0px;
    --trees-scrollbar-gutter-override: 0px;
    --trees-scrollbar-gutter-measured: 0px;
    --trees-selected-bg-override: var(--color-background-primary-soft-active);
    --trees-selected-fg-override: var(--color-text-emphasis);
    --trees-item-row-gap-override: 5px;
  }
  [data-item-section='spacing']:not(:empty) { margin-right: calc((1px - var(--trees-icon-width)) / 4); }
  [data-item-section='spacing-item'] + [data-item-section='spacing-item'] { margin-left: calc(var(--trees-item-row-gap) + (var(--trees-icon-width) - 1px) / 4); }
  [data-item-type='file'] > [data-item-section='spacing']:not(:empty) { margin-right: 0; }
  [data-file-tree-sticky-overlay-content='true'], [data-file-tree-sticky-row='true'] { background-color: var(--color-surface); }
  [data-file-tree-virtualized-scroll='true'] { scrollbar-gutter: auto; }
  [role='treeitem'], [role='treeitem'] * { cursor: var(--cursor-interaction, pointer) !important; }
  [data-item-type='file'][data-item-path$='/']:has([data-item-section='content']:empty) { display: none; }
  [data-truncate-content='visible'] { white-space: pre; }
  [data-item-flattened-subitems], [data-truncate-group-container='middle'] { min-width: max-content; }
  @container measure (height <= calc(1lh + 1px)) { [data-truncate-marker] { opacity: 0; } }
`;

export function workspaceRelativePath(root: string, path: string) {
  const prefix = root.replace(/\/+$/, '') + '/';
  const relative = path.startsWith(prefix) ? path.slice(prefix.length) : path;
  if (relative.split('/').some(part => !part || part === '.' || part === '..') || relative.includes('\0')) return;
  return relative;
}

function parentFolders(path?: string) {
  return path?.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/')) ?? [];
}

function NativeFileTree({ paths, selectedPath, revealFolders, onOpen, onExpand, onDirectory, onFileMenu, onReferenceDrag }: {
  paths: readonly string[]; selectedPath?: string; revealFolders: readonly string[];
  onOpen(path: string): boolean | void | Promise<boolean | void>; onExpand(paths: string[]): void; onDirectory(path: string): void;
  onFileMenu(event: MouseEvent | KeyboardEvent, path: string, row: HTMLElement): void;
  onReferenceDrag(event: DragEvent, path: string, directory: boolean): void;
}) {
  const container = useRef<HTMLDivElement>(null), model = useRef<NativeTreeModel>(undefined);
  const latest = useRef({ paths, selectedPath, onOpen, onExpand, onDirectory });
  const expanded = useRef<readonly string[]>(revealFolders);
  const [ready, setReady] = useState(false), [error, setError] = useState(false), [attempt, setAttempt] = useState(0);
  useLayoutEffect(() => { latest.current = { paths, selectedPath, onOpen, onExpand, onDirectory }; });
  useEffect(() => {
    let active = true, tree: NativeTreeModel | undefined, unsubscribe: (() => void) | undefined;
    const target = container.current!;
    setError(false);
    void (import(__yardFileTreeUrl) as Promise<typeof import('./native-file-tree-runtime.ts')>).then(runtime => {
      if (!active) return;
      tree = new runtime.FileTree({ paths: latest.current.paths, initialExpandedPaths: expanded.current,
        initialSelectedPaths: latest.current.selectedPath ? [latest.current.selectedPath] : undefined,
        icons: runtime.icons, itemHeight: 28, stickyFolders: true, search: false, unsafeCSS: treeStyle,
        onSelectionChange: selection => {
          const path = selection[0];
          if (!path || !tree) return;
          if (tree.getItem(path)?.isDirectory()) latest.current.onDirectory(path);
          else if (path !== latest.current.selectedPath) void Promise.resolve(latest.current.onOpen(path)).then(opened => {
            if (opened === false && tree) {
              tree.getItem(path)?.deselect();
              if (latest.current.selectedPath) tree.getItem(latest.current.selectedPath)?.select();
            }
          });
        } });
      model.current = tree;
      unsubscribe = tree.subscribe(() => {
        const folders = latest.current.paths.filter(path => path.endsWith('/') && tree?.getItem(path.slice(0, -1))?.isExpanded()).map(path => path.slice(0, -1));
        if (folders.length === expanded.current.length && folders.every((path, index) => path === expanded.current[index])) return;
        const opened = [...folders].reverse().find(path => !expanded.current.includes(path));
        expanded.current = folders;
        latest.current.onExpand(folders);
        if (opened) latest.current.onDirectory(opened);
      });
      tree.render({ containerWrapper: target });
      setReady(true);
    }).catch(error => { console.error('File tree failed to load', error); if (active) setError(true); });
    return () => { active = false; model.current = undefined; unsubscribe?.(); tree?.cleanUp(); target.replaceChildren(); };
  }, [attempt]);
  useEffect(() => {
    if (!ready || !model.current) return;
    expanded.current = [...new Set([...expanded.current, ...revealFolders])];
    model.current.resetPaths(paths, { initialExpandedPaths: expanded.current });
  }, [paths, revealFolders, ready]);
  useEffect(() => {
    const tree = model.current;
    if (!ready || !tree) return;
    for (const path of tree.getSelectedPaths()) if (path !== selectedPath) tree.getItem(path)?.deselect();
    if (selectedPath && tree.getItem(selectedPath)) {
      tree.getItem(selectedPath)?.select();
      tree.scrollToPath(selectedPath, { offset: 'nearest' });
    }
  }, [selectedPath, paths, ready]);
  function context(event: MouseEvent | KeyboardEvent) {
    if ('key' in event && event.key !== 'F2' && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    const row = event.nativeEvent.composedPath().find((element): element is HTMLElement =>
      element instanceof HTMLElement && element.matches('[role="treeitem"][data-item-type="file"][data-item-path]'));
    if (row?.dataset.itemPath) onFileMenu(event, row.dataset.itemPath, row);
  }
  const dragRow = (event: { nativeEvent: Event }) => event.nativeEvent.composedPath().find((element): element is HTMLElement =>
    element instanceof HTMLElement && element.matches('[role="treeitem"][data-item-path]'));
  return <div className="yard-file-tree-surface" onContextMenu={context} onKeyDown={context}
    onPointerDownCapture={event => { const row = dragRow(event); if (row) row.draggable = true; }}
    onDragStartCapture={event => {
      const row = dragRow(event);
      if (row?.dataset.itemPath) onReferenceDrag(event, row.dataset.itemPath, row.dataset.itemType !== 'file');
    }}>
    {!ready && !error && <p role="status">Loading…</p>}
    {error && <p role="alert">Could not load file tree. <button type="button" onClick={() => { setReady(false); setAttempt(value => value + 1); }}>Retry</button></p>}
    <div ref={container} className="yard-native-file-tree" />
  </div>;
}

export function WorkspaceFileTree({ root, hostId, query, activePath, openFile, selectDirectory, editFile, renameFile, renamed }: {
  root: string; hostId: string; query: string; activePath?: string;
  openFile(entry: WorkspaceEntry): boolean | void | Promise<boolean | void>; selectDirectory(path: string): void;
  editFile?(file: OutputFile): void; renameFile?(file: OutputFile): void;
  renamed?: { from: string; file: OutputFile };
}) {
  const fileMenu = useFileContextMenu();
  const [directories, setDirectories] = useState<Record<string, WorkspaceEntry[]>>({});
  const [expanded, setExpanded] = useState<string[]>([]);
  const [failures, setFailures] = useState<Record<string, string>>({});
  const pending = useRef(new Set<string>()), mounted = useRef(true);
  const [token] = useState(() => crypto.randomUUID());
  const [search, setSearch] = useState<{ query: string; entries?: WorkspaceEntry[]; error?: string }>();
  const selectedPath = activePath ? workspaceRelativePath(root, activePath) : undefined;
  const parents = useMemo(() => parentFolders(selectedPath), [selectedPath]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    for (const directory of new Set(['', ...expanded, ...parents])) {
      if (directories[directory] || pending.current.has(directory) || failures[directory]) continue;
      pending.current.add(directory);
      void readWorkspaceDirectory(root, directory, hostId).then(result => {
        if (mounted.current) setDirectories(value => ({ ...value, [directory]: result.entries.flatMap(entry => {
          const path = workspaceRelativePath(root, entry.path);
          return path ? [{ ...entry, path }] : [];
        }) }));
      }, error => {
        if (mounted.current) setFailures(value => ({ ...value, [directory]: error instanceof Error ? error.message : String(error) }));
      }).finally(() => pending.current.delete(directory));
    }
  }, [root, hostId, directories, expanded, parents, failures]);
  useEffect(() => {
    if (!query) return;
    let active = true;
    void searchWorkspaceFiles(root, query, token, hostId).then(result => {
      if (active) setSearch({ query, entries: result.files.flatMap(file => {
        const path = file.root === root && workspaceRelativePath(root, file.path);
        return path && (file.match_type === 'file' || file.match_type === 'directory')
          ? [{ name: path.split('/').at(-1)!, path, type: file.match_type }] : [];
      }) });
    }, error => { if (active) setSearch({ query, error: error instanceof Error ? error.message : String(error) }); });
    return () => { active = false; };
  }, [query, token, root, hostId, renamed]);
  useEffect(() => {
    if (!renamed) return;
    const from = workspaceRelativePath(root, renamed.from), to = workspaceRelativePath(root, renamed.file.path);
    if (!from || !to) return;
    const directory = from.slice(0, Math.max(0, from.lastIndexOf('/')));
    setDirectories(value => {
      if (!value[directory]) return value;
      const entries = value[directory].flatMap(entry => entry.path !== from ? [entry] : renamed.file.name.startsWith('.') ? []
        : [{ ...entry, name: renamed.file.name, path: to }]);
      entries.sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1);
      return { ...value, [directory]: entries };
    });
  }, [renamed, root]);
  const entries = useMemo(() => query ? search?.query === query ? search.entries ?? [] : [] : Object.values(directories).flat(), [query, search, directories]);
  const paths = useMemo(() => [...new Set(entries.map(entry => entry.path + (entry.type === 'directory' ? '/' : '')))], [entries]);
  const revealFolders = useMemo(() => query ? [...new Set(entries.flatMap(entry => parentFolders(entry.path)))] : parents, [query, entries, parents]);
  const loading = query ? search?.query !== query : !directories[''] && !failures[''];
  const entryFor = (path: string): WorkspaceEntry => entries.find(entry => entry.path === path) ?? { path, name: path.split('/').at(-1)!, type: 'file' };
  return <>
    {loading && <p role="status">Loading…</p>}
    {query && search?.query === query && search.error && <p role="alert">{search.error}</p>}
    {Object.entries(failures).map(([directory, message]) => <p role="alert" key={directory}>{message} <button type="button" onClick={() => setFailures(value => {
      const next = { ...value }; delete next[directory]; return next;
    })}>Retry {directory || root.split('/').at(-1)}</button></p>)}
    {!loading && !paths.length && <p role="status">{query ? 'No matching files' : 'Empty folder'}</p>}
    <NativeFileTree paths={paths} selectedPath={selectedPath} revealFolders={revealFolders} onExpand={setExpanded}
      onReferenceDrag={(event, path, directory) => {
        const relative = workspaceRelativePath(root, path.replace(/\/$/, ''));
        if (!relative) { event.preventDefault(); return; }
        const reference = { kind: directory ? 'directory' as const : 'file' as const,
          label: relative.split('/').at(-1)!, path: root.replace(/\/+$/, '') + '/' + relative + (directory ? '/' : ''), hostId };
        event.dataTransfer.setData(composerReferenceMime, droppedComposerReference(reference, hostId));
        event.dataTransfer.setData('text/plain', referenceMarkup(reference));
        event.dataTransfer.effectAllowed = 'copy';
        event.stopPropagation();
      }}
      onDirectory={selectDirectory} onOpen={path => openFile(entryFor(path))} onFileMenu={(event, path, row) => {
        const relative = workspaceRelativePath(root, path);
        if (!relative) return;
        const entry = entryFor(relative);
        const file = { name: entry.name, path: root.replace(/\/+$/, '') + '/' + relative, preview: outputPreview(entry.name) };
        if ('key' in event && event.key === 'F2') {
          if (renameFile && !entry.isSymlink) { event.preventDefault(); event.stopPropagation(); renameFile(file); }
          return;
        }
        fileMenu(event, { hostId, file, open: () => openFile(entry),
          edit: editFile && !entry.isSymlink && canEditWorkspaceFile(file) ? () => editFile(file) : undefined,
          rename: renameFile && !entry.isSymlink ? () => renameFile(file) : undefined }, row);
      }} />
  </>;
}
