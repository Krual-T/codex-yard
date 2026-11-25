// Disposable project Files UI, Canvas geometry and Worker lifecycle checks.
// Run under /tmp/agents-workbench-heavy.lock. Optional private source is read-only.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { createNativeWorkbench } from '../src/native/server.ts';
import { agentItem, createFakeCodex, fixtureThread, fixtureTurn } from '../test/fake-codex.ts';
import { fileDaemonFixture } from '../test/file-daemon-fixture.ts';
import { scanDocumentNetwork } from '../src/workspace/document-network-model.ts';
import type { NetworkLayoutRequest } from '../src/workspace/document-network-layout.ts';

type Circle = { x: number; y: number; radius: number };
type Label = { x: number; y: number; width: number; height: number };
type Probe = { paints: number; requests: number; circles: Circle[]; labels: Label[]; positions: number[]; longTasks: { start: number; duration: number }[] };
type ProbeWindow = Window & { networkProbe: Probe };
const temporary = await mkdtemp('/tmp/yard-document-network-');
const privateSource = process.env.YARD_NETWORK_SOURCE;
const root = privateSource ? resolve(privateSource) : join(temporary, 'documents');
const output = resolve(process.env.YARD_NETWORK_EVIDENCE ?? '.local/document-insights-ui');
await mkdir(output, { recursive: true });
if (!privateSource) {
  await mkdir(root);
  const topics = ['项目', '研究', '设计', '工程'];
  await writeFile(join(root, 'index.md'), '# 文档入口\n' + topics.map(name => `[${name}](./${name}/)`).join('\n'));
  for (const topic of topics) {
    await mkdir(join(root, topic));
    await writeFile(join(root, topic, 'index.md'), `# ${topic}入口\n` + Array.from({ length: 70 }, (_, index) => `[${topic} ${index}](./${index}.md)`).join('\n'));
    for (let index = 0; index < 70; index++) await writeFile(join(root, topic, index + '.md'),
      `---\ntags: [${topic}]\n---\n# ${topic}文档 ${index}\n\n[入口](./index.md) [相关](./${(index + 1) % 70}.md)` +
      (index === 2 ? '\n[项目文档](../项目/1.md)' : '') + (index === 0 && topic === '项目' ? '\n[待补](./missing.md) [范围外](../../external.md)' : ''));
  }
  await writeFile(join(root, '独立笔记.md'), '# 独立笔记');
}
const expected = await scanDocumentNetwork(root, {
  list: async directory => ({ entries: await Promise.all((await readdir(join(root, directory), { withFileTypes: true })).map(async entry => ({
    name: entry.name, path: directory ? directory + '/' + entry.name : entry.name,
    type: entry.isDirectory() ? 'directory' as const : 'file' as const, isSymlink: entry.isSymbolicLink(),
  }))) }),
  read: async path => ({ text: await readFile(path, 'utf8'), modifiedAt: (await stat(path)).mtimeMs }),
}, new AbortController().signal);
const fake = await createFakeCodex(temporary), files = fileDaemonFixture();
fake.handlers.set('initialize', () => ({ userAgent: 'codex-tui/0.169.1 (Linux)' }));
fake.handlers.set('getAuthStatus', () => ({ authMethod: 'apikey', authToken: null, requiresOpenaiAuth: false }));
fake.handlers.set('account/gatewayOAuth/read', () => ({ providerId: 'fixture', providerAccountId: null, status: null, error: null }));
for (const method of ['fs/getMetadata', 'fs/readFile', 'fs/readDirectory']) fake.handlers.set(method, params => files(method, params));
const id = '00000000-0000-4000-8000-000000000001', projectId = 'document-network-fixture';
fake.projects.set(projectId, { id: projectId, name: '文档项目', roots: [{ path: root }], metadata: {}, position: 0, createdAt: 1, updatedAt: 1 });
fake.threads.set(id, fixtureThread(id, root, { name: '浏览项目文档', projectId,
  turns: [fixtureTurn('saved', [agentItem('answer', '# 文档网络验收\n\n通过项目 Files 浏览资料。')])] }));
const app = await createNativeWorkbench({ port: 0, dataDir: join(temporary, 'data'), workspace: root, socketPath: fake.socketPath,
  codexHome: join(temporary, '.codex'), sourceWorkspace: true, hostCatalog: { hosts: [], projects: [], assignments: {} },
  httpFetch: async () => new Response('Offline fixture', { status: 503 }) });
const browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'),
  headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light', reducedMotion: 'reduce' });
