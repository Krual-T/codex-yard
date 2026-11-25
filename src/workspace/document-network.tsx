import { ArrowUpRight, BookmarkCheck, ChevronDown, FolderOpen, Network, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { readWorkspaceDirectory } from './host.ts';
import { outputFileUrl, type OutputFile } from './output-types.ts';
import { usePreference, writePreference } from './preferences.ts';
import { networkConnections, networkNeighborhood, networkNavigationPage, networkScopeDirectory, networkScopeKey, networkWithin, readDocumentNetwork, type DocumentNetworkData, type NetworkDocument, type NetworkIndexInput } from './document-network-model.ts';
import NetworkGraph from './document-network-graph.tsx';
import NetworkInsights, { networkLinkStatusLabels } from './document-network-insights.tsx';
import NetworkScopePicker from './document-network-scope.tsx';
import './document-network.css';

const preview = (document: NetworkDocument): OutputFile => ({ path: document.path, name: document.path.split('/').at(-1)!, preview: 'text' });
type Snapshot = { key: string; root: string; hostId: string; data: DocumentNetworkData; at: number };
const snapshots = new Map<string, Snapshot>();
declare const __yardDocumentNetworkWorkerUrl: string;

function indexInWorker(input: NetworkIndexInput, signal: AbortSignal): Promise<DocumentNetworkData> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(__yardDocumentNetworkWorkerUrl, { type: 'module' });
    const close = () => { signal.removeEventListener('abort', cancel); worker.terminate(); };
    const cancel = () => { close(); reject(signal.reason); };
    signal.addEventListener('abort', cancel, { once: true });
    worker.onmessage = ({ data }: MessageEvent<{ data?: DocumentNetworkData; error?: string }>) => {
      close(); if (data.data) resolve(data.data); else reject(new Error(data.error ?? '文档整理失败，请重试。'));
    };
    worker.onerror = event => { event.preventDefault(); close(); reject(new Error('文档整理失败，请重试。')); };
    worker.postMessage({ type: 'index', input });
  });
}
window.addEventListener('yard-workspace-file-saved', event => {
  const change = (event as CustomEvent<{ hostId: string; path: string }>).detail;
  for (const [key, snapshot] of snapshots) if (change.hostId === snapshot.hostId && networkWithin(snapshot.root, change.path)) snapshots.delete(key);
});

