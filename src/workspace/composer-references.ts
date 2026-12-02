import { messageLinkTarget } from './message-link-target.ts';

export type ComposerReference = {
  kind: 'file' | 'directory' | 'thread' | 'app' | 'resource' | 'web';
  label: string;
  path: string;
  /** Files belong to the current composer host; thread links also persist it. */
  hostId?: string;
};

const absolutePath = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;
const controls = /[\x00-\x1f\x7f]/;
const escapedLabel = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;
const mention = /\[@((?:\\[^\r\n]|[^\[\]\\\r\n])+)\]\(([^\s()]+)\)/g;

export function referenceFromPath(label: string, path: string): ComposerReference | undefined {
  if (!label.trim() || controls.test(label) || !path || controls.test(path)) return;
  if (absolutePath.test(path)) return { kind: path.endsWith('/') || path.endsWith('\\') ? 'directory' : 'file', label, path };
  const target = messageLinkTarget(path);
  if (target?.kind === 'thread') return { kind: 'thread', label, path, ...(target.hostId ? { hostId: target.hostId } : {}) };
  if (target?.kind === 'app') return { kind: 'app', label, path };
  if (target?.kind === 'mcp-resource') return { kind: 'resource', label, path };
  if (target?.kind === 'browser-tab' || target?.kind === 'external' && /^https?:\/\//i.test(target.href)) {
    return { kind: 'web', label, path };
  }
}

export function referenceMarkup(reference: ComposerReference) {
  let path = reference.path;
  if (reference.kind === 'directory' && !/[\\/]$/.test(path)) path += '/';
  if (reference.kind === 'thread' && reference.hostId) {
    const target = messageLinkTarget(path);
    if (target?.kind !== 'thread' || !/^[\w.:-]+$/.test(reference.hostId)) throw new Error('Invalid conversation reference.');
    path = 'thread://' + target.id + '?hostId=' + encodeURIComponent(reference.hostId);
  }
  if (referenceFromPath(reference.label, path)?.kind !== reference.kind) throw new Error('Invalid composer reference.');
  const label = reference.label.replace(/[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g, '\\$&');
  let href = path.replace(/[\s()<>"\\]/g, character => encodeURIComponent(character));
  if (reference.kind === 'file' || reference.kind === 'directory') {
    // Keep explicit line anchors while preserving literal # and ? in filenames.
    const line = /#L\d+(?:-L?\d+)?$/.exec(path)?.[0];
    href = encodeURI(line ? path.slice(0, -line.length) : path).replaceAll('(', '%28').replaceAll(')', '%29')
      .replaceAll('?', '%3F').replaceAll('#', '%23') + (line ?? '');
  }
  return '[@' + label + '](' + href + ')';
}

/** Only explicit @ links become editor atoms; ordinary Markdown links stay text. */
export function referenceSegments(text: string): (string | ComposerReference)[] {
  const segments: (string | ComposerReference)[] = [];
  let end = 0;
  for (const match of text.matchAll(mention)) {
    let reference: ComposerReference | undefined;
    try { reference = referenceFromMarkup(match[1]!, match[2]!); }
    catch { /* Incomplete percent escapes remain literal text. */ }
    if (!reference) continue;
    if (end < match.index) segments.push(text.slice(end, match.index));
    segments.push(reference);
    end = match.index + match[0].length;
  }
  if (end < text.length) segments.push(text.slice(end));
  return segments;
}

function referenceFromMarkup(label: string, href: string) {
  // URI percent escapes already describe the URI. Filesystem paths, in
  // contrast, were encoded from a literal path and must be decoded once.
  const path = /^(?:\/|[A-Za-z]:|%5c%5c)/i.test(href) ? decodeURIComponent(href) : href;
  return referenceFromPath(label.replace(escapedLabel, '$1'), path);
}

export function composerReferences(text: string): ComposerReference[] {
  return [...new Map(referenceSegments(text).flatMap(reference => typeof reference === 'string' ? []
    : [[reference.kind + '\0' + reference.path, reference] as const])).values()];
}

export type ReferenceTextElement = { byteRange: { start: number; end: number }; placeholder: string | null };

export function referenceTextElements(text: string): ReferenceTextElement[] {
  const encoder = new TextEncoder();
  const elements: ReferenceTextElement[] = [];
  for (const match of text.matchAll(mention)) {
    let reference: ComposerReference | undefined;
    try { reference = referenceFromMarkup(match[1]!, match[2]!); }
    catch { /* Invalid markup is not an annotation. */ }
    if (!reference) continue;
    const start = encoder.encode(text.slice(0, match.index)).length;
    elements.push({ byteRange: { start, end: start + encoder.encode(match[0]).length }, placeholder: '@' + reference.label });
  }
  return elements;
}
