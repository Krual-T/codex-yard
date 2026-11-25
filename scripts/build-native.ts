import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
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
  description: 'Connect this computer’s existing Chrome to Codex Yard using official Chrome DevTools MCP',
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
    'native-file-tree': 'src/workspace/native-file-tree-runtime.ts',
  }, outdir: '.local/source-chunks',
  entryNames: '[name]-[hash]', metafile: true, bundle: true, format: 'esm', target: ['safari17', 'chrome120'],
  minify: true, logLevel: 'info',
  plugins: [{ name: 'pinned-tree-lazy-assets', setup(build) {
    // Keep the App's unrelated lazy pages out of the standalone tree bundle.
    build.onResolve({ filter: /^\.\// }, args => args.kind === 'dynamic-import' && args.importer.includes('/vendor/codex-app/')
      ? { path: webRendererPrefix + '/assets/' + args.path.slice(2), external: true } : undefined);
  } }],
});
function workspaceEntry(filename: string) {
  const [path, info] = Object.entries(workspaceChunks.metafile.outputs)
    .find(([, info]) => info.entryPoint === filename)!;
  return { js: path.slice('.local'.length), css: info.cssBundle?.slice('.local'.length) };
}
const terminalEntry = workspaceEntry('src/workspace/terminal-runtime.ts');
const projectEmojis = JSON.stringify(await readPinnedProjectEmojis());
const projectEmojiUrl = '/source-chunks/project-emojis-' + createHash('sha256').update(projectEmojis).digest('hex').slice(0, 12) + '.json';
await writeFile(join(project, '.local', projectEmojiUrl), projectEmojis);
await build({
  absWorkingDir: project, entryPoints: ['src/workspace/entry.tsx'], outfile: '.local/source-workspace.js',
  bundle: true, format: 'esm', target: ['safari17', 'chrome120'], minify: true, logLevel: 'info',
  external: ['/source-chunks/*'],
  define: { 'process.env.NODE_ENV': '"production"', __yardOutputParserUrl: JSON.stringify(workspaceEntry('src/workspace/output-files.ts').js),
    __yardTerminalUrl: JSON.stringify(terminalEntry.js), __yardTerminalCss: JSON.stringify(terminalEntry.css),
    __yardPortForwardingUrl: JSON.stringify(workspaceEntry('src/native/port-forwarding-view.tsx').js),
    __yardDocumentNetworkWorkerUrl: JSON.stringify(workspaceEntry('src/workspace/document-network-worker.ts').js),
    __yardFileTreeUrl: JSON.stringify(workspaceEntry('src/workspace/native-file-tree-runtime.ts').js),
    __yardProjectEmojiUrl: JSON.stringify(projectEmojiUrl),
    __yardWorkspaceIcons: JSON.stringify(await readPinnedWorkspaceIcons()) },
});
execFileSync(process.execPath, ['--max-old-space-size=1400', 'scripts/build-startup-application.ts'], {
  cwd: project, stdio: 'inherit',
});
