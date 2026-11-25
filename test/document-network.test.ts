import assert from 'node:assert/strict';
import test from 'node:test';
import { connectDocuments, networkConnections, networkDocument, networkNeighborhood, networkScopeDirectory, networkScopeKey, scanDocumentNetwork } from '../src/workspace/document-network-model.ts';
import { networkSimulation } from '../src/workspace/document-network-layout.ts';
import { networkLabels } from '../src/workspace/document-network-geometry.ts';

test('Document relationships use Markdown, reference links, aliases, double links and optional nested properties without a wiki directory', () => {
  const root = '/project/notes';
  const start = networkDocument(root + '/start.md', '---\ntitle: Start\ntags: [project, shared]\nsources:\n  - resource: sub/target.md\n---\n'
    + '# Start\n[Target](sub/target.md#part) [Again][ref]\n\n[ref]: sub/target.md\n\n[[别名|Display]] #body-tag\n'
    + '\n`[[Ignore inline]]`\n\n```md\n[Ignore](missing-code.md)\n[[Ignore fence]]\n```\n'
    + '\n[External](https://example.com/missing.md) [Outside](../external.md) [Image](picture.svg) [Local](#part)');
  const target = networkDocument(root + '/sub/target.md', '---\naliases: [别名]\n---\n# Target\n[Back](../start.md)');
  const data = connectDocuments(root, [start, target, networkDocument(root + '/orphan.markdown', 'Plain document')]);
  assert.deepEqual(start.tags, ['body-tag', 'project', 'shared']);
  assert.deepEqual(data.edges, [{ source: start.path, target: target.path, kinds: ['reference', 'source'] }, { source: target.path, target: start.path, kinds: ['reference'] }]);
  assert.deepEqual(data.unresolved, [{ source: start.path, href: '../external.md', status: 'outside', target: '/project/external.md' }]);
  assert.equal(data.documents.length, 3);
});

test('Missing and ambiguous document destinations stay unresolved, while relative paths disambiguate duplicate names', () => {
  const root = '/project';
  const data = connectDocuments(root, [networkDocument(root + '/index.md', '[[Same]] [[Missing]] [Encoded](<./空 格.md#header>)'),
    networkDocument(root + '/a/same.md', '# Same\n[[same]]'), networkDocument(root + '/b/same.md', '# Same'), networkDocument(root + '/空 格.md', '# 中文')]);
  assert.deepEqual(data.unresolved.map(({ source, href, status }) => ({ source, href, status })), [
    { source: root + '/index.md', href: 'Same', status: 'ambiguous' }, { source: root + '/index.md', href: 'Missing', status: 'missing' }]);
  assert.deepEqual(data.edges, [{ source: root + '/index.md', target: root + '/空 格.md', kinds: ['navigation'] }]);
});

test('Folder scanning skips hidden files, dependencies and symlinks and reports limits and partial reads', async () => {
  const read: string[] = [], listed: string[] = [];
  const data = await scanDocumentNetwork('/project', {
    list: async directory => {
      listed.push(directory);
      return { entries: directory ? [{ name: 'child.md', path: 'docs/child.md', type: 'file' }] : [
        { name: 'start.md', path: 'start.md', type: 'file' }, { name: '.secret.md', path: '.secret.md', type: 'file' },
        { name: 'docs', path: 'docs', type: 'directory' }, { name: 'node_modules', path: 'node_modules', type: 'directory' },
        { name: 'linked', path: 'linked', type: 'directory', isSymlink: true }, { name: 'bad.md', path: '../bad.md', type: 'file' },
      ] };
    },
    read: async path => { read.push(path); if (path.endsWith('child.md')) throw new Error('Denied'); return '# Start'; },
  }, new AbortController().signal);
  assert.deepEqual(listed, ['', 'docs']);
  assert.deepEqual(read, ['/project/start.md', '/project/docs/child.md']);
  assert.equal(data.documents.length, 1);
  assert.match(data.notes.join('\n'), /docs\/child.md/);
  const limited = await scanDocumentNetwork('/project', {
    list: async () => ({ entries: ['a.md', 'b.md'].map(name => ({ name, path: name, type: 'file' as const })) }),
    read: async () => '# Document',
  }, new AbortController().signal, undefined, { documents: 1, directories: 1, characters: 100 });
  assert.equal(limited.documents.length, 1);
  assert.match(limited.notes.join('\n'), /上限/);
});

test('Cancellation stops indexing and cyclic YAML properties remain bounded', async () => {
  const controller = new AbortController();
  await assert.rejects(scanDocumentNetwork('/project', {
    list: async () => { controller.abort(); return { entries: [{ name: 'a.md', path: 'a.md', type: 'file' }] }; },
    read: async () => { assert.fail('A cancelled scan must not read documents'); },
  }, controller.signal), { name: 'AbortError' });
  const document = networkDocument('/project/self.md', '---\nself: &self\n  next: *self\n---\n# Cyclic');
  assert.deepEqual(document.references, []);
});

test('Remembered directories distinguish hosts and project roots and cannot escape their project', () => {
  assert.notEqual(networkScopeKey('local', '/same'), networkScopeKey('ssh', '/same'));
  assert.notEqual(networkScopeKey('local', '/same'), networkScopeKey('local', '/other'));
  assert.equal(networkScopeKey('local', '/same/'), networkScopeKey('local', '/same'));
  assert.equal(networkScopeDirectory(''), '');
  assert.equal(networkScopeDirectory('文档/子目录'), '文档/子目录');
  for (const value of [null, {}, '/etc', '../other', 'docs/../other', 'docs//child', 'docs\\child', './docs', 'docs\0child']) {
    assert.equal(networkScopeDirectory(value), undefined);
  }
});

