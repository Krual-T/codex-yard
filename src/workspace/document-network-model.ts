import { Marked, walkTokens, type Token, type Tokens } from 'marked';
import { splitMarkdownFrontmatter } from './markdown-frontmatter.ts';
import { fileFromLink } from './output-types.ts';

export type NetworkRelationKind = 'reference' | 'source' | 'navigation';
type Reference = { href: string; wiki?: boolean; kind?: NetworkRelationKind };
export type NetworkDocument = { path: string; title: string; tags: string[]; aliases: string[]; characters: number; references: Reference[]; modifiedAt?: number };
export type NetworkEdge = { source: string; target: string; kinds: NetworkRelationKind[] };
export type NetworkLinkStatus = 'missing' | 'ambiguous' | 'outside' | 'unscanned' | 'unreadable';
export type NetworkLinkIssue = { source: string; href: string; status: NetworkLinkStatus; target?: string };
export type NetworkCoverage = { files: string[]; directories: string[]; unreadable: string[]; excluded?: string[]; complete: boolean };
export type NetworkIndexInput = { root: string; documents: { path: string; text: string; modifiedAt?: number }[]; notes: string[]; coverage: NetworkCoverage };
export type DocumentNetworkData = {
  documents: NetworkDocument[];
  edges: NetworkEdge[];
  unresolved: NetworkLinkIssue[];
  notes: string[];
};

export function networkConnections(data: DocumentNetworkData) {
  const values = new Map(data.documents.map(document => [document.path, { incoming: new Set<string>(), outgoing: new Set<string>(),
    references: new Set<string>(), navigation: new Set<string>() }]));
  for (const edge of data.edges) {
    values.get(edge.source)?.outgoing.add(edge.target); values.get(edge.target)?.incoming.add(edge.source);
    if (edge.kinds.some(kind => kind !== 'navigation')) values.get(edge.target)?.references.add(edge.source);
    if (edge.kinds.includes('navigation')) values.get(edge.target)?.navigation.add(edge.source);
  }
  return values;
}

export const networkScopeKey = (hostId: string, root: string) => 'document-network-scope:' + JSON.stringify([hostId, root.replace(/\/+$/, '') || '/']);

/** A saved scope is relative to its project, including the empty string for the whole project. */
export function networkScopeDirectory(value: unknown): string | undefined {
  if (typeof value !== 'string' || /[\\\0]/.test(value)) return;
  return value === '' || value.split('/').every(part => part && part !== '.' && part !== '..') ? value : undefined;
}

export function networkNeighborhood(center: string, edges: { source: string; target: string }[], depth: number) {
  const adjacent = new Map<string, Set<string>>();
  for (const { source, target } of edges) {
    if (!adjacent.has(source)) adjacent.set(source, new Set());
    if (!adjacent.has(target)) adjacent.set(target, new Set());
    adjacent.get(source)!.add(target); adjacent.get(target)!.add(source);
  }
  const found = new Set([center]);
  let frontier = [center];
  for (let step = 0; step < depth; step++) {
    const next: string[] = [];
    for (const path of frontier) for (const neighbor of adjacent.get(path) ?? []) if (!found.has(neighbor)) {
      found.add(neighbor); next.push(neighbor);
    }
    frontier = next;
  }
  return found;
}

const parser = /* @__PURE__ */ new Marked({ extensions: [{ name: 'wikilink', level: 'inline', start: text => text.indexOf('[['), tokenizer(text) {
  const match = /^\[\[([^\]\n]+)\]\]/.exec(text);
  if (match) return { type: 'wikilink', raw: match[0], href: match[1]!.split('|')[0]!.trim() };
} }] });
const markdown = /\.m(?:d|arkdown)$/i;
const strings = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === 'string');
const dirname = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';
export const networkWithin = (root: string, path: string) => path === root || path.startsWith(root.replace(/\/+$/, '') + '/');
export const networkNavigationPage = (path: string) => /(?:^|\/)(?:index|readme)\.m(?:d|arkdown)$/i.test(path);