const report: Record<string, unknown> = { ok: false, privateSource: !!privateSource, checks: [] };
const checks = report.checks as string[], errors: string[] = [];
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(30000);
await page.addInitScript(() => {
  const probe: Probe = { paints: 0, requests: 0, circles: [], labels: [], positions: [], longTasks: [] };
  (window as unknown as ProbeWindow).networkProbe = probe;
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      if (!String(url).includes('document-network-worker-')) return;
      const send = this.postMessage.bind(this);
      this.postMessage = ((message: NetworkLayoutRequest, transfer?: Transferable[] | StructuredSerializeOptions) => {
        if (!('type' in message)) probe.requests++;
        return Array.isArray(transfer) ? send(message, transfer) : send(message, transfer);
      }) as Worker['postMessage'];
      this.addEventListener('message', event => { if (event.data.done && !event.data.error) probe.positions = Array.from(event.data.positions); });
    }
  };
  const clear = CanvasRenderingContext2D.prototype.clearRect;
  CanvasRenderingContext2D.prototype.clearRect = function (...args) {
    if (this.canvas.classList.contains('yard-source-network-graph')) { probe.circles = []; probe.labels = []; probe.paints++; }
    return clear.apply(this, args);
  };
  const arc = CanvasRenderingContext2D.prototype.arc;
  CanvasRenderingContext2D.prototype.arc = function (...args) {
    if (this.canvas.classList.contains('yard-source-network-graph')) probe.circles.push({ x: args[0], y: args[1], radius: args[2] });
    return arc.apply(this, args);
  };
  const fill = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (...args) {
    if (this.canvas.classList.contains('yard-source-network-graph')) probe.labels.push({ x: args[1] - 4, y: args[2] - 9, width: this.measureText(args[0]).width + 8, height: 18 });
    return fill.apply(this, args);
  };
  new PerformanceObserver(list => { for (const task of list.getEntries()) probe.longTasks.push({ start: task.startTime, duration: task.duration }); }).observe({ type: 'longtask', buffered: true });
});
try {
  await page.goto(app.url + '/?initialRoute=' + encodeURIComponent('/local/' + id));
  await page.getByRole('heading', { name: '文档网络验收', exact: true }).waitFor();
  const openProject = async () => {
    await page.locator(`[data-app-action-sidebar-project-id="${projectId}"]`).hover();
    await page.getByRole('button', { name: 'Project actions for 文档项目', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Open in File Manager', exact: true }).click();
    await page.getByRole('button', { name: '文档网络', exact: true }).click();
  };
  await openProject();
  const dialog = page.getByRole('dialog', { name: '文档项目', exact: true });
  await dialog.getByRole('button', { name: '打开文档网络', exact: true }).click();
  const graph = dialog.getByRole('group', { name: '文档关系图', exact: true }), canvas = graph.locator('canvas');
  const started = await page.evaluate(() => performance.now());
  await graph.locator(`canvas[data-layout="ready"][data-nodes="${expected.documents.length}"]`).waitFor();
  await page.mouse.move(0, 0);
  const geometry = await page.evaluate(started => {
    const { circles, labels, requests, longTasks } = (window as unknown as ProbeWindow).networkProbe;
    let nodeOverlaps = 0, labelNodeOverlaps = 0, labelOverlaps = 0;
    for (let a = 0; a < circles.length; a++) for (const b of circles.slice(a + 1)) if (Math.hypot(circles[a]!.x - b.x, circles[a]!.y - b.y) < circles[a]!.radius + b.radius - 0.1) nodeOverlaps++;
    for (const label of labels) for (const circle of circles) if (Math.hypot(circle.x - Math.max(label.x, Math.min(label.x + label.width, circle.x)), circle.y - Math.max(label.y, Math.min(label.y + label.height, circle.y))) < circle.radius - 0.1) labelNodeOverlaps++;
    for (let a = 0; a < labels.length; a++) for (const b of labels.slice(a + 1)) if (labels[a]!.x < b.x + b.width && labels[a]!.x + labels[a]!.width > b.x && labels[a]!.y < b.y + b.height && labels[a]!.y + labels[a]!.height > b.y) labelOverlaps++;
    return { nodes: circles.length, labels: labels.length, nodeOverlaps, labelNodeOverlaps, labelOverlaps, requests,
      timeToLayoutMs: performance.now() - started, longTasks: longTasks.filter(task => task.start >= started) };
  }, started);
  report.geometry = geometry;
  report.documents = expected.documents.length; report.edges = expected.edges.length; report.scanNotes = expected.notes;
  report.linkStates = Object.fromEntries(['missing', 'ambiguous', 'outside', 'unscanned', 'unreadable'].map(status => [status, expected.unresolved.filter(link => link.status === status).length]));
  assert.equal(geometry.nodes, expected.documents.length); assert.equal(geometry.requests, 1);
  assert.ok(geometry.labels > 0, 'The overview should show readable labels');
  assert.equal(geometry.nodeOverlaps, 0); assert.equal(geometry.labelNodeOverlaps, 0); assert.equal(geometry.labelOverlaps, 0);
  assert.equal(Number(await canvas.getAttribute('data-edges')), expected.edges.length);
  await dialog.screenshot({ path: join(output, 'graph-light.png') });
  checks.push('All scanned documents and edges are drawn; node and label overlap checks pass');

  const before = await page.evaluate(() => (window as unknown as ProbeWindow).networkProbe.circles[0]!);
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.move(bounds.x + before.x, bounds.y + before.y); await page.mouse.down();
  await page.mouse.move(bounds.x + before.x + 35, bounds.y + before.y + 24, { steps: 5 }); await page.mouse.up();
  await page.waitForFunction(before => {
    const after = (window as unknown as ProbeWindow).networkProbe.circles[0]; return after && Math.abs(after.x - before.x - 35) < 2 && Math.abs(after.y - before.y - 24) < 2;
  }, before);
  await graph.focus(); await graph.press('ArrowRight'); await graph.press('+');
  assert.equal(await page.evaluate(() => (window as unknown as ProbeWindow).networkProbe.requests), 1);
  await dialog.getByRole('button', { name: '重置关系图', exact: true }).click();
  await dialog.getByRole('button', { name: '图谱设置', exact: true }).click();
  await dialog.getByLabel('搜索文档网络', { exact: true }).fill(privateSource ? expected.documents.at(-1)!.path.slice(root.length + 1) : '独立笔记');
  await page.waitForFunction(() => Number(document.querySelector('.yard-source-network-graph')?.getAttribute('data-nodes')) > 0 && Number(document.querySelector('.yard-source-network-graph')?.getAttribute('data-nodes')) < 50);
  await dialog.getByLabel('搜索文档网络', { exact: true }).fill('');
  await dialog.getByRole('button', { name: '关闭图谱设置', exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.equal(await page.evaluate(() => (window as unknown as ProbeWindow).networkProbe.requests), 1);
  checks.push('Dragging, keyboard navigation, zoom, filtering and resizing retain the existing layout');

  await dialog.getByRole('button', { name: '文档洞察', exact: true }).click();
  const insights = dialog.getByLabel('文档洞察', { exact: true });
  for (const name of ['内容分布', '主要入口', '待整理', '最近修改']) await insights.getByRole('region', { name, exact: true }).waitFor();
  assert.ok(await insights.getByRole('region', { name: '最近修改', exact: true }).locator('li').count() > 0);
  await dialog.screenshot({ path: join(output, 'insights-light.png') });
  await insights.getByRole('region', { name: '内容分布', exact: true }).locator('li button').first().click();
  await graph.waitFor();
  await dialog.getByRole('button', { name: /^清除目录筛选/ }).click();
  await dialog.getByRole('button', { name: '关闭图谱设置', exact: true }).click();
  checks.push('Distribution opens a filtered document list; incoming links, actionable issues and recent file writes are available');

  const directoryReads = () => fake.messages.filter(message => message.method === 'fs/readDirectory').length;
  const reads = directoryReads();
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await openProject();
  await graph.locator(`canvas[data-layout="ready"][data-nodes="${expected.documents.length}"]`).waitFor();
  // Reopening Files itself reads the root once; the network reuses its snapshot.
  assert.ok(directoryReads() <= reads + 1);
  checks.push('Reopening the project reuses its in-memory index snapshot');

  // Let the index worker load, then fail the layout worker.
  let workerLoads = 0;
  await page.route('**/source-chunks/document-network-worker-*', route => { workerLoads++; return workerLoads === 1 ? route.continue() : route.abort(); });
  await dialog.getByRole('button', { name: '刷新文档网络', exact: true }).click();
  await dialog.getByRole('button', { name: '重新计算布局', exact: true }).waitFor();
  await dialog.getByRole('button', { name: '图谱设置', exact: true }).click();
  assert.ok(await dialog.locator('.yard-source-network-documents li').count() > 0);
  await page.unroute('**/source-chunks/document-network-worker-*');
  await dialog.getByRole('button', { name: '关闭图谱设置', exact: true }).click();
  await dialog.getByRole('button', { name: '重新计算布局', exact: true }).click();
  await graph.locator('canvas[data-layout="ready"]').waitFor();
  checks.push('A failed Worker preserves the document list and supports retry');

  await page.emulateMedia({ colorScheme: 'dark' }); await page.setViewportSize({ width: 390, height: 844 });
  await dialog.getByRole('button', { name: '重置关系图', exact: true }).click();
  await dialog.screenshot({ path: join(output, 'graph-390-dark.png') });
  await dialog.getByRole('button', { name: '文档洞察', exact: true }).click();
  await dialog.screenshot({ path: join(output, 'insights-390-dark.png') });
  assert.ok(await insights.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  checks.push('390px dark graph and insights have no horizontal overflow');
  report.errors = errors; assert.deepEqual(errors, []); report.ok = true;
} catch (error) {
  report.failure = String(error); await page.screenshot({ path: join(output, 'failure.png') });
  await writeFile(join(output, 'failure.txt'), String(error) + '\n' + await page.locator('body').ariaSnapshot()); throw error;
} finally {
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  await browser.close(); await app.close(); await fake.close(); await rm(temporary, { recursive: true, force: true });
}
