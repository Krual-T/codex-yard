import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { readPinnedProjectEmojis, readPinnedWorkspaceIcons } from './build-workspace-icons.ts';
import { webRendererPrefix } from '../src/native/visualizations.ts';
await build({
  absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
  entryPoints: ['src/native/visualization-sandbox.ts'], outfile: '.local/visualization-sandbox.js',
  bundle: true, format: 'iife', target: ['safari17', 'chrome120'], logLevel: 'info',
});
await build({
  absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
  entryPoints: ['src/native/notification-worker.ts'], outfile: '.local/notification-worker.js',
  bundle: true, format: 'iife', target: ['safari17', 'chrome120'], logLevel: 'info',
});
await build({
  absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
  entryPoints: ['src/native/browser-host.ts'], outfile: '.local/native-host.js',
  bundle: true, format: 'iife', target: ['safari17', 'chrome120'], sourcemap: true,
  logLevel: 'info',
});

// A downloadable Node companion, containing our compiled TypeScript transport.
// npm installs the same pinned official MCP on the access computer; no Chrome
// executable, custom CDP client, or browser profile is included.
const project = fileURLToPath(new URL('..', import.meta.url));
const clientDir = fileURLToPath(new URL('../.local/chrome-client/', import.meta.url));
await mkdir(clientDir, { recursive: true });
await build({
  absWorkingDir: project, entryPoints: ['src/browser-reuse/client.ts'], outfile: '.local/chrome-client/client.mjs',
  bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node22', logLevel: 'info',
});
const dependencies = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
await writeFile(join(clientDir, 'package.json'), JSON.stringify({
  name: 'codex-yard-chrome-client', version: '0.4.0', private: true, type: 'module',
  description: 'Connect this computer’s existing Chrome to Agent Yard using official Chrome DevTools MCP',
  bin: { 'codex-yard-chrome': './client.mjs' }, engines: { node: '>=22.12' }, files: ['client.mjs'],
  dependencies: { 'chrome-devtools-mcp': dependencies.devDependencies['chrome-devtools-mcp'], ws: dependencies.dependencies.ws },
}, null, 2) + '\n');
const packed = JSON.parse(execFileSync('npm', ['pack', './.local/chrome-client', '--pack-destination', '.local', '--ignore-scripts', '--json'], { cwd: project, encoding: 'utf8' }));
await rename(new URL('../.local/' + packed[0].filename, import.meta.url), new URL('../.local/chrome-client.tgz', import.meta.url));
await build({
  absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
  entryPoints: ['src/native/browser-entry.ts'], outfile: '.local/workbench-entry.js',
  bundle: true, format: 'esm', target: ['safari17', 'chrome120'], sourcemap: true,
  minify: true, define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'info',
});
const workspaceChunks = await build({
  absWorkingDir: project, entryPoints: {
    'output-files': 'src/workspace/output-files.ts',
    'terminal-runtime': 'src/workspace/terminal-runtime.ts',
    'port-forwarding-view': 'src/native/port-forwarding-view.tsx',
    'document-network-worker': 'src/workspace/document-network-worker.ts',
    'markdown-file-worker': 'src/workspace/markdown-file-worker.ts',
    'native-file-tree': 'src/workspace/native-file-tree-runtime.ts',
    'feishu-week': 'src/workspace/feishu-week-runtime.ts',
  }, outdir: '.local/source-chunks',
  entryNames: '[name]-[hash]', metafile: true, bundle: true, format: 'esm', target: ['safari17', 'chrome120'],
  minify: true, logLevel: 'info',
  plugins: [{ name: 'pinned-tree-lazy-assets', setup(build) {
    // Keep the App's unrelated lazy pages out of the standalone tree bundle.
    build.onResolve({ filter: /^\.\// }, args => args.kind === 'dynamic-import' && args.importer.includes('/vendor/codex-app/')
      ? { path: webRendererPrefix + '/assets/' + args.path.slice(2), external: true } : undefined);
  } }],
});
// Keep the standalone Markdown engines off the workspace entry. Mermaid can
// then fetch just the renderer for the diagram type it was asked to draw.
const markdownChunks = await build({
  absWorkingDir: project, entryPoints: {
    'code-highlight': 'src/workspace/code-highlighter.ts',
    'mermaid': 'src/workspace/mermaid-renderer.ts',
    'katex': 'katex',
    'katex-style': 'katex/dist/katex.min.css',
  }, outdir: '.local/source-markdown',
  entryNames: '[name]-[hash]', chunkNames: 'chunk-[hash]', assetNames: 'fonts/[name]-[hash]',
  loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file' },
  metafile: true, bundle: true, splitting: true, format: 'esm', target: ['safari17', 'chrome120'],
  minify: true, logLevel: 'info',
  plugins: [{ name: 'yard-math-font-names', setup(build) {
    // The transitional App styles also declare KaTeX faces. A separate
    // family keeps math in the React workspace on the package's own fonts.
    build.onLoad({ filter: /[\\/]katex[\\/]dist[\\/]katex\.min\.css$/ }, async args => ({
      contents: (await readFile(args.path, 'utf8')).replace(
        /\bfont(?:-family)?:[^;{}]+/g, declaration => declaration.replace(/\bKaTeX_/g, 'YardKaTeX_')),
      loader: 'css', resolveDir: dirname(args.path),
    }));
  } }],
});
function workspaceEntry(filename: string) {
  const [path, info] = Object.entries(workspaceChunks.metafile.outputs)
    .find(([, info]) => info.entryPoint === filename)!;
  return { js: path.slice('.local'.length), css: info.cssBundle?.slice('.local'.length) };
}
function markdownEntry(name: string) {
  const prefix = '.local/source-markdown/' + name + '-';
  const path = Object.keys(markdownChunks.metafile.outputs).find(path =>
    path.startsWith(prefix) && /^[A-Z0-9]+\.(?:js|css)$/.test(path.slice(prefix.length)));
  if (!path) throw new Error('Missing Markdown build entry: ' + name);
  return path.slice('.local'.length);
}
const terminalEntry = workspaceEntry('src/workspace/terminal-runtime.ts');
const projectEmojis = JSON.stringify(await readPinnedProjectEmojis());
const projectEmojiUrl = '/source-chunks/project-emojis-' + createHash('sha256').update(projectEmojis).digest('hex').slice(0, 12) + '.json';
await writeFile(join(project, '.local', projectEmojiUrl), projectEmojis);
await build({
  absWorkingDir: project, entryPoints: ['src/workspace/entry.tsx'], outfile: '.local/source-workspace.js',
  bundle: true, format: 'esm', target: ['safari17', 'chrome120'], minify: true, logLevel: 'info',
  external: ['/source-chunks/*', '/source-markdown/*'],
  define: { 'process.env.NODE_ENV': '"production"', __yardOutputParserUrl: JSON.stringify(workspaceEntry('src/workspace/output-files.ts').js),
    __yardTerminalUrl: JSON.stringify(terminalEntry.js), __yardTerminalCss: JSON.stringify(terminalEntry.css),
    __yardPortForwardingUrl: JSON.stringify(workspaceEntry('src/native/port-forwarding-view.tsx').js),
    __yardDocumentNetworkWorkerUrl: JSON.stringify(workspaceEntry('src/workspace/document-network-worker.ts').js),
    __yardMarkdownFileWorkerUrl: JSON.stringify(workspaceEntry('src/workspace/markdown-file-worker.ts').js),
    __yardFileTreeUrl: JSON.stringify(workspaceEntry('src/workspace/native-file-tree-runtime.ts').js),
    __yardFeishuWeekUrl: JSON.stringify(workspaceEntry('src/workspace/feishu-week-runtime.ts').js),
    __yardCodeHighlighterUrl: JSON.stringify(markdownEntry('code-highlight')),
    __yardMermaidUrl: JSON.stringify(markdownEntry('mermaid')),
    __yardKatexUrl: JSON.stringify(markdownEntry('katex')),
    __yardKatexCss: JSON.stringify(markdownEntry('katex-style')),
    __yardProjectEmojiUrl: JSON.stringify(projectEmojiUrl),
    __yardWorkspaceIcons: JSON.stringify(await readPinnedWorkspaceIcons()) },
});
execFileSync(process.execPath, ['--max-old-space-size=1400', 'scripts/build-startup-application.ts'], {
  cwd: project, stdio: 'inherit',
});
