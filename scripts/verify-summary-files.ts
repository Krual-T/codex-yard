// Run under /tmp/agents-workbench-heavy.lock. No daemon or user files are opened.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import { rendererRoot } from '../lib/app-resources.ts';
import { webRendererPrefix } from '../src/native/visualizations.ts';
import { readPinnedWorkspaceIcons } from './build-workspace-icons.ts';

const output = resolve('.local/summary-files');
await mkdir(output, { recursive: true });
const files = new Map<string, Buffer>([
  ['report.docx', await readFile(join(rendererRoot, 'assets/project-brief-e08b85749970.docx'))],
  ['book.xlsx', await readFile(join(rendererRoot, 'assets/project-tracker-12f7a4dcd6be.xlsx'))],
  ['book.xlsm', await readFile(join(rendererRoot, 'assets/project-tracker-12f7a4dcd6be.xlsx'))],
  ['slides.pptx', await readFile(join(rendererRoot, 'assets/design-review-df0c95705aed.pptx'))],
  ['data.csv', Buffer.from('Name,Value\nAlpha,42\nBeta,99')],
  ['data.tsv', Buffer.from('Name\tValue\nAlpha\t42\nBeta\t99')],
  ['notes.tex', Buffer.from('\\documentclass{article}\n\\begin{document}\n\\begin{equation}E=mc^2\\end{equation}\n\\end{document}')],
  ['research.ipynb', Buffer.from(JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: { kernelspec: { name: 'python3', display_name: 'Python 3' } },
    cells: [{ id: 'markdown', cell_type: 'markdown', metadata: {}, source: ['# Notebook preview\n', 'Fixture markdown cell.'] },
      { id: 'code', cell_type: 'code', metadata: {}, execution_count: 1, source: ['print(42)'],
        outputs: [{ output_type: 'stream', name: 'stdout', text: ['42\n'] }] }] }))],
]);
const revisions = new Map([...files.keys()].filter(name => /\.(xlsx|pptx)$/.test(name)).map(name => [name, 'loaded:' + name]));
const saves: { name: string; revision: string; bytes: number }[] = [];

