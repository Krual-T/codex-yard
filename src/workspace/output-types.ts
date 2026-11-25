import type { PromptAttachment } from './composer-input.ts';
import { fileType } from './file-type.ts';

export const outputTypes = [
  { kind: 'document', label: 'Documents', plugin: 'documents@openai-primary-runtime' },
  { kind: 'presentation', label: 'Presentations', plugin: 'presentations@openai-primary-runtime' },
  { kind: 'spreadsheet', label: 'Spreadsheets', plugin: 'spreadsheets@openai-primary-runtime' },
  { kind: 'site', label: 'Sites', plugin: 'sites@openai-curated-remote' },
] as const;

export type OutputType = typeof outputTypes[number];
export type PluginMention = { label: string; plugin: string };
export const validPluginId = (value: string) => /^[\w.-]+@[\w.-]+$/.test(value);
export function pluginMentionPath(mention: PluginMention) { return 'plugin://' + mention.plugin; }
export function pluginMentionMarkup(mention: PluginMention) { return '[@' + mention.label + '](' + pluginMentionPath(mention) + ')'; }

export function pluginMentionSegments(text: string): (string | PluginMention)[] {
  if (!text.includes('](plugin://')) return [text];
  const segments: (string | PluginMention)[] = [];
  let end = 0;
  for (const match of text.matchAll(/\[@([^\]\r\n]+)\]\(plugin:\/\/([\w.-]+@[\w.-]+)\)/g)) {
    if (end < match.index) segments.push(text.slice(end, match.index));
    segments.push({ label: match[1]!, plugin: match[2]! });
    end = match.index + match[0].length;
  }
  if (end < text.length) segments.push(text.slice(end));
  return segments;
}

export type ArtifactNavigation =
  | { artifactKind: 'document'; pageNumber: number }
  | { artifactKind: 'presentation'; slideNumber?: number; slideId?: string; objectId?: string }
  | { artifactKind: 'workbook'; sheet: string; range: string }
  | { artifactKind: 'workbook'; sheet: string; objectId: string; objectKind?: string };

export type OutputFile = {
  path: string;
  name: string;
  preview: 'html' | 'text' | 'image' | 'office' | 'pdf' | 'notebook' | null;
  /** Generated images can be returned without a saved host file. */
  url?: string;
  line?: number;
  endLine?: number;
  artifact?: { label?: string; target: ArtifactNavigation };
};

export function outputPreview(name: string): OutputFile['preview'] {
  return /\.(docx|xlsx|xlsm|pptx|csv|tsv)$/i.test(name) ? 'office' : /\.pdf$/i.test(name) ? 'pdf' : /\.ipynb$/i.test(name) ? 'notebook' :
    outputFormats.html.test(name) ? 'html' : outputFormats.image.test(name) ? 'image' : outputFormats.text.test(name) || ['code', 'text'].includes(fileType(name)) ? 'text' : null;
}

const outputFormats = {
  html: /\.html?$/i,
  text: /\.(md|markdown|txt|tex|ipynb|csv|tsv)$/i,
  image: /\.(png|jpe?g|webp|gif|avif|svg)$/i,
  download: /\.(pdf|docx|pptx|xlsx|xlsm)$/i,
};

export function attachmentOutput(file: PromptAttachment): OutputFile {
  const { name, path } = file;
  return { name, path, preview: outputPreview(name) };
}

export function attachmentUrl(hostId: string, path: string, download = false, name?: string) {
  const query = new URLSearchParams({ hostId, path });
  if (name) query.set('name', name);
  return '/api/files/' + (download ? 'download?' : 'content?') + query;
}

/** Explicit file links resolve on the selected host, including temporary outputs. */
export function outputFromLink(href: string, cwd: string): OutputFile | undefined {
  const file = fileFromLink(href, cwd);
  return file && Object.values(outputFormats).some(format => format.test(file.name)) ? file : undefined;
}

/** File mentions can open any file; automatic output collection remains limited to previews. */
export function fileFromLink(href: string, cwd: string): OutputFile | undefined {
  try {
    const position = /^(.*?)(?::(\d+)(?::\d+)?(?:[-–](\d+))?|#L(\d+)(?:-L?(\d+))?)$/.exec(href);
    const reference = position?.[1] ?? href;
    const base = cwd.startsWith('/') ? new URL('file://' + cwd.replace(/\/+$/, '').split('/').map(encodeURIComponent).join('/') + '/') : undefined;
    if (!base && !reference.startsWith('/') && !reference.startsWith('file:/') && !reference.startsWith('sandbox:/')) return;
    const url = new URL(reference.startsWith('sandbox:/') ? reference.slice('sandbox:'.length) : reference, base ?? 'file:///');
    if (url.protocol !== 'file:' || url.host || /%2f|%5c/i.test(url.pathname)) return;
    const path = decodeURIComponent(url.pathname);
    if (/[\x00-\x1f\\]/.test(path)) return;
    const name = path.slice(path.lastIndexOf('/') + 1);
    if (!name) return;
    const preview = outputPreview(name);
    const line = Number(position?.[2] ?? position?.[4]), endLine = Number(position?.[3] ?? position?.[5]);
    return { path, name, preview, ...(Number.isSafeInteger(line) && line > 0 ? { line,
      ...(Number.isSafeInteger(endLine) && endLine >= line ? { endLine } : {}) } : {}) };
  } catch { /* The URL does not identify a workspace file. */ }
}

export function outputFileUrl(file: OutputFile, action: 'content' | 'download' | 'html-preview', hostId: string, maxBytes?: number) {
  if (file.preview === 'image' && file.url && /^(?:https?:\/\/|data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml);base64,)/i.test(file.url)) return file.url;
  const query = new URLSearchParams({ path: file.path, name: file.name });
  if (hostId !== 'local') query.set('hostId', hostId);
  if (maxBytes) query.set('maxBytes', String(maxBytes));
  return '/api/files/' + action + '?' + query;
}