export default function DocumentNetwork({ root, directory, hostId, active, openFile }: {
  root: string; directory: string; hostId: string; active: boolean; openFile(file: OutputFile): void;
}) {
  const preferenceKey = networkScopeKey(hostId, root);
  const saved = networkScopeDirectory(usePreference<unknown>(preferenceKey, null));
  const [chosen, setChosen] = useState<string>();
  const [editing, setEditing] = useState(false);
  const scope = chosen ?? saved;
  const selectedRoot = scope === undefined ? undefined : root.replace(/\/+$/, '') + (scope ? '/' + scope : '') || '/';
  const snapshotKey = JSON.stringify([hostId, selectedRoot]);
  const [loaded, setLoaded] = useState<Snapshot>();
  const [attempt, setAttempt] = useState(0), [progress, setProgress] = useState(0), [fault, setFault] = useState<string>();
  const [indexing, setIndexing] = useState(false);
  const data = loaded?.key === snapshotKey ? loaded.data : undefined;
  const choosing = editing || scope === undefined;
  useEffect(() => {
    if (!active || choosing || data || selectedRoot === undefined) return;
    const cached = snapshots.get(snapshotKey);
    if (cached) { setLoaded(cached); return; }
    const controller = new AbortController();
    setFault(undefined); setProgress(0); setIndexing(false);
    void readDocumentNetwork(selectedRoot, {
      list: path => readWorkspaceDirectory(selectedRoot, path, hostId),
      read: async path => {
        const response = await fetch(outputFileUrl({ path, name: path.split('/').at(-1)!, preview: 'text' }, 'content', hostId, 256 * 1024),
          { signal: controller.signal });
        if (!response.ok) throw new Error('Read failed: ' + response.status);
        const modifiedAt = Date.parse(response.headers.get('Last-Modified') ?? '');
        return { text: await response.text(), modifiedAt };
      },
    }, controller.signal, count => { if (!controller.signal.aborted) setProgress(count); }).then(input => {
      controller.signal.throwIfAborted(); setIndexing(true); return indexInWorker(input, controller.signal);
    }).then(value => {
      if (!controller.signal.aborted) {
        const snapshot = { key: snapshotKey, root: selectedRoot, hostId, data: value, at: Date.now() };
        while (snapshots.size >= 3) snapshots.delete(snapshots.keys().next().value!);
        snapshots.set(snapshotKey, snapshot); setLoaded(snapshot);
      }
    }, error => { if (!controller.signal.aborted) setFault(error instanceof Error ? error.message : String(error)); });
    return () => controller.abort();
  }, [active, choosing, data, selectedRoot, hostId, attempt, snapshotKey]);
  useEffect(() => {
    const saved = (event: Event) => {
      const change = (event as CustomEvent<{ hostId: string; path: string }>).detail;
      if (selectedRoot && change.hostId === hostId && networkWithin(selectedRoot, change.path)) setLoaded(undefined);
    };
    window.addEventListener('yard-workspace-file-saved', saved);
    return () => window.removeEventListener('yard-workspace-file-saved', saved);
  }, [hostId, selectedRoot]);

  function refresh() { snapshots.delete(snapshotKey); setFault(undefined); setLoaded(undefined); setAttempt(value => value + 1); }
  return <section className="yard-source-document-network" aria-label="文档网络">
    {choosing ? <NetworkScopePicker root={root} hostId={hostId} initialDirectory={scope ?? directory} savedDirectory={saved}
      apply={async (next, remember) => {
        if (remember) await writePreference(preferenceKey, next);
        setChosen(next); setEditing(false); setFault(undefined);
      }} clear={async () => { await writePreference(preferenceKey, null); setChosen(undefined); setEditing(true); }}
      cancel={scope !== undefined ? () => setEditing(false) : undefined} /> :
      data ? <NetworkContents key={selectedRoot} data={data} root={selectedRoot!} scope={scope} remembered={saved === scope}
        snapshotAt={loaded!.at} changeScope={() => setEditing(true)} refresh={refresh} openFile={openFile} /> :
        <div className="yard-network-loading"><Network size={28} strokeWidth={1.3} aria-hidden="true" />
          {fault ? <><p role="alert">读取失败：{fault}</p><button type="button" onClick={refresh}>重试</button></> :
            <p role="status" aria-live="polite">{indexing ? '正在整理文档…' : '正在读取文档…'} 已读取 {progress} 篇</p>}
          <button type="button" onClick={() => setEditing(true)}>更改范围</button></div>}
  </section>;
}

const groupColors = ['#9b87c7', '#6c9e91', '#c39369', '#769dc3', '#bd7e96', '#a5a46c', '#8c8cc5', '#77a9a9'];