test('Local graph depth follows incoming and outgoing links without repeating cycles', () => {
  const edges = [{ source: 'a', target: 'b' }, { source: 'c', target: 'b' }, { source: 'c', target: 'd' }, { source: 'd', target: 'a' }];
  assert.deepEqual([...networkNeighborhood('a', edges, 1)].sort(), ['a', 'b', 'd']);
  assert.deepEqual([...networkNeighborhood('a', edges, 2)].sort(), ['a', 'b', 'c', 'd']);
  assert.deepEqual([...networkNeighborhood('orphan', edges, 4)], ['orphan']);
});

test('Directory links connect real entry files, prefer index over README and keep relationship types', () => {
  const root = '/project';
  const data = connectDocuments(root, [networkDocument(root + '/index.md', '[Guide](./指南/) [Ambiguous](./both/) [Root](./)'),
    networkDocument(root + '/指南/README.md', '[Article](../article.md)'), networkDocument(root + '/article.md', '---\nsources:\n  - resource: ./指南/README.md\n---\n# Article'),
    networkDocument(root + '/both/index.md', '# Index'), networkDocument(root + '/both/README.md', '# Readme')]);
  assert.deepEqual(data.edges, [
    { source: root + '/index.md', target: root + '/指南/README.md', kinds: ['navigation'] },
    { source: root + '/index.md', target: root + '/both/index.md', kinds: ['navigation'] },
    { source: root + '/指南/README.md', target: root + '/article.md', kinds: ['navigation'] },
    { source: root + '/article.md', target: root + '/指南/README.md', kinds: ['source'] },
  ]);
  assert.deepEqual(data.unresolved, []);
  const counts = networkConnections(data);
  assert.equal(counts.get(root + '/指南/README.md')?.references.size, 1);
  assert.equal(counts.get(root + '/指南/README.md')?.navigation.size, 1);
  assert.equal(counts.get(root + '/article.md')?.incoming.size, 1);
  const filesystemRoot = connectDocuments('/', [networkDocument('/a/start.md', '[Root](/)'), networkDocument('/index.md', '# Root')]);
  assert.equal(filesystemRoot.edges[0]?.target, '/index.md');
});

test('Incomplete scans distinguish unknown, unreadable, outside and missing targets', () => {
  const root = '/project', start = networkDocument(root + '/start.md', '[Missing](./missing.md) [Skipped](./skipped.md) [Denied](./denied.md) [Outside](../outside.md) [Dependency](node_modules/lib/note.md)');
  const coverage = { files: [start.path, root + '/skipped.md', root + '/denied.md'], directories: [root], unreadable: [root + '/denied.md'], excluded: [root + '/node_modules'], complete: true };
  assert.deepEqual(connectDocuments(root, [start], [], coverage).unresolved.map(link => link.status), ['missing', 'unscanned', 'unreadable', 'outside', 'unscanned']);
  assert.equal(connectDocuments(root, [start], [], { ...coverage, complete: false }).unresolved[0]?.status, 'unscanned');
});

test('The force simulation includes all nodes, respects node radii and is deterministic', () => {
  const paths = Array.from({ length: 280 }, (_, index) => 'document-' + index);
  const edges = paths.slice(1).map((target, index) => ({ source: paths[Math.floor(index / 4)]!, target, kinds: ['reference' as const] }));
  const input = { paths, edges, linkDistance: 100, nodeSize: 1 };
  const first = networkSimulation(input); first.simulation.tick(216);
  const second = networkSimulation(input); second.simulation.tick(216);
  assert.equal(first.nodes.length, 280);
  assert.deepEqual(first.nodes.map(({ x, y }) => ({ x, y })), second.nodes.map(({ x, y }) => ({ x, y })));
  for (let a = 0; a < first.nodes.length; a++) {
    const node = first.nodes[a]!;
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
    for (const other of first.nodes.slice(a + 1)) assert.ok(Math.hypot(node.x - other.x, node.y - other.y) >= node.radius + other.radius, 'Visible node circles overlap');
  }
});

test('Screen labels avoid circles, other labels and viewport boundaries while keeping a fixed text size', () => {
  const nodes = Array.from({ length: 100 }, (_, index) => ({ path: String(index), title: '中文 document ' + index,
    x: 25 + index % 10 * 65, y: 25 + Math.floor(index / 10) * 42, radius: 3, priority: index }));
  const labels = networkLabels(nodes, 700, 450, text => text.length * 9, '99');
  assert.ok(labels.length > 0 && labels.length < nodes.length);
  assert.equal(labels[0]?.path, '99');
  for (const label of labels) {
    assert.equal(label.height, 18);
    assert.ok(label.x >= 0 && label.y >= 0 && label.x + label.width <= 700 && label.y + label.height <= 450);
    for (const node of nodes.filter(node => node.path !== label.path)) assert.ok(
      Math.hypot(node.x - Math.max(label.x, Math.min(label.x + label.width, node.x)), node.y - Math.max(label.y, Math.min(label.y + label.height, node.y))) >= node.radius,
      'A label covers another document circle');
    for (const other of labels.filter(other => other.path !== label.path)) assert.ok(label.x >= other.x + other.width || label.x + label.width <= other.x || label.y >= other.y + other.height || label.y + label.height <= other.y);
  }
});
