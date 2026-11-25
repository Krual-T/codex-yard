import { BookmarkCheck, ChevronRight, Folder, FolderOpen, Network, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { readWorkspaceDirectory, type WorkspaceEntry } from './host.ts';
import { networkScopeDirectory } from './document-network-model.ts';

export default function NetworkScopePicker({ root, hostId, initialDirectory, savedDirectory, apply, clear, cancel }: {
  root: string; hostId: string; initialDirectory: string; savedDirectory?: string;
  apply(directory: string, remember: boolean): Promise<void>; clear(): Promise<void>; cancel?: () => void;
}) {
  const [directory, setDirectory] = useState(networkScopeDirectory(initialDirectory) ?? '');
  const [remember, setRemember] = useState(true), [pending, setPending] = useState(false);
  const [attempt, setAttempt] = useState(0), [fault, setFault] = useState<string>();
  const [loaded, setLoaded] = useState<{ directory: string; entries: WorkspaceEntry[]; error?: string }>();
  const result = loaded?.directory === directory ? loaded : undefined;
  const projectName = root.split('/').filter(Boolean).at(-1) || '/';
  useEffect(() => {
    let live = true;
    void readWorkspaceDirectory(root, directory, hostId).then(value => {
      if (live) setLoaded({ directory, entries: value.entries.filter(entry => entry.type === 'directory' && !entry.isSymlink &&
        !entry.name.startsWith('.') && networkScopeDirectory(entry.path) !== undefined).sort((a, b) => a.name.localeCompare(b.name)) });
    }, (error: unknown) => {
      if (live) setLoaded({ directory, entries: [], error: error instanceof Error ? error.message : String(error) });
    });
    return () => { live = false; };
  }, [root, directory, hostId, attempt]);
  async function perform(operation: () => Promise<void>) {
    setFault(undefined); setPending(true);
    try { await operation(); }
    catch (error) { setFault(error instanceof Error ? error.message : String(error)); }
    finally { setPending(false); }
  }
  const crumbs = directory.split('/').filter(Boolean);
  return <form className="yard-network-scope" aria-label="选择文档范围" onSubmit={event => {
    event.preventDefault(); if (!pending) void perform(() => apply(directory, remember));
  }}>
    <header><Network size={25} strokeWidth={1.4} aria-hidden="true" /><h2>选择文档范围</h2>
      <p>选择整个项目，或进入一个包含 Markdown 的文件夹。</p></header>
    <div className="yard-network-scope-browser">
      <nav aria-label="文档范围路径">
        <button type="button" disabled={pending} onClick={() => setDirectory('')} title={root}><Folder size={14} />{projectName}</button>
        {crumbs.map((part, index) => <span key={index}><ChevronRight size={12} aria-hidden="true" />
          <button type="button" disabled={pending} onClick={() => setDirectory(crumbs.slice(0, index + 1).join('/'))}>{part}</button></span>)}
      </nav>
      <div className="yard-network-scope-current"><FolderOpen size={17} aria-hidden="true" /><span>
        <strong>{directory ? crumbs.at(-1) : '整个项目'}</strong><small>包含所有子文件夹中的文档</small></span>
        <span className="yard-network-scope-selected">已选择</span></div>
      {!result ? <p role="status">正在读取文件夹…</p> : result.error ? <p role="alert">无法读取文件夹：{result.error}
        <button type="button" onClick={() => { setLoaded(undefined); setAttempt(value => value + 1); }}>重试</button></p> :
        <ul aria-label="选择文档文件夹">{result.entries.map(entry => <li key={entry.path}>
          <button type="button" disabled={pending} onClick={() => setDirectory(entry.path)}>
            <Folder size={16} aria-hidden="true" /><span>{entry.name}</span><ChevronRight size={14} aria-hidden="true" />
          </button></li>)}{!result.entries.length && <li className="yard-network-scope-empty">此文件夹没有可进入的子文件夹</li>}</ul>}
    </div>
    <label className="yard-network-scope-remember"><input type="checkbox" checked={remember} disabled={pending}
      onChange={event => setRemember(event.currentTarget.checked)} /><span>记住这个项目的选择
      <small>按主机和项目目录分别保存，下次直接打开。</small></span></label>
    {savedDirectory !== undefined && <div className="yard-network-scope-saved"><BookmarkCheck size={14} aria-hidden="true" />
      <span title={savedDirectory}>已保存：{savedDirectory ? savedDirectory + '/' : '整个项目'}</span>
      <button type="button" aria-label="清除已保存的范围" disabled={pending} onClick={() => void perform(clear)}><Trash2 size={14} /></button>
    </div>}
    {!remember && <p className="yard-network-scope-hint">仅此次使用{savedDirectory !== undefined ? '，保留之前保存的范围' : ''}。</p>}
    {fault && <p role="alert">保存失败：{fault}</p>}
    <footer>{cancel && <button type="button" disabled={pending} onClick={cancel}>取消</button>}
      <button type="submit" className="yard-network-primary" disabled={pending || !result || !!result.error}>
        {pending ? '正在保存…' : '打开文档网络'}<ChevronRight size={14} aria-hidden="true" /></button></footer>
  </form>;
}