function NetworkContents({ data, root, scope, remembered, snapshotAt, changeScope, refresh, openFile }: {
  data: DocumentNetworkData; root: string; scope: string; remembered: boolean;
  snapshotAt: number;
  changeScope(): void; refresh(): void; openFile(file: OutputFile): void;
}) {
  const [query, setQuery] = useState(''), [tag, setTag] = useState(''), [filter, setFilter] = useState('all');
  const [folder, setFolder] = useState(''), [view, setView] = useState<'graph' | 'insights'>('graph');
  const [local, setLocal] = useState(false), [selected, setSelected] = useState<string>();
  const [depth, setDepth] = useState(1), [limit, setLimit] = useState(50);
  const [panelOpen, setPanelOpen] = useState(false), [groupBy, setGroupBy] = useState('folder');
  const [labels, setLabels] = useState(true), [arrows, setArrows] = useState(false);
  const [nodeSize, setNodeSize] = useState(1), [linkWidth, setLinkWidth] = useState(1), [linkDistance, setLinkDistance] = useState(100);
  const shell = useRef<HTMLDivElement>(null), panelId = useId();
  const deferred = useDeferredValue(query.trim().toLocaleLowerCase()), distance = useDeferredValue(linkDistance);
  const documents = useMemo(() => new Map(data.documents.map(document => [document.path, document])), [data]);
  const connections = useMemo(() => networkConnections(data), [data]);
  const unresolved = useMemo(() => new Set(data.unresolved.filter(link => link.status === 'missing' || link.status === 'ambiguous').map(link => link.source)), [data]);
  const orphans = data.documents.filter(document => !connections.get(document.path)?.incoming.size && !connections.get(document.path)?.outgoing.size);
  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const document of data.documents) for (const tag of document.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [data]);
  const neighborhood = useMemo(() => local && selected ? networkNeighborhood(selected, data.edges, depth) : undefined, [local, selected, data.edges, depth]);
  const visible = useMemo(() => data.documents.filter(document => {
    const links = connections.get(document.path)!;
    if (filter === 'orphans' && (links.incoming.size || links.outgoing.size) || filter === 'unresolved' && !unresolved.has(document.path)) return false;
    if ((filter === 'no-incoming' || filter === 'no-incoming-all') && (links.incoming.size || filter === 'no-incoming' && networkNavigationPage(document.path))) return false;
    if (tag === '__untagged__' ? document.tags.length > 0 : tag && !document.tags.includes(tag)) return false;
    const relative = document.path.slice(root.replace(/\/+$/, '').length + 1);
    if (folder && (folder === '/' ? relative.includes('/') : !relative.startsWith(folder + '/'))) return false;
    if (deferred && ![document.title, document.path, ...document.tags, ...document.aliases].some(text => text.toLocaleLowerCase().includes(deferred))) return false;
    return !neighborhood || neighborhood.has(document.path);
  }), [data, connections, filter, unresolved, tag, deferred, neighborhood, folder, root]);
  const current = selected ? documents.get(selected) : undefined, neighbors = selected ? connections.get(selected) : undefined;
  const shortPath = (path: string) => path.slice(root.replace(/\/+$/, '').length + 1);
  const groups = useMemo(() => {
    const documentGroups = new Map(data.documents.map(document => [document.path, groupBy === 'tag' ? document.tags[0] ?? '无标签' :
      document.path.slice(root.replace(/\/+$/, '').length + 1).split('/').slice(0, -1)[0] ?? '根目录']));
    const names = [...new Set(documentGroups.values())].sort();
    const colors = new Map(names.map((name, index) => [name, groupColors[index % groupColors.length]!]));
    return { names: colors, documents: groupBy === 'none' ? new Map<string, string>() :
      new Map([...documentGroups].map(([path, group]) => [path, colors.get(group)!])) };
  }, [data, groupBy, root]);
  const visiblePaths = useMemo(() => new Set(visible.map(document => document.path)), [visible]);
  const visibleEdges = useMemo(() => {
    const paths = new Set(visible.map(document => document.path));
    return data.edges.filter(edge => paths.has(edge.source) && paths.has(edge.target));
  }, [visible, data.edges]);
  const open = (path: string) => { const document = documents.get(path); if (document) openFile(preview(document)); };
  function select(path?: string) { setSelected(path); if (path) setPanelOpen(true); else setLocal(false); }
  function focus(path: string) { setQuery(''); setTag(''); setFolder(''); setFilter('all'); select(path); setLocal(true); setView('graph'); }
  function inspect(value: { folder?: string; tag?: string; issue?: string }) {
    setQuery(''); setTag(value.tag ?? ''); setFolder(value.folder ?? ''); setFilter(value.issue ?? 'all'); setLocal(false); setLimit(50); setPanelOpen(true); setView('graph');
  }
  const controls = <div className="yard-network-toolbar">
    <button type="button" className="yard-network-scope-button" aria-label="更改文档范围" title={root} onClick={changeScope}>
      <FolderOpen size={15} aria-hidden="true" /><span>{scope ? scope + '/' : '整个项目'}</span><ChevronDown size={12} aria-hidden="true" />
    </button>
    <span className="yard-network-memory" title={remembered ? '已为此主机和项目保存范围' : '仅此次使用，保留原来的默认范围'}>
      {remembered && <BookmarkCheck size={12} aria-hidden="true" />}{remembered ? '已记住' : '仅此次'}</span>
    <button type="button" aria-label="刷新文档网络" title="刷新" onClick={refresh}><RefreshCw size={15} aria-hidden="true" /></button>
    <button type="button" aria-label="图谱设置" title="图谱设置" aria-expanded={view === 'graph' && panelOpen} aria-controls={panelId} onClick={() => { setPanelOpen(view === 'insights' || !panelOpen); setView('graph'); }}>
      <SlidersHorizontal size={16} aria-hidden="true" /></button>
  </div>;
  return <div className="yard-network-shell" ref={shell}>
    {controls}
    {!data.documents.length ? <div className="yard-network-empty"><Network size={34} strokeWidth={1.2} aria-hidden="true" />
      <h2>还没有文档</h2><p>此范围没有可读取的 Markdown 文档。</p><button type="button" onClick={changeScope}>选择其他文件夹</button></div> : <>
      <div className="yard-network-viewbar" role="group" aria-label="文档网络视图">
        <button type="button" aria-pressed={view === 'graph'} onClick={() => setView('graph')}>关系图</button>
        <button type="button" aria-pressed={view === 'insights'} onClick={() => setView('insights')}>文档洞察</button>
      </div>
      {view === 'insights' && <NetworkInsights data={data} root={root} open={open} focus={focus} filter={inspect} />}
      <div className="yard-network-modebar" hidden={view !== 'graph'}><div role="group" aria-label="关系图范围">
        <button type="button" aria-pressed={!local} onClick={() => setLocal(false)}>全局</button>
        <button type="button" aria-pressed={local} disabled={!selected} onClick={() => setLocal(true)}>当前页关联</button>
      </div>{local && <label>深度<input aria-label="局部关系深度" type="range" min="1" max="4" value={depth}
        onChange={event => setDepth(Number(event.currentTarget.value))} /><output>{depth}</output></label>}</div>
      <div className="yard-network-stage" data-panel-open={panelOpen} hidden={view !== 'graph'}>
        <NetworkGraph documents={data.documents} edges={data.edges} visiblePaths={visiblePaths} selected={selected} select={select} open={open} colors={groups.documents}
          labels={labels} arrows={arrows} nodeSize={nodeSize} linkWidth={linkWidth} linkDistance={distance} />
        {groupBy !== 'none' && <div className="yard-network-canvas-legend" aria-label="图谱分组">
          {[...groups.names].slice(0, 8).map(([name, color]) => <button type="button" key={name} title={'查看 ' + name}
            onClick={() => inspect(groupBy === 'folder' ? { folder: name === '根目录' ? '/' : name } : { tag: name === '无标签' ? '__untagged__' : name })}>
            <i style={{ background: color }} aria-hidden="true" /><span>{name}</span></button>)}
          {groups.names.size > 8 && <span>另有 {groups.names.size - 8} 组</span>}</div>}
        {!visible.length && <p className="yard-network-no-match" role="status">没有匹配的文档，请调整搜索或筛选。</p>}
        <aside className="yard-network-settings" id={panelId} aria-label="图谱设置" hidden={!panelOpen} inert={!panelOpen}>
          <header><strong>图谱设置</strong><button type="button" aria-label="关闭图谱设置" title="关闭" onClick={() => setPanelOpen(false)}><X size={14} /></button></header>
          {current && <section className="yard-source-network-selection" aria-label="选中文档">
            <header><strong>{current.title}</strong><button type="button" aria-label="打开文档" title="打开文档" onClick={() => open(current.path)}><ArrowUpRight size={15} /></button></header>
            <p title={current.path}>{shortPath(current.path)}</p>
            <div className="yard-source-network-links"><div><h3>入链 {neighbors?.incoming.size ?? 0}</h3>
              {[...neighbors?.incoming ?? []].map(path => <button type="button" key={path} title={shortPath(path)} onClick={() => select(path)}>{documents.get(path)?.title}
                <small>{data.edges.find(edge => edge.source === path && edge.target === selected)?.kinds.map(kind => kind === 'navigation' ? '导航' : kind === 'source' ? '来源' : '正文').join('、')}</small></button>)}</div>
              <div><h3>出链 {neighbors?.outgoing.size ?? 0}</h3>
                {[...neighbors?.outgoing ?? []].map(path => <button type="button" key={path} title={shortPath(path)} onClick={() => select(path)}>{documents.get(path)?.title}</button>)}</div></div>
            {data.unresolved.some(link => link.source === current.path) && <details><summary>链接状态</summary><ul>
              {data.unresolved.filter(link => link.source === selected).map(link => <li key={link.href}>{networkLinkStatusLabels[link.status]}：{link.href}</li>)}</ul></details>}
          </section>}
          <details open className="yard-network-settings-section"><summary>筛选</summary><div className="yard-source-network-filters">
            <label className="yard-source-network-search"><Search size={13} aria-hidden="true" /><input type="search" aria-label="搜索文档网络" placeholder="搜索文件…"
              value={query} onChange={event => { setQuery(event.target.value); setLimit(50); }} /></label>
            <label>文档<select aria-label="筛选文档" value={filter} onChange={event => { setFilter(event.target.value); setLimit(50); }}>
              <option value="all">所有文档</option><option value="orphans">当前范围孤立</option><option value="no-incoming">无入链内容页</option>
              <option value="no-incoming-all">所有无入链页面</option><option value="unresolved">目标缺失或不明确</option></select></label>
            <label>标签<select aria-label="筛选标签" value={tag} onChange={event => { setTag(event.target.value); setLimit(50); }}>
              <option value="">所有标签</option><option value="__untagged__">无标签</option>{tags.map(([tag, count]) => <option key={tag} value={tag}>{tag} ({count})</option>)}</select></label>
            {folder && <button type="button" onClick={() => setFolder('')}>清除目录筛选：{folder === '/' ? '根目录' : folder}</button>}
          </div></details>
          <details className="yard-network-settings-section"><summary>分组</summary><div className="yard-network-settings-fields">
            <label>分组方式<select aria-label="文档分组方式" value={groupBy} onChange={event => setGroupBy(event.target.value)}>
              <option value="none">不分组</option><option value="tag">按首个标签</option><option value="folder">按文件夹</option></select></label>
            {groupBy !== 'none' && <ul className="yard-network-group-legend">{[...groups.names].slice(0, 12).map(([name, color]) => <li key={name}>
              <i style={{ background: color }} aria-hidden="true" /><span>{groupBy === 'tag' && name !== '无标签' ? '#' : ''}{name}</span></li>)}
              {groups.names.size > 12 && <li>另有 {groups.names.size - 12} 个分组</li>}</ul>}
          </div></details>
          <details className="yard-network-settings-section"><summary>显示</summary><div className="yard-network-settings-fields">
            <label>文档名称<input type="checkbox" aria-label="显示文档名称" checked={labels} onChange={event => setLabels(event.currentTarget.checked)} /></label>
            <label>链接箭头<input type="checkbox" aria-label="显示链接箭头" checked={arrows} onChange={event => setArrows(event.currentTarget.checked)} /></label>
            <label>节点大小<input type="range" aria-label="节点大小" min="0.6" max="2" step="0.1" value={nodeSize} onChange={event => setNodeSize(Number(event.currentTarget.value))} /></label>
            <label>连线粗细<input type="range" aria-label="连线粗细" min="0.5" max="3" step="0.1" value={linkWidth} onChange={event => setLinkWidth(Number(event.currentTarget.value))} /></label>
            <label>链接距离<input type="range" aria-label="链接距离" min="50" max="180" step="10" value={linkDistance} onChange={event => setLinkDistance(Number(event.currentTarget.value))} /></label>
          </div></details>
          <details className="yard-network-settings-section"><summary>概况</summary><dl className="yard-source-network-stats" aria-label="文档概况">
            <div><dt>文档</dt><dd>{data.documents.length}</dd></div><div><dt>文档间链接</dt><dd>{data.edges.length}</dd></div>
            <div><dt>标签</dt><dd>{tags.length}</dd></div><div><dt>孤立文档</dt><dd>{orphans.length}</dd></div>
            <div><dt>目标缺失或不明确</dt><dd>{data.unresolved.filter(link => link.status === 'missing' || link.status === 'ambiguous').length}</dd></div>
            <div><dt>正文字符</dt><dd>{data.documents.reduce((sum, document) => sum + document.characters, 0).toLocaleString()}</dd></div>
          </dl></details>
          <details open className="yard-network-settings-section yard-source-network-documents"><summary>文档列表 <span>{visible.length}</span></summary>
            <ul>{visible.slice(0, limit).map(document => <li key={document.path}>
              <button type="button" aria-pressed={selected === document.path} onClick={() => select(document.path)} title={shortPath(document.path)}>
                <span>{document.title}</span><small>{shortPath(document.path)}</small></button>
              <button type="button" aria-label={'打开 ' + document.title} onClick={() => open(document.path)}><ArrowUpRight size={13} /></button>
            </li>)}</ul>{visible.length > limit && <button type="button" onClick={() => setLimit(value => value + 50)}>显示更多</button>}
          </details>
        </aside>
      </div>
      <footer className="yard-network-footer"><span>{view === 'graph' ? visible.length : data.documents.length} 篇文档<span aria-hidden="true"> · </span>{view === 'graph' ? visibleEdges.length : data.edges.length} 条链接</span>
        <span className="yard-network-gesture-hint">滚轮缩放 · 拖动平移</span>
        <span title="索引保留在本次浏览器会话内。外部修改文件后请刷新。">快照 {new Date(snapshotAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} · 外部修改后刷新</span></footer>
    </>}
    {data.notes.length > 0 && <details className="yard-source-network-notes"><summary>扫描未完成：{data.notes.length} 项提示</summary>
      <ul>{data.notes.map(note => <li key={note}>{note}</li>)}</ul><p>关系与统计来自已读取文档。</p></details>}
  </div>;
}