// Check the content of native exports, rather than treating a successful POST
// as evidence that the editor actually preserved the typed text.
function packageXml(bytes: Buffer, prefix: string) {
  let end = bytes.length - 22;
  while (end >= 0 && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  assert.ok(end >= 0, 'An Office export is a ZIP package');
  const count = bytes.readUInt16LE(end + 10);
  let cursor = bytes.readUInt32LE(end + 16), result = '';
  for (let index = 0; index < count; index++) {
    assert.equal(bytes.readUInt32LE(cursor), 0x02014b50);
    const method = bytes.readUInt16LE(cursor + 10), length = bytes.readUInt32LE(cursor + 20);
    const nameLength = bytes.readUInt16LE(cursor + 28), extra = bytes.readUInt16LE(cursor + 30), comment = bytes.readUInt16LE(cursor + 32);
    const name = bytes.toString('utf8', cursor + 46, cursor + 46 + nameLength), offset = bytes.readUInt32LE(cursor + 42);
    if (name.startsWith(prefix) && name.endsWith('.xml')) {
      const start = offset + 30 + bytes.readUInt16LE(offset + 26) + bytes.readUInt16LE(offset + 28);
      const content = bytes.subarray(start, start + length);
      result += (method === 8 ? inflateRawSync(content) : content).toString();
    }
    cursor += 46 + nameLength + extra + comment;
  }
  return result;
}
const fixture = await build({ stdin: { contents: `
  import { createRoot } from 'react-dom/client'; import { useState } from 'react';
  import { AttachmentCard } from './src/workspace/composer-attachments.tsx';
  import { WorkspaceOutputLinks } from './src/workspace/message-markdown.tsx';
  import { OutputPreview } from './src/workspace/output-preview.tsx';
  import { outputPreview } from './src/workspace/output-types.ts';
  import { TextFileViewer } from './src/workspace/text-file-viewer.tsx';
  const names = ${JSON.stringify([...files.keys()])};
  function Fixture() {
    const [file, setFile] = useState(), [draft, setDraft] = useState('');
    const appendPrompt = text => setDraft(value => value ? value+'\\n\\n'+text : text);
    return <WorkspaceOutputLinks value={{cwd:'/fixture',hostId:'remote-ssh:fixture',open:setFile,appendPrompt}}>
      <main><h1>Summary files fixture</h1><section aria-label="Attachment cards" style={{display:'flex',gap:12}}>
        {names.slice(0, 4).map(name => <AttachmentCard key={name} name={name} file={{name,path:'/fixture/'+name,image:false}} hostId="remote-ssh:fixture"/>)}</section>
        <nav>{names.map(name => <button key={name} onClick={() => setFile({name,path:'/fixture/'+name,preview:outputPreview(name)})}>Open {name}</button>)}
          <button onClick={() => setFile(undefined)}>Close preview</button>
          <button onClick={() => setFile(value => ({...value,artifact:{target:{artifactKind:'workbook',sheet:'Overview',range:'B2:D4'}}}))}>Locate workbook citation</button>
          <button onClick={() => setFile(value => ({...value,artifact:{target:{artifactKind:'presentation',slideNumber:2}}}))}>Locate presentation citation</button></nav>
        <textarea aria-label="Chat draft" value={draft} onChange={event => setDraft(event.target.value)} />
        {file ? <section aria-label="Selected preview" style={{height:600,display:'flex',flexDirection:'column',minHeight:0}}>
          <OutputPreview file={file} hostId="remote-ssh:fixture"/></section> :
          <div style={{height:420,display:'flex'}}><TextFileViewer name="sample.ts" text={Array.from({length:1505},(_,i)=>i===1501?'const needle = 42;':'const value'+i+' = '+i+';').join('\\n')} line={2} endLine={4}/></div>}
      </main></WorkspaceOutputLinks>;
  } document.documentElement.dataset.theme='light';createRoot(document.getElementById('root')).render(<Fixture/>);
`, resolveDir: process.cwd(), sourcefile: 'summary-files-fixture.tsx', loader: 'tsx' },
bundle: true, write: false, format: 'esm', jsx: 'automatic', outfile: 'fixture.js', define: {
  'process.env.NODE_ENV': '"production"', __yardWorkspaceIcons: JSON.stringify(await readPinnedWorkspaceIcons()), __yardOutputParserUrl: '"/unused-parser.js"',
} });
const scripts = new Map(fixture.outputFiles.map(file => ['/' + file.path.split('/').at(-1), file.contents]));
const requests: string[] = [], failures: string[] = [];
const types: Record<string, string> = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.png': 'image/png' };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
    if (url.pathname === '/') {
      response.setHeader('Content-Type', 'text/html');
      response.end(`<!doctype html><meta charset="utf-8"><div id="root"></div>
        <link rel="stylesheet" href="${webRendererPrefix}/assets/app-shared-dc7535e633d7.css">
        <link rel="stylesheet" href="${webRendererPrefix}/assets/app-initial-e7c27dd40beb.css">
        <link rel="stylesheet" href="/fixture.css"><style>body{margin:20px}nav{display:flex;gap:8px;margin:16px 0;flex-wrap:wrap}nav button{border:1px solid #aaa;padding:4px}h1{margin-bottom:16px}.yard-source-attachment{display:inline-block;width:130px;position:relative}.yard-source-attachment-surface{display:flex;position:relative;flex-direction:column;width:130px;height:120px;background:#eee;border-radius:12px}.yard-source-attachment-preview{display:grid;place-items:center;flex:1;min-height:0}.yard-source-attachment-name{display:flex;gap:4px;max-width:100%;height:28px;font-size:12px;overflow:hidden;padding:4px}.yard-source-document-preview,.yard-source-document-surface{display:flex;flex:1;min-height:0;width:100%;border:0}</style>
        <script type="module" src="/fixture.js"></script>`); return;
    }
    if (scripts.has(url.pathname)) { response.setHeader('Content-Type', types[extname(url.pathname)] ?? 'application/octet-stream'); response.end(scripts.get(url.pathname)); return; }
    if (url.pathname.startsWith('/api/files/')) {
      requests.push(url.href);
      if (url.pathname === '/api/files/save') {
        const chunks = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const value = JSON.parse(Buffer.concat(chunks).toString()) as { hostId: string; path: string; base64: string; expectedRevision: string };
        assert.equal(value.hostId, 'remote-ssh:fixture');
        const name = value.path.split('/').at(-1)!;
        response.setHeader('Content-Type', 'application/json');
        if (value.expectedRevision !== revisions.get(name)) {
          response.writeHead(409); response.end(JSON.stringify({ error: 'The file changed on its host. Download your edited copy or reload.' })); return;
        }
        const bytes = Buffer.from(value.base64, 'base64'), revision = 'saved:' + saves.length;
        files.set(name, bytes); revisions.set(name, revision); saves.push({ name, revision, bytes: bytes.length });
        response.end(JSON.stringify({ revision })); return;
      }
      assert.equal(url.searchParams.get('hostId'), 'remote-ssh:fixture');
      const name = url.searchParams.get('path')?.split('/').at(-1) ?? '';
      const data = files.get(name);
      if (!data) { response.writeHead(404); response.end(); return; }
      if (revisions.has(name)) response.setHeader('X-Yard-File-Revision', revisions.get(name)!);
      if (url.pathname.endsWith('/download')) response.setHeader('Content-Disposition', 'attachment; filename="' + url.searchParams.get('name') + '"');
      response.end(data); return;
    }
    const relative = decodeURIComponent(url.pathname.replace(new RegExp('^' + webRendererPrefix), ''));
    if (relative.includes('..')) throw new Error('Invalid fixture path');
    response.setHeader('Content-Type', types[extname(relative)] ?? 'application/octet-stream');
    response.end(await readFile(join(rendererRoot, relative)));
  } catch (error) {
    failures.push((request.url ?? '') + ': ' + String(error));
    response.writeHead(404); response.end();
  }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const address = server.address(); assert.ok(address && typeof address !== 'string');
