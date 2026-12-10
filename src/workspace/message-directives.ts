import { decodeHTML } from 'entities';
import type { Token, TokenizerExtension } from 'marked';
import { fileFromLink, type ArtifactNavigation } from './output-types.ts';

// Codex 26.1013.40934: sdd/Osd. Control directives carry metadata, never UI actions.
export const hiddenMessageDirectives = new Set([
  'inbox-item', 'archive-thread', 'thread-purpose-changed', 'created-thread', 'code-comment',
  'git-stage', 'git-commit', 'git-create-branch', 'git-push', 'git-create-pr', 'pr-auto-fix-progress',
  'codex-realtime-inline', 'codex-live-vis',
]);
const visible = new Set(['codex-file-citation', 'codex-inline-vis', 'artifact-template', 'task-stub', 'page-preview', 'github-details', 'codex-followup']);
export type MessageDirective = {
  type: 'message-directive'; raw: string; name: string; attributes: Record<string, string>;
  text: string; tokens?: Token[]; complete: boolean;
};
const opening = /^(:{1,})([a-z][\w-]*)(?=[{\s\[]|$)/;
const directiveStart = /:{1,3}(?:codex-file-citation|codex-inline-vis|artifact-template|task-stub|page-preview|github-details|codex-followup|inbox-item|archive-thread|thread-purpose-changed|created-thread|code-comment|git-stage|git-commit|git-create-branch|git-push|git-create-pr|pr-auto-fix-progress|codex-realtime-inline|codex-live-vis)(?=[{\s\[]|$)/;

/** Read quoted attributes without treating braces/newlines in a quoted path as delimiters. */
function header(source: string, offset: number) {
  const attributes: Record<string, string> = Object.create(null) as Record<string, string>;
  let rest = source.slice(offset), label: string | undefined;
  const labelMatch = /^\[([^\]\n]*)\]/.exec(rest);
  if (labelMatch) { label = labelMatch[1]; offset += labelMatch[0].length; rest = source.slice(offset); }
  if (!rest.startsWith('{')) return labelMatch || /^[ \t]*(?:\r?\n|$)/.test(rest)
    ? { attributes, label, end: offset, complete: true } : undefined;
  offset++;
  while (offset < source.length) {
    const gap = /^\s*/.exec(source.slice(offset))![0]; offset += gap.length;
    if (source[offset] === '}') {
      if (label && !attributes.label) attributes.label = decodeHTML(label);
      return { attributes, label, end: offset + 1, complete: true };
    }
    const key = /^[\w-]+/.exec(source.slice(offset));
    if (!key) return;
    offset += key[0].length;
    offset += /^\s*/.exec(source.slice(offset))![0].length;
    if (source[offset] !== '=') { attributes[key[0]] = ''; continue; }
    offset++;
    offset += /^\s*/.exec(source.slice(offset))![0].length;
    const quote = source[offset];
    let value = '';
    if (quote === '"' || quote === "'") {
      offset++;
      let closed = false;
      while (offset < source.length) {
        const char = source[offset++]!;
        if (char === quote) { closed = true; break; }
        if (char === '\\' && (source[offset] === quote || source[offset] === '\\')) value += source[offset++]!;
        else value += char;
      }
      if (!closed) return { attributes, end: source.length, complete: false };
    } else {
      const unquoted = /^[^\s}]+/.exec(source.slice(offset));
      if (!unquoted) return { attributes, end: source.length, complete: false };
      value = unquoted[0]; offset += value.length;
    }
    attributes[key[0]] = decodeHTML(value);
  }
  return { attributes, end: source.length, complete: false };
}

export const messageDirectiveExtensions: TokenizerExtension[] = (['block', 'inline'] as const).map(level => ({
  name: 'message-directive', level, childTokens: ['tokens'],
  start: source => {
    if (level === 'inline') return source.search(directiveStart);
    const match = /(?:^|\n)(:{2,3}[a-z][\w-]*|:artifact-template)(?=[{\s\[]|$)/.exec(source);
    return match ? match.index + (match[0].startsWith('\n') ? 1 : 0) : -1;
  },
  tokenizer(source) {
    const match = opening.exec(source);
    if (!match || match[1]!.length > 3 || (!visible.has(match[2]!) && !hiddenMessageDirectives.has(match[2]!))) return;
    const count = match[1]!.length, name = match[2]!;
    if (name === 'codex-followup' && (level !== 'inline' || count !== 1 || source[match[0].length] !== '[')) return;
    if (level === 'inline' && count > 2) return;
    if (level === 'block' && count === 1 && name !== 'artifact-template') return;
    const parsed = header(source, match[0].length);
    if (!parsed) return;
    const token: MessageDirective = { type: 'message-directive', raw: source.slice(0, parsed.end), name,
      attributes: parsed.attributes, text: '', complete: parsed.complete };
    if (name === 'codex-followup') {
      token.text = parsed.label ?? '';
      token.tokens = this.lexer.inlineTokens(token.text);
      return token;
    }
    if (!parsed.complete) return token;
    if (count === 3) {
      if (level !== 'block' || !/^[ \t]*(?:\r?\n|$)/.test(source.slice(parsed.end))) return;
      const bodyStart = parsed.end + /^[ \t]*\r?\n?/.exec(source.slice(parsed.end))![0].length;
      let end = source.length, after = end, depth = 1, fence: string | undefined;
      const lines = source.slice(bodyStart).matchAll(/(^|\n)([^\n]*)/g);
      for (const line of lines) {
        const text = line[2]!;
        const code = /^ {0,3}(`{3,}|~{3,})/.exec(text)?.[1];
        if (code) { if (!fence) fence = code; else if (code[0] === fence[0] && code.length >= fence.length && new RegExp('^ {0,3}' + code[0] + '+\\s*$').test(text)) fence = undefined; }
        if (fence || code) continue;
        if (/^ {0,3}:::[a-z][\w-]*(?:\{|\s|$)/.test(text)) depth++;
        else if (/^ {0,3}:::[ \t]*\r?$/.test(text) && --depth === 0) {
          end = bodyStart + line.index + line[1]!.length;
          after = end + text.length + (source[end + text.length] === '\n' ? 1 : 0); break;
        }
      }
      token.raw = source.slice(0, after); token.text = source.slice(bodyStart, end).replace(/\r?\n$/, '');
      token.complete = depth === 0;
      if (name === 'github-details') token.tokens = this.lexer.blockTokens(token.text);
      return token;
    }
    if (level === 'block') {
      const tail = /^[ \t]*(?:\r?\n|$)/.exec(source.slice(parsed.end));
      if (!tail) return;
      token.raw += tail[0];
    }
    return token;
  },
}));

export const legacyCitationExtension: TokenizerExtension = {
  name: 'message-directive', level: 'inline', start: source => source.indexOf('【'),
  tokenizer(source) {
    const match = /^【([^\n†】]+)†L(\d+)(?:-L?(\d+))?】/.exec(source);
    if (match) return { type: 'message-directive', raw: match[0], name: 'codex-file-citation',
      attributes: { path: match[1]!, line_range_start: match[2]!, ...(match[3] ? { line_range_end: match[3] } : {}), purpose: 'source' },
      text: '', complete: true } satisfies MessageDirective;
  },
};

const positive = (value?: string) => value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : undefined;

export function citationLines(attributes: Record<string, string>) {
  const line = positive(attributes.line_range_start ?? attributes.lineRangeStart);
  const endLine = positive(attributes.line_range_end ?? attributes.lineRangeEnd);
  return line ? { line, ...(endLine && endLine >= line ? { endLine } : {}) } : {};
}

function citationArtifact(attributes: Record<string, string>) {
  const { artifact_kind: kind } = attributes;
  const pageNumber = positive(attributes.page_number), slideNumber = positive(attributes.slide_number);
  const slideId = attributes.slide_id?.trim(), objectId = attributes.object_id?.trim(), sheet = attributes.sheet?.trim(), range = attributes.range?.trim();
  const objectKind = attributes.object_kind?.trim();
  let target: ArtifactNavigation | undefined;
  if (kind === 'document' && pageNumber) target = { artifactKind: kind, pageNumber };
  if (kind === 'presentation' && (slideId || slideNumber)) target = { artifactKind: kind,
    ...(slideId ? { slideId } : {}), ...(slideNumber ? { slideNumber } : {}), ...(objectId ? { objectId } : {}) };
  if (kind === 'workbook' && sheet) {
    if (objectId && (!objectKind || ['chart', 'table', 'image', 'shape'].includes(objectKind))) target = { artifactKind: kind, sheet, objectId, ...(objectKind ? { objectKind } : {}) };
    else if (range) target = { artifactKind: kind, sheet, range };
  }
  return target ? { target, ...(attributes.label?.trim() ? { label: attributes.label.trim() } : {}) } : undefined;
}

export function citationFile(attributes: Record<string, string>, cwd: string) {
  const path = attributes.path;
  if (!path) return;
  // Directive paths are filesystem text, unlike the URL-encoded destinations of Markdown links.
  const local = path.startsWith('sandbox:/') ? path.slice('sandbox:'.length) : path;
  const href = /^[a-z][\w+.-]*:/i.test(local) ? local : local.split('/').map(encodeURIComponent).join('/');
  const file = fileFromLink(href, cwd);
  const artifact = citationArtifact(attributes);
  return file ? { ...file, ...citationLines(attributes), ...(artifact ? { artifact } : {}) } : undefined;
}
