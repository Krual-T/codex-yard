import { ArrowUpRight, Network } from 'lucide-react';
import { useMemo, useState } from 'react';
import { networkConnections, networkNavigationPage, type DocumentNetworkData, type NetworkDocument, type NetworkLinkStatus } from './document-network-model.ts';

export const networkLinkStatusLabels: Record<NetworkLinkStatus, string> = {
  missing: '目标缺失', ambiguous: '入口不明确', outside: '范围外', unscanned: '尚未扫描', unreadable: '读取失败',
};

export default function NetworkInsights({ data, root, open, focus, filter }: {
  data: DocumentNetworkData; root: string; open(path: string): void; focus(path: string): void; filter(value: { folder?: string; tag?: string; issue?: string }): void;
}) {
  const [distribution, setDistribution] = useState<'folder' | 'tag'>('folder');
  const [entryKind, setEntryKind] = useState<'references' | 'navigation'>('references');
  const [includeNavigation, setIncludeNavigation] = useState(false), [recentLimit, setRecentLimit] = useState(10), [issueLimit, setIssueLimit] = useState(10);
  const relative = (path: string) => path.slice(root.replace(/\/+$/, '').length + 1);
  const connections = useMemo(() => networkConnections(data), [data]);
  const documents = useMemo(() => new Map(data.documents.map(document => [document.path, document])), [data]);
  const distributionRows = useMemo(() => {
    const rows = new Map<string, { documents: number; navigation: number }>();
    for (const document of data.documents) {
      const path = document.path.slice(root.replace(/\/+$/, '').length + 1);
      const groups = distribution === 'tag' ? document.tags.length ? document.tags : ['无标签'] : [path.includes('/') ? path.split('/')[0]! : '根目录'];
      for (const group of groups) {
        const row = rows.get(group) ?? { documents: 0, navigation: 0 };
        row.documents++; if (networkNavigationPage(document.path)) row.navigation++; rows.set(group, row);
      }
    }
    return [...rows].sort((a, b) => b[1].documents - a[1].documents || a[0].localeCompare(b[0]));
  }, [data, distribution, root]);
  const entries = useMemo(() => data.documents.filter(document => (connections.get(document.path)?.[entryKind].size ?? 0) > 0)
    .sort((a, b) => connections.get(b.path)![entryKind].size - connections.get(a.path)![entryKind].size || a.path.localeCompare(b.path)).slice(0, 12), [data, connections, entryKind]);
  const noIncoming = useMemo(() => data.documents.filter(document => !connections.get(document.path)?.incoming.size &&
    (includeNavigation || !networkNavigationPage(document.path))), [data, connections, includeNavigation]);
  const issues = data.unresolved.filter(link => link.status === 'missing' || link.status === 'ambiguous');
  const excluded = data.unresolved.filter(link => link.status !== 'missing' && link.status !== 'ambiguous');
  const recent = useMemo(() => data.documents.filter(document => document.modifiedAt && (includeNavigation || !networkNavigationPage(document.path)))
    .sort((a, b) => b.modifiedAt! - a.modifiedAt! || a.path.localeCompare(b.path)), [data, includeNavigation]);

  function row(document: NetworkDocument, annotation?: string) {
    return <li key={document.path} className="yard-network-insight-document">
      <button type="button" onClick={() => open(document.path)} title={relative(document.path)}>
        <span>{document.title}</span><small>{annotation ?? relative(document.path)}</small></button>
      <button type="button" aria-label={'在图谱中查看 ' + document.title} title="在图谱中查看" onClick={() => focus(document.path)}><Network size={14} /></button>
    </li>;
  }
  return <div className="yard-network-insights" aria-label="文档洞察">
    <header><div><h2>文档洞察</h2><p>从入口找到资料，查看链接缺口和最近修改。</p></div>
      <label><input type="checkbox" checked={includeNavigation} onChange={event => setIncludeNavigation(event.target.checked)} />待整理与最近修改包含目录入口</label></header>
    {data.notes.length > 0 && <p className="yard-network-insights-notice" role="status">扫描有遗漏，以下结果仅覆盖已读取的文档。未扫描到的目标会单独列出。</p>}
    <div className="yard-network-insights-grid">
      <section aria-label="内容分布"><header><h3>内容分布</h3><div role="group" aria-label="分布方式">
        <button type="button" aria-pressed={distribution === 'folder'} onClick={() => setDistribution('folder')}>目录</button>
        <button type="button" aria-pressed={distribution === 'tag'} onClick={() => setDistribution('tag')}>标签</button></div></header>
        <p>内容页与目录入口分别计数。点击查看对应文档。</p>
        <ul className="yard-network-distribution">{distributionRows.slice(0, 12).map(([name, counts]) => <li key={name}>
          <button type="button" onClick={() => filter(distribution === 'folder' ? { folder: name === '根目录' ? '/' : name } : { tag: name === '无标签' ? '__untagged__' : name })}>
            <span>{distribution === 'tag' && name !== '无标签' ? '#' : ''}{name}</span>
            <small>{counts.documents - counts.navigation} 篇{counts.navigation > 0 && ` · ${counts.navigation} 个入口`}</small>
            <i style={{ width: counts.documents / Math.max(1, distributionRows[0]?.[1].documents ?? 1) * 100 + '%' }} aria-hidden="true" /></button>
        </li>)}</ul>{distributionRows.length > 12 && <p>共 {distributionRows.length} 个{distribution === 'folder' ? '目录' : '标签'}，更多筛选见关系图。</p>}
      </section>
      <section aria-label="主要入口"><header><h3>主要入口</h3><select aria-label="入口引用类型" value={entryKind} onChange={event => setEntryKind(event.target.value as typeof entryKind)}>
        <option value="references">正文与来源引用</option><option value="navigation">目录导航引用</option></select></header>
        <p>按引用它的文档数排列，打开图谱可查看引用来源。</p>
        {entries.length ? <ul>{entries.map(document => row(document, `${connections.get(document.path)![entryKind].size} 篇文档引用 · ${relative(document.path)}`))}</ul> :
          <p className="yard-network-insight-empty">当前范围没有这类引用。</p>}
      </section>
      <section aria-label="待整理"><header><h3>待整理</h3><button type="button" onClick={() => filter({ issue: includeNavigation ? 'no-incoming-all' : 'no-incoming' })}>查看无入链页面 {noIncoming.length}</button></header>
        <p>当前范围内没有入链的页面可作为整理线索，入口页可按用途保留。</p>
        <div className="yard-network-issue-summary"><button type="button" onClick={() => filter({ issue: 'unresolved' })}>目标缺失或不明确 {issues.length}</button></div>
        {issues.length ? <ul className="yard-network-issue-list">{issues.slice(0, issueLimit).map((link, index) => <li key={link.source + '\n' + link.href + index}>
          <button type="button" title={relative(link.source)} onClick={() => open(link.source)}><span>{link.href}</span>
            <small>{networkLinkStatusLabels[link.status]} · {documents.get(link.source)?.title}</small><ArrowUpRight size={13} /></button></li>)}</ul> :
          <p className="yard-network-insight-empty">已读取的文档中没有发现缺失或不明确的目标。</p>}
        {issues.length > issueLimit && <button type="button" onClick={() => setIssueLimit(value => value + 20)}>显示更多链接</button>}
        {noIncoming.length > 0 && <details><summary>当前范围无入链 {noIncoming.length}</summary><ul>{noIncoming.slice(0, 12).map(document => row(document))}</ul>
          {noIncoming.length > 12 && <button type="button" onClick={() => filter({ issue: includeNavigation ? 'no-incoming-all' : 'no-incoming' })}>查看全部</button>}</details>}
        {excluded.length > 0 && <details><summary>范围与读取情况 {excluded.length}</summary><p>这些目标与缺失链接分开统计。</p>
          <ul className="yard-network-issue-list">{excluded.slice(0, issueLimit).map((link, index) => <li key={link.source + link.href + index}>
            <button type="button" onClick={() => open(link.source)} title={relative(link.source)}><span>{link.href}</span>
              <small>{networkLinkStatusLabels[link.status]} · {documents.get(link.source)?.title}</small></button></li>)}</ul>
          {excluded.length > issueLimit && <button type="button" onClick={() => setIssueLimit(value => value + 20)}>显示更多</button>}</details>}
      </section>
      <section aria-label="最近修改"><header><h3>最近修改</h3><small>文件修改时间</small></header>
        <p>反映文件最后写入时间；复制、检出或同步文件也可能改变它。</p>
        {recent.length ? <ul>{recent.slice(0, recentLimit).map(document => row(document,
          new Date(document.modifiedAt!).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) + ' · ' + relative(document.path)))}</ul> :
          <p className="yard-network-insight-empty">此次读取未获得文件修改时间。</p>}
        {recent.length > recentLimit && <button type="button" onClick={() => setRecentLimit(value => value + 20)}>显示更多文档</button>}
      </section>
    </div>
  </div>;
}