const browser = await chromium.launch({ executablePath: process.env.AGENTS_TEST_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'),
  headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
const errors: string[] = [], checks: string[] = [];
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => { if (message.type() === 'error' && !message.location().url.endsWith('/api/files/save')) errors.push(message.text()); });
page.setDefaultTimeout(20_000);
async function downloadPdf(name: string, expectedText: string) {
  const download = page.waitForEvent('download', { timeout: 90_000 });
  await page.getByRole('button', { name: 'Download PDF', exact: true }).click();
  const file = await download;
  assert.equal(file.suggestedFilename(), name);
  const path = await file.path(); assert.ok(path);
  const bytes = await readFile(path);
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  const result = await page.evaluate(async ({ base64, moduleUrl, workerUrl }) => {
    const engine = await import(moduleUrl);
    engine.GlobalWorkerOptions.workerSrc = workerUrl;
    const task = engine.getDocument({ data: Uint8Array.from(atob(base64), value => value.charCodeAt(0)), isEvalSupported: false });
    const document = await task.promise;
    try {
      const contents = [];
      for (let index = 1; index <= document.numPages; index++) {
        const page = await document.getPage(index), text = await page.getTextContent();
        contents.push(text.items.map((item: { str?: string }) => item.str ?? '').join(' '));
      }
      return { pages: document.numPages, text: contents.join('\n') };
    } finally { await task.destroy(); }
  }, { base64: bytes.toString('base64'), moduleUrl: webRendererPrefix + '/assets/pdf-2c3153341056.js', workerUrl: webRendererPrefix + '/assets/pdf.worker.min-46513d3652c6.mjs' });
  assert.ok(result.pages > 0);
  assert.ok(result.text.includes(expectedText), 'The exported PDF contains the current document text');
  return result.pages;
}
try {
  await page.goto('http://127.0.0.1:' + address.port);
  await page.getByRole('heading', { name: 'Summary files fixture' }).waitFor();
  if (process.argv.includes('--csv-only')) {
    await page.getByRole('button', { name: 'Open data.csv', exact: true }).click();
    await page.locator('.yard-source-office-preview canvas').first().waitFor({ timeout: 60_000 });
    await downloadPdf('data.pdf', 'Alpha');
    checks.push('A tabular source exports a valid PDF through its portable controller');
  } else {
  if (!process.argv.includes('--pptx-only')) {
  const find = page.getByRole('searchbox', { name: 'Find in file' });
  await find.fill('needle');
  await page.locator('[data-source-line="1502"][data-selected-line="true"]').waitFor();
  assert.equal(await page.locator('.yard-source-text-line mark').textContent(), 'needle');
  await page.waitForFunction(() => {
    const mark = document.querySelector('.yard-source-text-line mark'), scroll = document.querySelector('.yard-source-text-scroll');
    if (!mark || !scroll) return false;
    const box = mark.getBoundingClientRect(), parent = scroll.getBoundingClientRect();
    return box.top >= parent.top && box.bottom <= parent.bottom;
  });
  await page.getByRole('spinbutton', { name: 'Go to line' }).fill('1200');
  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await page.locator('[data-source-line="1200"][data-selected-line="true"]').waitFor();
  checks.push('Find and Go to line reach lines beyond the initial 1000-line page');
  await page.waitForFunction(() => document.querySelectorAll('[data-thumbnail-state="ready"]').length === 4, undefined, { timeout: 90_000 });
  checks.push('Portable Office thumbnails render without Codex App or a daemon');
  await page.screenshot({ path: join(output, '01-thumbnails-and-source.png') });
  await page.getByRole('button', { name: 'Preview report.docx', exact: true }).click();
  await page.frameLocator('iframe[title="Word document"]').locator('.docx').first().waitFor({ timeout: 60_000 });
  checks.push('Attachment primary click opens Word preview');
  const word = page.frameLocator('iframe[title="Word document"]');
  const quote = await word.locator('section.docx').first().evaluate(element => {
    const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (!node.textContent?.trim() || node.textContent.trim().length < 5) continue;
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(node);
      const selection = element.ownerDocument.getSelection()!;
      selection.removeAllRanges(); selection.addRange(range);
      return selection.toString().trim();
    }
    throw new Error('Word fixture has no selectable text');
  });
  await page.getByRole('button', { name: 'Comment on selection', exact: true }).click();
  await page.getByRole('textbox', { name: 'Document comment', exact: true }).fill('Explain the evidence behind this sentence.');
  await page.getByRole('button', { name: 'Add comment to chat draft', exact: true }).click();
  const draft = await page.getByRole('textbox', { name: 'Chat draft', exact: true }).inputValue();
  assert.ok(draft.includes(quote)); assert.ok(draft.includes('page_number="1"'));
  assert.ok(draft.includes('Explain the evidence behind this sentence.'));
  assert.equal(await page.locator('iframe[title="Word document"]').getAttribute('sandbox'), 'allow-same-origin');
  await page.getByRole('textbox', { name: 'Chat draft', exact: true }).fill(draft + '\nEdited before sending.');
  checks.push('Word selection, page and comment enter an editable draft inside the existing isolated preview');
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download report.docx', exact: true }).click();
  assert.equal((await download).suggestedFilename(), 'report.docx');
  checks.push('Separate attachment download keeps its filename');
  for (const name of ['data.csv', 'data.tsv', 'book.xlsm']) {
    await page.getByRole('button', { name: 'Open ' + name, exact: true }).click();
    await page.locator('.yard-source-office-preview canvas').first().waitFor({ timeout: 60_000 });
    assert.equal(await page.getByRole('alert').count(), 0);
    checks.push(name + ' opens the workbook renderer');
    if (name === 'data.csv') {
      await downloadPdf('data.pdf', 'Alpha');
      checks.push('A tabular source exports a valid PDF through its portable controller');
    }
  }
  await page.getByRole('button', { name: 'Download .xlsx copy', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Edit file', exact: true }).count(), 0);
  checks.push('Macro workbook remains read-only with an explicit .xlsx export');
  await page.getByRole('button', { name: 'Open research.ipynb', exact: true }).click();
  await Promise.race([
    page.getByText('Notebook preview', { exact: true }).first().waitFor({ timeout: 60_000 }),
    page.getByRole('alert').waitFor().then(() => { throw new Error('Notebook preview failed: ' + errors.join('\n')); }),
  ]);
  await page.getByText('Fixture markdown cell.', { exact: true }).waitFor();
  checks.push('Notebook markdown, code and saved output render read-only');
  await page.screenshot({ path: join(output, '02-notebook.png') });
  await page.getByRole('button', { name: 'Open notes.tex', exact: true }).click();
  await page.getByRole('note').filter({ hasText: 'PDF preview is unavailable for TeX files.' }).waitFor();
  await page.getByRole('searchbox', { name: 'Find in file', exact: true }).fill('equation');
  await page.locator('.yard-source-text-line mark').first().waitFor();
  assert.equal(await page.locator('.yard-source-text-line mark').first().textContent(), 'equation');
  checks.push('TeX clearly reports unavailable PDF compilation and keeps searchable source');
  await page.getByRole('button', { name: 'Open book.xlsx', exact: true }).click();
  await page.locator('.yard-source-office-preview canvas').first().waitFor({ timeout: 60_000 });
  const edit = page.getByRole('button', { name: 'Edit file', exact: true });
  await edit.click();
  const canvas = page.locator('.yard-source-office-preview canvas').first();
  await canvas.click({ position: { x: 100, y: 100 } });
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('EDITOR_SAVE_OK');
  await page.keyboard.press('Enter');
  await page.getByText('Unsaved changes', { exact: true }).waitFor();
  const originalWorkbook = await canvas.elementHandle();
  const readsBeforeWorkbookNavigation = requests.length;
  await page.getByRole('button', { name: 'Locate workbook citation', exact: true }).click();
  await page.waitForFunction(original => original?.isConnected === true, originalWorkbook);
  assert.equal(requests.length, readsBeforeWorkbookNavigation, 'A same-file citation does not re-read source bytes');
  await page.screenshot({ path: join(output, '03-edited-workbook.png') });
  await page.getByRole('button', { name: 'Save file', exact: true }).click();
  await page.getByText('Saved', { exact: true }).waitFor({ timeout: 60_000 });
  assert.equal(saves.length, 1);
  assert.ok(packageXml(files.get('book.xlsx')!, 'xl/').includes('EDITOR_SAVE_OK'));
  checks.push('A manual workbook edit exports and saves on the original host');
  checks.push('Workbook citation navigation preserves the editor and unsaved content');
  await canvas.click({ position: { x: 100, y: 100 } });
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('SECOND_SAVE_OK');
  await page.keyboard.press('Enter');
  await page.getByText('Unsaved changes', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Save file', exact: true }).click();
  await page.getByText('Saved', { exact: true }).waitFor({ timeout: 60_000 });
  assert.equal(saves.length, 2);
  assert.ok(packageXml(files.get('book.xlsx')!, 'xl/').includes('SECOND_SAVE_OK'));
  checks.push('A second save uses the replacement revision and keeps the second edit');
  await canvas.click({ position: { x: 100, y: 100 } });
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('UNSAVED_AFTER_CONFLICT');
  await page.keyboard.press('Enter');
  await page.getByText('Unsaved changes', { exact: true }).waitFor();
  revisions.set('book.xlsx', 'external-change');
  await page.getByRole('button', { name: 'Save file', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'The file changed on its host' }).waitFor();
  assert.equal(saves.length, 2);
  assert.equal(await page.getByRole('button', { name: 'Save file', exact: true }).isEnabled(), true);
  const editedCopy = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download edited copy', exact: true }).click();
  assert.equal((await editedCopy).suggestedFilename(), 'book.xlsx');
  checks.push('A host revision conflict retains local edits and permits an edited copy');
  await downloadPdf('book.pdf', 'UNSAVED_AFTER_CONFLICT');
  assert.equal(saves.length, 2);
  await page.getByText('Unsaved changes', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Discard edits and reload', exact: true }).waitFor();
  checks.push('Workbook PDF export includes unsaved edits while retaining conflict recovery');
  await page.getByRole('button', { name: 'Discard edits and reload', exact: true }).click();
  await page.getByRole('button', { name: 'Edit file', exact: true }).waitFor();
  await page.locator('.yard-source-office-preview canvas').first().waitFor({ timeout: 60_000 });
  }
  await page.getByRole('button', { name: 'Open slides.pptx', exact: true }).click();
  await page.locator('.yard-source-office-preview canvas').first().waitFor({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Edit file', exact: true }).click();
  await page.getByRole('button', { name: 'Insert text', exact: true }).click();
  const presentationCanvases = page.locator('.yard-source-office-preview canvas');
  const dimensions = await presentationCanvases.evaluateAll(elements => elements.map(element => {
    const box = element.getBoundingClientRect(); return { width: box.width, height: box.height };
  }));
  const largest = dimensions.reduce((best, size, index) => size.width * size.height > dimensions[best]!.width * dimensions[best]!.height ? index : best, 0);
  await page.getByLabel('Click or drag to place text. Escape cancels.', { exact: true }).click({ position: { x: dimensions[largest]!.width * .4, y: dimensions[largest]!.height * .6 } });
  await page.waitForFunction(() => document.activeElement?.matches('.yard-source-office-preview textarea'));
  await page.keyboard.type('PRESENTATION_SAVE_OK');
  await page.keyboard.press('Escape');
  await page.getByText('Unsaved changes', { exact: true }).waitFor();
  const originalPresentation = await presentationCanvases.first().elementHandle();
  const readsBeforePresentationNavigation = requests.length;
  await page.getByRole('button', { name: 'Locate presentation citation', exact: true }).click();
  await page.waitForFunction(original => original?.isConnected === true, originalPresentation);
  assert.equal(requests.length, readsBeforePresentationNavigation, 'A same-file slide citation does not re-read source bytes');
  await page.screenshot({ path: join(output, '04-presentation-edit.png') });
  await page.getByRole('button', { name: 'Save file', exact: true }).click();
  await page.getByText('Saved', { exact: true }).waitFor({ timeout: 60_000 });
  assert.equal(saves.at(-1)?.name, 'slides.pptx');
  assert.ok(packageXml(files.get('slides.pptx')!, 'ppt/slides/').includes('PRESENTATION_SAVE_OK'));
  checks.push('A manual presentation text insertion survives native export and explicit save');
  checks.push('Slide citation navigation preserves the editor and unsaved content');
  assert.ok(await downloadPdf('slides.pdf', 'PRESENTATION_SAVE_OK') > 1);
  checks.push('Presentation PDF export includes every slide and the edited text');
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ checks, errors, requests: requests.length, saves, failures }, null, 2));
} finally {
  await page.screenshot({ path: join(output, 'last-state.png') }).catch(() => {});
  await writeFile(join(output, 'last-state.txt'), await page.locator('body').ariaSnapshot()).catch(() => {});
  await writeFile(join(output, 'result.json'), JSON.stringify({ checks, errors, requests, saves, failures }, null, 2));
  await browser.close(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
}