export function networkDocument(path: string, text: string, modifiedAt?: number): NetworkDocument {
  const { metadata, body } = splitMarkdownFrontmatter(text);
  const fields = new Map(metadata?.fields.map(field => [field.key, field.value]));
  const references: Reference[] = [];
  const tags = new Set(strings(fields.get('tags')).flatMap(tag => tag.split(/[,\s]+/)).map(tag => tag.replace(/^#/, '')).filter(Boolean));
  function links(text: string, bodyTags = false, kind: NetworkRelationKind = 'reference') {
    walkTokens(parser.lexer(text), (token: Token) => {
      if (token.type === 'link') references.push({ href: (token as Tokens.Link).href, kind });
      if (token.type === 'wikilink') references.push({ href: String(token.href), wiki: true, kind });
      if (bodyTags && token.type === 'text' && !('tokens' in token)) {
        for (const match of token.text.matchAll(/(?:^|\s)#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu)) tags.add(match[1]!);
      }
    });
  }
  links(body, true);
  const seen = new Set<unknown>();
  function properties(value: unknown, key = '', depth = 0) {
    if (depth > 12 || seen.has(value)) return;
    if (Array.isArray(value) || value instanceof Map) {
      seen.add(value);
      if (value instanceof Map) for (const [name, item] of value) properties(item, String(name), depth + 1);
      else for (const item of value) properties(item, key, depth + 1);
    } else if (typeof value === 'string') {
      links(value, false, 'source');
      if (/^(resource|path|url|link)$/i.test(key)) references.push({ href: value, kind: 'source' });
    }
  }
  for (const field of metadata?.fields ?? []) properties(field.value, field.key);
  return { path, title: strings(fields.get('title'))[0] || /^#\s+(.+)$/m.exec(body)?.[1] || path.split('/').at(-1)!,
    tags: [...tags].sort(), aliases: strings(fields.get('aliases')), characters: Array.from(body).length, references,
    ...(modifiedAt && Number.isFinite(modifiedAt) ? { modifiedAt } : {}) };
}

function destination(reference: Reference, source: string, root: string, paths: Set<string>, names: Map<string, string[]>,
  coverage?: NetworkCoverage): { target: string; navigation?: boolean } | { status: NetworkLinkStatus; target?: string } | undefined {
  let href = reference.href;
  if (!href || href.startsWith('#') || /^(?!file:|sandbox:)[a-z][\w+.-]*:/i.test(href)) return;
  const state = (target: string): { status: NetworkLinkStatus; target: string } => ({ target,
    status: !networkWithin(root, target) ? 'outside' : coverage?.unreadable.includes(target) ? 'unreadable' :
      coverage?.files.includes(target) || coverage?.complete === false || coverage?.excluded?.some(path => networkWithin(path, target)) ? 'unscanned' : 'missing' });
  if (reference.wiki) {
    href = href.split('#')[0]!;
    try { href = decodeURIComponent(href); } catch { return { status: 'missing' }; }
    if (!href) return;
    if (!markdown.test(href)) {
      // Embedded attachments and other explicit extensions do not become notes.
      if (/\.[\w]+$/.test(href)) return;
      href += '.md';
    }
    for (const cwd of [dirname(source), root]) {
      const path = fileFromLink(href, cwd)?.path;
      if (path && paths.has(path)) return { target: path };
    }
    if (!href.includes('/')) {
      const candidates = names.get(href.replace(markdown, '').toLocaleLowerCase());
      if (candidates?.length === 1) return { target: candidates[0]! };
      if (candidates && candidates.length > 1) return { status: 'ambiguous' };
    }
  }
  const clean = href.split('#')[0]!.split('?')[0]!;
  const directoryHref = clean.endsWith('/') || clean === '.' || clean === '..';
  const path = fileFromLink(directoryHref ? clean.replace(/\/+$/, '') + '/index.md' : href, dirname(source))?.path;
  if (!path) return;
  if (!directoryHref && paths.has(path)) return { target: path };
  const directory = directoryHref ? dirname(path) : path;
  const prefix = directory.replace(/\/+$/, '') + '/';
  const entries = ['index.md', 'index.markdown', 'README.md', 'readme.md', 'README.markdown', 'readme.markdown'].map(name => prefix + name);
  const entry = entries.find(path => paths.has(path));
  if (entry) return { target: entry, navigation: true };
  if (!directoryHref && markdown.test(path)) return state(path);
  if (!directoryHref && /\.[^/]+$/.test(path) && !coverage?.directories.includes(directory)) return;
  if (!networkWithin(root, directory)) return { status: 'outside', target: directory };
  const known = entries.find(path => coverage?.files.includes(path));
  return known ? state(known) : state(directory);
}

export function connectDocuments(root: string, documents: NetworkDocument[], notes: string[] = [], coverage?: NetworkCoverage): DocumentNetworkData {
  const paths = new Set(documents.map(document => document.path));
  const names = new Map<string, string[]>();
  for (const document of documents) {
    for (const key of new Set([document.path.split('/').at(-1)!.replace(markdown, ''), document.title, ...document.aliases].map(name => name.toLocaleLowerCase()))) {
      names.set(key, [...(names.get(key) ?? []), document.path]);
    }
  }
  const edges: DocumentNetworkData['edges'] = [], unresolved: DocumentNetworkData['unresolved'] = [];
  for (const document of documents) {
    const linked = new Map<string, Set<NetworkRelationKind>>(), missing = new Map<string, NetworkLinkIssue>();
    for (const reference of document.references) {
      const result = destination(reference, document.path, root, paths, names, coverage);
      if (!result) continue;
      if ('status' in result) missing.set(reference.href, { source: document.path, href: reference.href, ...result });
      else if (result.target !== document.path) {
        const kinds = linked.get(result.target) ?? new Set<NetworkRelationKind>();
        kinds.add(result.navigation || reference.kind !== 'source' && networkNavigationPage(document.path) ? 'navigation' : reference.kind ?? 'reference');
        linked.set(result.target, kinds);
      }
    }
    for (const [target, kinds] of linked) edges.push({ source: document.path, target, kinds: [...kinds].sort() });
    unresolved.push(...missing.values());
  }
  return { documents, edges, unresolved, notes };
}

export type NetworkFileAccess = {
  list(directory: string): Promise<{ entries: { name: string; path: string; type: 'file' | 'directory'; isSymlink?: boolean }[] }>;
  read(path: string): Promise<string | { text: string; modifiedAt?: number }>;
};

/** Bounded source reads; parsing is separately usable from a Web Worker. */
export async function readDocumentNetwork(root: string, access: NetworkFileAccess, signal: AbortSignal, progress?: (count: number) => void,
  limits = { documents: 2000, directories: 500, characters: 8_000_000 }): Promise<NetworkIndexInput> {
  const directories = [''], files = new Set<string>(), notes = new Set<string>();
  const coverage: NetworkCoverage = { files: [], directories: [root], unreadable: [], excluded: [], complete: true };
  let visited = 0, characters = 0;
  const ignored = new Set(['node_modules', 'vendor', 'worktrees', 'dist', 'build', 'coverage']);
  while (directories.length && files.size < limits.documents && visited < limits.directories) {
    signal.throwIfAborted();
    const batch = directories.splice(0, Math.min(6, limits.directories - visited));
    const results = await Promise.all(batch.map(async directory => {
      try { return { directory, ...await access.list(directory) }; }
      catch (error) {
        signal.throwIfAborted();
        if (!directory) throw error;
        notes.add('无法读取目录：' + directory);
        coverage.complete = false;
        return { directory, entries: [] };
      }
    }));
    visited += batch.length;
    for (const result of results) for (const entry of result.entries) {
      if (entry.path.startsWith('/') || entry.path.split('/').includes('..')) continue;
      if (entry.isSymlink || entry.name.startsWith('.') || entry.type === 'directory' && ignored.has(entry.name)) {
        coverage.excluded!.push(root.replace(/\/+$/, '') + '/' + entry.path); continue;
      }
      if (entry.type === 'directory' && !ignored.has(entry.name)) { directories.push(entry.path); coverage.directories.push(root.replace(/\/+$/, '') + '/' + entry.path); }
      else if (entry.type === 'file' && markdown.test(entry.name)) {
        if (files.size === limits.documents) { notes.add('已达到 ' + limits.documents + ' 篇文档上限，请缩小范围。'); coverage.complete = false; break; }
        files.add(entry.path);
      }
    }
  }
  if (directories.length) { notes.add('目录扫描未完成，请缩小范围。'); coverage.complete = false; }
  coverage.files = [...files].map(path => root.replace(/\/+$/, '') + '/' + path);
  const pending = [...files], documents: NetworkIndexInput['documents'] = [];
  let next = 0, completed = 0;
  await Promise.all(Array.from({ length: Math.min(6, pending.length) }, async () => {
    while (next < pending.length && characters < limits.characters) {
      signal.throwIfAborted();
      const index = next++, path = pending[index]!, absolute = root.replace(/\/+$/, '') + '/' + path;
      try {
        const value = await access.read(absolute); signal.throwIfAborted();
        const result = { path: absolute, ...(typeof value === 'string' ? { text: value } : value) };
        characters += result.text.length;
        if (characters > limits.characters) { notes.add('已达到字符读取上限，请缩小范围。'); continue; }
        documents[index] = result; completed++;
        if (completed % 6 === 0) progress?.(completed);
      } catch {
        signal.throwIfAborted(); notes.add('未读取文档（权限、大小或传输错误）：' + path); coverage.unreadable.push(absolute);
      }
    }
  }));
  signal.throwIfAborted(); progress?.(completed);
  if (next < pending.length) notes.add('文档读取未完成，请缩小范围。');
  return { root, documents: documents.filter(Boolean), notes: [...notes], coverage };
}

export function buildDocumentNetwork(input: NetworkIndexInput) {
  return connectDocuments(input.root, input.documents.map(document => networkDocument(document.path, document.text, document.modifiedAt)), input.notes, input.coverage);
}

/** Node callers and portable tests use the same parser as the browser's Worker. */
export async function scanDocumentNetwork(...args: Parameters<typeof readDocumentNetwork>): Promise<DocumentNetworkData> {
  return buildDocumentNetwork(await readDocumentNetwork(...args));
}
