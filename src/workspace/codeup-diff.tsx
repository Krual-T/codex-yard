import { ChevronRight, Columns2, FileDiff, Folder, PanelLeft, Rows2, Search } from 'lucide-react';
import { memo, useId, useMemo, useState } from 'react';
import type { CodeupChangeFile, CodeupComparison } from '../../lib/codeup.ts';
import { readPatches } from './turn-changes.ts';
import { PatchLines } from './turn-changes-view.tsx';

export function ComparisonNotice({ error }: { error?: CodeupComparison['compareError'] }) {
  if (!error) return null;
  return <p className="yard-codeup-pr-notice" role="status">{error === 'permission'
    ? 'Commits and line changes require Codeup’s read-only Code Comparison permission.'
    : 'Codeup did not provide commits or line changes for this comparison.'}</p>;
}

function LineCounts({ additions, deletions }: { additions?: number; deletions?: number }) {
  if (additions === undefined && deletions === undefined) return null;
  return <span className="yard-codeup-pr-counts">
    {additions !== undefined && <span className="yard-source-diff-added" aria-label={additions + ' additions'}>+{additions}</span>}
    {deletions !== undefined && <span className="yard-source-diff-removed" aria-label={deletions + ' deletions'}>−{deletions}</span>}
  </span>;
}

type FileNode = { name: string; index: number; file: CodeupChangeFile };
type Directory = { directories: Map<string, Directory>; files: FileNode[] };
function fileTree(files: CodeupChangeFile[], filter: string) {
  const directory = (): Directory => ({ directories: new Map(), files: [] });
  const root = directory(), match = filter.trim().toLowerCase();
  files.forEach((file, index) => {
    if (match && ![file.path, file.previousPath].some(path => path?.toLowerCase().includes(match))) return;
    const parts = file.path.split('/');
    const name = parts.pop() || file.path;
    let parent = root;
    for (const part of parts) {
      let child = parent.directories.get(part);
      if (!child) { child = directory(); parent.directories.set(part, child); }
      parent = child;
    }
    parent.files.push({ name, index, file });
  });
  return root;
}

const kinds = { added: 'Added', deleted: 'Deleted', renamed: 'Renamed', modified: 'Modified' };

function Tree({ tree, jump }: { tree: Directory; jump(index: number): void }) {
  return <ul>{[...tree.directories].map(([name, child]) => {
    let path = name, folder = child;
    while (!folder.files.length && folder.directories.size === 1) {
      const [nextName, next] = [...folder.directories][0]!;
      path += '/' + nextName;
      folder = next;
    }
    return <li key={name}><details open><summary title={path}><ChevronRight size={12} aria-hidden="true" />
      <Folder size={15} aria-hidden="true" /><span>{path}</span></summary><Tree tree={folder} jump={jump} /></details></li>;
  })}{tree.files.map(({ file, name, index }) =>
    <li key={index}><button type="button" title={file.path} data-file-kind={file.kind} onClick={() => jump(index)}
      aria-label={file.path}>
      <FileDiff size={15} aria-hidden="true" /><span>{name}</span>
    </button></li>)}</ul>;
}

const FileDiffBody = memo(function FileDiffBody({ file, split }: { file: CodeupChangeFile; split: boolean }) {
  const patches = useMemo(() => file.patch ? readPatches(file.patch).filter(patch => patch.hunks.length) : [], [file.patch]);
  return patches.length ? patches.map((patch, index) => <PatchLines key={index} patch={patch} split={split} wrap />) :
    <p className="yard-source-diff-empty">{file.binary ? 'Binary file changed' :
      file.additions === 0 && file.deletions === 0 ? 'No line changes' : 'Line changes are not available for this file.'}</p>;
});

export function ReviewDiff({ data }: { data: CodeupComparison }) {
  const [split, setSplit] = useState(false);
  const [treeShown, showTree] = useState(true);
  const [filter, setFilter] = useState('');
  const [folded, setFolded] = useState<ReadonlySet<number>>(new Set());
  const uid = useId();
  const contents = data.comparison;
  const files = contents?.files;
  const tree = useMemo(() => fileTree(files ?? [], filter), [files, filter]);
  function jump(index: number) {
    setFolded(previous => { const next = new Set(previous); next.delete(index); return next; });
    const target = document.getElementById(uid + '-file-' + index);
    target?.scrollIntoView({ block: 'start', inline: 'nearest' });
    target?.focus({ preventScroll: true });
  }
  if (!contents) return <p className="yard-page-muted">No comparison available for this request.</p>;
  if (!contents.files.length) return <p className="yard-page-muted">No file changes to display.</p>;
  return <>
    <ComparisonNotice error={data.compareError} />
    <div className="yard-codeup-pr-diff-toolbar">
      <button type="button" title={treeShown ? 'Hide file tree' : 'Show file tree'} aria-label="File tree"
        aria-expanded={treeShown} aria-controls={uid + '-tree'} onClick={() => showTree(!treeShown)}><PanelLeft size={16} aria-hidden="true" /></button>
      <span className="yard-codeup-pr-diff-summary">{contents.total} {contents.total === 1 ? 'file changed' : 'files changed'}</span>
      <LineCounts additions={contents.additions} deletions={contents.deletions} />
      <div className="yard-page-segments" role="group" aria-label="Diff view">
        <button type="button" aria-pressed={!split} onClick={() => setSplit(false)}><Rows2 size={14} aria-hidden="true" /> Unified</button>
        <button type="button" aria-pressed={split} onClick={() => setSplit(true)}><Columns2 size={14} aria-hidden="true" /> Split</button>
      </div>
    </div>
    <div className="yard-codeup-pr-diff" data-tree={treeShown}>
      <nav className="yard-codeup-pr-tree" id={uid + '-tree'} aria-label="Changed files" hidden={!treeShown}>
        <label><Search size={15} aria-hidden="true" /><input type="search" placeholder="Filter changed files"
          aria-label="Filter changed files" value={filter} onChange={event => setFilter(event.target.value)} /></label>
        {tree.files.length || tree.directories.size ? <Tree tree={tree} jump={jump} /> : <p>No matching files.</p>}
      </nav>
      <div className="yard-codeup-pr-diff-files">
        {contents.files.map((file, index) => {
          const path = file.previousPath ? file.previousPath + ' → ' + file.path : file.path;
          const expanded = !folded.has(index);
          const id = uid + '-file-' + index;
          return <section className="yard-codeup-pr-file" aria-label={file.path} key={file.path + ':' + index}>
            <button id={id} type="button" aria-expanded={expanded} aria-controls={id + '-diff'} title={path}
              onClick={() => setFolded(previous => { const next = new Set(previous); if (!next.delete(index)) next.add(index); return next; })}>
              <ChevronRight size={15} aria-hidden="true" /><code>{path}</code>
              {file.kind !== 'modified' && <small>{kinds[file.kind]}</small>}
              <LineCounts additions={file.additions} deletions={file.deletions} />
            </button>
            <div id={id + '-diff'} hidden={!expanded}>{expanded && <FileDiffBody file={file} split={split} />}</div>
          </section>;
        })}
        {contents.total > contents.files.length && <p className="yard-page-muted">Showing {contents.files.length} of {contents.total} files.</p>}
      </div>
    </div>
  </>;
}
